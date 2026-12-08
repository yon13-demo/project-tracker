-- TEST ONLY — never run this in a real Supabase project.
-- The parts of a Supabase project that Weave's migrations rely on, for a plain Postgres in Docker
-- (scripts/test-ph-sql.sh). Roles, grants and auth.uid() behave as in Supabase, so access tests mean something.

-- Roles belong to the whole server, so they survive the test database being dropped.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
end $$;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (
  id uuid primary key,
  email text,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
-- Same definitions as Supabase: PostgREST puts the JWT claims in request.jwt.claims.
create function auth.uid() returns uuid language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
$$;
create function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text
$$;
grant execute on all functions in schema auth to anon, authenticated, service_role;

-- Supabase's defaults: every new table, sequence and function in public is granted to the API roles…
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
-- …and Weave's schema-v6 took anon's defaults away.
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke execute on functions from anon;

create extension if not exists pgcrypto;

-- Weave schema.sql / v3 / v7: only what schema-v11 touches.
create type public.app_role as enum ('admin', 'user');
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  role public.app_role not null default 'user',
  division text,
  created_at timestamptz not null default now()
);
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  project_code text not null unique,
  name text not null,
  description text not null default '',
  company text not null default '',
  is_active boolean not null default true,          -- Weave v2 (read by v19's ph_project)
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
create function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;
revoke execute on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated, service_role;
create policy "authenticated users read profiles" on public.profiles for select to authenticated using (true);
create policy "users update own profile" on public.profiles for update to authenticated using (id = auth.uid())
  with check (id = auth.uid() and role = (select role from public.profiles where id = auth.uid()));
create policy "admins manage profiles" on public.profiles for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "users read projects" on public.projects for select to authenticated using (true);
create policy "admins manage projects" on public.projects for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Weave v7 / v10: the task tree and the 8 Automation tasks every project gets (only what schema-v12 touches).
-- Weave v6: the attendance copy (read by v22's availability: approved leave per day).
create table public.attendance_days (
  user_id uuid not null references public.profiles(id) on delete cascade,
  work_date date not null,
  hours numeric(5,2),
  overtime_hours numeric(5,2) not null default 0,
  first_in timestamptz,
  last_out timestamptz,
  leave_type text,
  synced_at timestamptz not null default now(),
  primary key (user_id, work_date)
);
-- Weave v3: admin settings (read by v21's holiday rule 'cuti_bersama_workday'; #36's holidays migration writes it).
create table public.admin_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id)
);
create table public.project_tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  parent_id uuid references public.project_tasks(id) on delete cascade,
  discipline text not null,
  wbs text not null default '',
  name text not null,
  sort_order int not null default 0,
  planned_start date,
  planned_end date,
  budget_hours numeric(7,1),
  progress numeric(3,2) not null default 0,
  archived_at timestamptz
);
alter table public.project_tasks enable row level security;
create policy "users read tasks" on public.project_tasks for select to authenticated using (true);
create policy "admins manage tasks" on public.project_tasks for all to authenticated using (public.is_admin()) with check (public.is_admin());
create function public.automation_task_names() returns text[] language sql immutable set search_path = '' as $$
  select array['Panel Arrangement & Wiring Diagram', 'IO List & Load List', 'Item List & Automation Configuration',
               'Function Analysis', 'PLC Programming', 'HMI Programming', 'FAT', 'Test and Commissioning']
$$;
create function public.seed_automation_tasks(p_project uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  insert into public.project_tasks (project_id, parent_id, discipline, wbs, name, sort_order)
  select p_project, null, 'electrical_automation', i::text, x.name, i
  from unnest(public.automation_task_names()) with ordinality x(name, i)
  where not exists (select 1 from public.project_tasks t
                    where t.project_id = p_project and t.discipline = 'electrical_automation'
                      and t.parent_id is null and t.archived_at is null and t.name = x.name);
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.seed_automation_tasks(uuid) from public, anon, authenticated;

-- Weave v2 / v4 / v7 / v8: the worklog and approved progress (only what schema-v13 reads).
create table public.work_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  log_date date not null,
  project_id uuid references public.projects(id) on delete cascade,
  hours numeric(4,1),
  is_leave boolean not null default false,
  category text not null default 'project',
  custom_project_name text,
  custom_project_code text,
  description text,
  tasks jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.task_progress_updates (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.project_tasks(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  log_date date not null,
  from_progress numeric(3,2) not null default 0,
  to_progress numeric(3,2) not null,
  status text not null default 'pending'
);
alter table public.work_logs enable row level security;
alter table public.task_progress_updates enable row level security;
