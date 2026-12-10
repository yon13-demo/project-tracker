-- Migration v33: Multi-discipline Project Hours & Process Division (Option B: 8 end-to-end Process stages, Weave-native + MS Project XML).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v32. Safe to run again.
--
-- What this migration does (100% backward-compatible with live Automation):
--   1. public.ph_disciplines registry: holds metadata & 8 standard stages per discipline ('electrical_automation' and 'process').
--      Process Option B stages:
--        1. P&ID                           2. Process Description
--        3. Item List                      4. Calculation
--        5. Item Specification             6. P&ID Approval
--        7. Procurement Technical Support  8. Commissioning & Validation
--   2. Non-destructive public.seed_process_tasks(project_id) + insert trigger on public.projects + backfill:
--      adds missing top-level Process stages while NEVER archiving or modifying existing Process sub-tasks (e.g. Montreal's 18 leaf tasks).
--   3. Generalizes ph_plan_projects, ph_plan_tasks, ph_plan_links, ph_plan_baselines, ph_plan_changes, ph_mpp_imports,
--      ph_mpp_maps, ph_mpp_status with a `discipline` column (default 'electrical_automation') and composite PKs/FKs so
--      Automation and Process plans coexist independently on the exact same projects.
--   4. Adds ph_access.disciplines (default ['electrical_automation', 'process']) for per-division permissions.
--   5. Parameterizes all plan, team, availability, MPP, project page, curve, Explorer, and TV RPCs with
--      `p_discipline text default 'electrical_automation'` (dropping old overloads first so PostgREST stays unambiguous),
--      plus adds public.ph_plan_create(p_project, p_discipline) for 1-click Weave-native plan creation (no Excel needed).
--   6. Adds private.ph_build_native() + native TV updates/team/load so Process runs 100% Weave-native (work_logs +
--      opening_hours + weighted sub-task progress + ph_plan_* + ph_mpp_status) with the exact same JSON shape as Automation.

-- ─── 1. Discipline registry & helpers ───────────────────────────────────────────
create table if not exists public.ph_disciplines (
  key text primary key,
  label text not null,
  short_label text not null,
  division_match text not null,
  task_names text[] not null,
  short_names text[] not null
);
alter table public.ph_disciplines enable row level security;
revoke all on public.ph_disciplines from public, anon, authenticated;

insert into public.ph_disciplines (key, label, short_label, division_match, task_names, short_names)
values
  ('electrical_automation', 'Electrical & Automation', 'Automation', 'automation',
    array['Panel Arrangement & Wiring Diagram', 'IO List & Load List', 'Item List & Automation Configuration',
          'Function Analysis', 'PLC Programming', 'HMI Programming', 'FAT', 'Test and Commissioning'],
    array['Panel', 'IO List', 'Item List', 'FA', 'PLC', 'HMI', 'FAT', 'T&C']),
  ('process', 'Process', 'Process', 'process',
    array['P&ID', 'Process Description', 'Item List', 'Calculation',
          'Item Specification', 'P&ID Approval', 'Procurement Technical Support', 'Commissioning & Validation'],
    array['P&ID', 'Proc. Desc', 'Item List', 'Calc', 'Item Spec', 'P&ID Appr', 'Proc. Sup', 'Comm & Val'])
on conflict (key) do update set
  label = excluded.label,
  short_label = excluded.short_label,
  division_match = excluded.division_match,
  task_names = excluded.task_names,
  short_names = excluded.short_names;

create or replace function private.ph_norm_discipline(p_discipline text) returns text
language plpgsql immutable set search_path = '' as $$
declare d text := lower(btrim(coalesce(p_discipline, '')));
begin
  if d in ('', 'automation', 'electrical_automation') then return 'electrical_automation'; end if;
  if d = 'process' then return 'process'; end if;
  raise exception 'Divisi Project Hours tidak dikenal: %.', p_discipline using errcode = '22023';
end $$;

create or replace function private.ph_division_match(p_discipline text) returns text
language sql stable set search_path = '' as $$
  select coalesce((select division_match from public.ph_disciplines where key = private.ph_norm_discipline(p_discipline)), 'automation');
$$;

create or replace function private.ph_discipline_meta(p_discipline text) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('key', d.key, 'label', d.label, 'short_label', d.short_label,
    'task_names', to_jsonb(d.task_names), 'short_names', to_jsonb(d.short_names))
  from public.ph_disciplines d where d.key = private.ph_norm_discipline(p_discipline);
$$;

create or replace function public.process_task_names() returns text[]
language sql immutable set search_path = '' as $$
  select array['P&ID', 'Process Description', 'Item List', 'Calculation',
               'Item Specification', 'P&ID Approval', 'Procurement Technical Support', 'Commissioning & Validation']
$$;
revoke execute on function public.process_task_names() from public, anon;

create or replace function public.discipline_task_names(p_discipline text) returns text[]
language sql stable set search_path = '' as $$
  select coalesce((select task_names from public.ph_disciplines where key = private.ph_norm_discipline(p_discipline)),
                  public.automation_task_names());
$$;
revoke execute on function public.discipline_task_names(text) from public, anon;

-- ─── 2. Non-destructive Process stage seeder (preserves all existing sub-tasks) ─
create or replace function public.seed_process_tasks(p_project uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  insert into public.project_tasks (project_id, parent_id, discipline, wbs, name, sort_order)
  select p_project, null, 'process', i::text, x.name, i
  from unnest(public.process_task_names()) with ordinality x(name, i)
  where not exists (
    select 1 from public.project_tasks t
     where t.project_id = p_project
       and t.discipline = 'process'
       and t.parent_id is null
       and t.archived_at is null
       and (
         private.ph_key(t.name) = private.ph_key(x.name)
         or (i = 1 and private.ph_key(t.name) in ('pid', 'p&id'))
         or (i = 6 and private.ph_key(t.name) in ('pid approval', 'p&id approval'))
       )
  );
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.seed_process_tasks(uuid) from public, anon, authenticated;

create or replace function public.projects_seed_process_tasks() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.seed_process_tasks(new.id);
  return new;
end $$;
revoke execute on function public.projects_seed_process_tasks() from public, anon, authenticated;

drop trigger if exists projects_seed_process_tasks on public.projects;
create trigger projects_seed_process_tasks after insert on public.projects
  for each row execute function public.projects_seed_process_tasks();

-- Backfill missing top-level Process stages on all existing projects (never archives or edits existing tasks/sub-tasks).
do $$
declare p record;
begin
  for p in select id from public.projects loop
    perform public.seed_process_tasks(p.id);
  end loop;
end $$;

-- Find the top-level Weave task for (project, slot, type_name, discipline).
drop function if exists private.ph_type_task(uuid, int, text);
create or replace function private.ph_type_task(p_project uuid, p_slot int, p_type_name text, p_discipline text default 'electrical_automation')
returns uuid
language sql stable set search_path = '' as $$
  select t.id from public.project_tasks t
  where t.project_id = p_project
    and t.discipline = private.ph_norm_discipline(p_discipline)
    and t.parent_id is null
    and t.archived_at is null
    and (
      private.ph_key(t.name) = private.ph_key(p_type_name)
      or (private.ph_norm_discipline(p_discipline) = 'process' and p_slot = 1 and private.ph_key(t.name) in ('pid', 'p&id'))
      or (private.ph_norm_discipline(p_discipline) = 'process' and p_slot = 6 and private.ph_key(t.name) in ('pid approval', 'p&id approval'))
      or t.sort_order = p_slot
    )
  order by (private.ph_key(t.name) = private.ph_key(p_type_name)) desc,
           (t.sort_order = p_slot) desc,
           t.sort_order,
           t.created_at
  limit 1;
$$;

-- ─── 3. Generalize ph_plan_* / ph_mpp_* / ph_access schemas with `discipline` ───
alter table public.ph_plan_projects  add column if not exists discipline text not null default 'electrical_automation';
alter table public.ph_plan_tasks     add column if not exists discipline text not null default 'electrical_automation';
alter table public.ph_plan_links     add column if not exists discipline text not null default 'electrical_automation';
alter table public.ph_plan_baselines add column if not exists discipline text not null default 'electrical_automation';
alter table public.ph_plan_changes   add column if not exists discipline text not null default 'electrical_automation';
alter table public.ph_mpp_imports    add column if not exists discipline text not null default 'electrical_automation';
alter table public.ph_mpp_maps       add column if not exists discipline text not null default 'electrical_automation';
alter table public.ph_mpp_status     add column if not exists discipline text not null default 'electrical_automation';
alter table public.ph_access         add column if not exists disciplines text[] not null default array['electrical_automation', 'process'];

-- Safely migrate single-column PK/FK/UNIQUE constraints to composite (project_id, discipline) constraints.
do $$
declare
  c record;
  v_pk_cols text[];
begin
  -- Check if ph_plan_projects still has 1-column PK (project_id).
  select array_agg(a.attname::text order by u.ord)
    into v_pk_cols
    from pg_constraint con
    cross join lateral unnest(con.conkey) with ordinality u(attnum, ord)
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = u.attnum
   where con.conrelid = 'public.ph_plan_projects'::regclass and con.contype = 'p';

  if v_pk_cols = array['project_id'] then
    -- Drop old FKs pointing to ph_plan_projects(project_id).
    for c in
      select conrelid::regclass as tbl, conname
        from pg_constraint
       where confrelid = 'public.ph_plan_projects'::regclass and contype = 'f'
    loop
      execute format('alter table %s drop constraint if exists %I', c.tbl, c.conname);
    end loop;

    -- Replace ph_plan_projects PK.
    for c in
      select conname from pg_constraint where conrelid = 'public.ph_plan_projects'::regclass and contype = 'p'
    loop
      execute format('alter table public.ph_plan_projects drop constraint %I', c.conname);
    end loop;
    alter table public.ph_plan_projects add primary key (project_id, discipline);

    -- Re-attach composite FKs on child plan tables.
    alter table public.ph_plan_tasks
      add constraint ph_plan_tasks_plan_fkey foreign key (project_id, discipline)
      references public.ph_plan_projects(project_id, discipline) on delete cascade;
    alter table public.ph_plan_links
      add constraint ph_plan_links_plan_fkey foreign key (project_id, discipline)
      references public.ph_plan_projects(project_id, discipline) on delete cascade;
    alter table public.ph_plan_baselines
      add constraint ph_plan_baselines_plan_fkey foreign key (project_id, discipline)
      references public.ph_plan_projects(project_id, discipline) on delete cascade;
    alter table public.ph_plan_changes
      add constraint ph_plan_changes_plan_fkey foreign key (project_id, discipline)
      references public.ph_plan_projects(project_id, discipline) on delete cascade;
  end if;

  -- ph_plan_tasks UNIQUE (project_id, type_slot) -> UNIQUE (project_id, discipline, type_slot)
  for c in
    select con.conname
      from pg_constraint con
     where con.conrelid = 'public.ph_plan_tasks'::regclass and con.contype = 'u'
       and (select array_agg(a.attname::text order by a.attname) from unnest(con.conkey) k join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k)
           = array['project_id', 'type_slot']
  loop
    execute format('alter table public.ph_plan_tasks drop constraint %I', c.conname);
  end loop;
  if not exists (
    select 1 from pg_constraint con
     where con.conrelid = 'public.ph_plan_tasks'::regclass and con.contype = 'u'
       and (select array_agg(a.attname::text order by a.attname) from unnest(con.conkey) k join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k)
           = array['discipline', 'project_id', 'type_slot']
  ) then
    alter table public.ph_plan_tasks add constraint ph_plan_tasks_project_disc_slot_key unique (project_id, discipline, type_slot);
  end if;

  -- ph_mpp_maps PK (project_id) -> (project_id, discipline)
  select array_agg(a.attname::text order by u.ord)
    into v_pk_cols
    from pg_constraint con
    cross join lateral unnest(con.conkey) with ordinality u(attnum, ord)
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = u.attnum
   where con.conrelid = 'public.ph_mpp_maps'::regclass and con.contype = 'p';
  if v_pk_cols = array['project_id'] then
    for c in select conname from pg_constraint where conrelid = 'public.ph_mpp_maps'::regclass and contype = 'p' loop
      execute format('alter table public.ph_mpp_maps drop constraint %I', c.conname);
    end loop;
    alter table public.ph_mpp_maps add primary key (project_id, discipline);
  end if;

  -- ph_mpp_status PK (project_id, week) -> (project_id, discipline, week)
  select array_agg(a.attname::text order by u.ord)
    into v_pk_cols
    from pg_constraint con
    cross join lateral unnest(con.conkey) with ordinality u(attnum, ord)
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = u.attnum
   where con.conrelid = 'public.ph_mpp_status'::regclass and con.contype = 'p';
  if v_pk_cols = array['project_id', 'week'] then
    for c in select conname from pg_constraint where conrelid = 'public.ph_mpp_status'::regclass and contype = 'p' loop
      execute format('alter table public.ph_mpp_status drop constraint %I', c.conname);
    end loop;
    alter table public.ph_mpp_status add primary key (project_id, discipline, week);
  end if;
end $$;

drop index if exists public.ph_plan_baselines_current;
create unique index if not exists ph_plan_baselines_current
  on public.ph_plan_baselines (project_id, discipline) where is_current;
create index if not exists ph_plan_changes_project_disc
  on public.ph_plan_changes (project_id, discipline, id desc);
create index if not exists ph_mpp_imports_project_disc
  on public.ph_mpp_imports (project_id, discipline, id desc);

-- ─── 4. Per-discipline access helpers ───────────────────────────────────────────
create or replace function private.ph_can_disc(p_kind text, p_discipline text) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.profile_badges b
    join public.ph_access a on private.ph_badge_key(a.badge_number) = private.ph_badge_key(b.badge_number)
    where b.profile_id = auth.uid()
      and private.ph_norm_discipline(p_discipline) = any(coalesce(a.disciplines, array['electrical_automation', 'process']))
      and case p_kind when 'upload' then a.can_upload when 'plan' then a.can_plan
                      when 'view' then a.can_view or a.can_upload or a.can_plan else false end
  );
$$;

create or replace function public.ph_my_access() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'badge_known', private.ph_badge() is not null,
    'can_upload', private.ph_can('upload'),
    'can_view', private.ph_can('view'),
    'can_plan', private.ph_can('plan'),
    'is_admin', public.is_admin(),
    'disciplines', coalesce((
      select to_jsonb(a.disciplines)
        from public.profile_badges b
        join public.ph_access a on private.ph_badge_key(a.badge_number) = private.ph_badge_key(b.badge_number)
       where b.profile_id = auth.uid()
       limit 1
    ), case when public.is_admin() then '["electrical_automation","process"]'::jsonb else '[]'::jsonb end)
  );
$$;

create or replace function public.ph_access_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Hanya admin Weave.' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'badge_number', a.badge_number, 'can_upload', a.can_upload, 'can_view', a.can_view,
      'can_plan', a.can_plan, 'disciplines', to_jsonb(a.disciplines), 'note', a.note, 'updated_at', a.updated_at,
      'people', coalesce((select jsonb_agg(pr.full_name order by pr.full_name) from public.profile_badges b
                          join public.profiles pr on pr.id = b.profile_id
                          where private.ph_badge_key(b.badge_number) = private.ph_badge_key(a.badge_number)), '[]'::jsonb))
    order by length(a.badge_number), a.badge_number), '[]'::jsonb) from public.ph_access a);
end $$;

drop function if exists public.ph_access_set(text, boolean, boolean, text, boolean);
create or replace function public.ph_access_set(p_badge text, p_can_upload boolean, p_can_view boolean, p_note text default '',
  p_can_plan boolean default null, p_disciplines text[] default null) returns void
language plpgsql security definer set search_path = '' as $$
declare v_discs text[];
begin
  if not public.is_admin() then
    raise exception 'Hanya admin Weave.' using errcode = '42501';
  end if;
  if private.ph_badge_key(p_badge) is null then
    raise exception 'Nomor badge kosong.' using errcode = '22023';
  end if;
  if p_disciplines is not null then
    select coalesce(array_agg(distinct private.ph_norm_discipline(x)), '{}') into v_discs from unnest(p_disciplines) x;
    if coalesce(array_length(v_discs, 1), 0) = 0 then
      v_discs := array['electrical_automation', 'process'];
    end if;
  end if;
  insert into public.ph_access (badge_number, can_upload, can_view, can_plan, disciplines, note, updated_at, updated_by)
  values (private.ph_badge_key(p_badge), coalesce(p_can_upload, false), coalesce(p_can_view, false), coalesce(p_can_plan, false),
          coalesce(v_discs, array['electrical_automation', 'process']), coalesce(btrim(p_note), ''), now(), auth.uid())
  on conflict (badge_number) do update set
    can_upload = excluded.can_upload,
    can_view = excluded.can_view,
    can_plan = coalesce(p_can_plan, public.ph_access.can_plan),
    disciplines = coalesce(v_discs, public.ph_access.disciplines),
    note = excluded.note,
    updated_at = now(),
    updated_by = excluded.updated_by;
end $$;

-- ─── 5. Team, Aliases, Availability (per discipline) ────────────────────────────
drop function if exists public.ph_team();
create or replace function public.ph_team(p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_div text := private.ph_division_match(p_discipline);
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk badge Anda.' using errcode = '42501';
  end if;
  return (with people as (
      select pr.id, pr.full_name, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
      from public.profiles pr cross join lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
      where lower(btrim(coalesce(pr.division, ''))) = v_div and btrim(pr.full_name) <> ''
    ),
    named as (
      select p.id, p.full_name,
        case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1 then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
      from people p
    )
    select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'full_name', n.full_name, 'name', n.name,
             'aliases', coalesce((select jsonb_agg(a.alias order by a.alias) from public.ph_person_alias a where a.profile_id = n.id), '[]'::jsonb))
           order by n.name), '[]'::jsonb)
    from named n);
end $$;

create or replace function public.ph_person_alias_set(p_alias text, p_profile uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v text := lower(btrim(regexp_replace(coalesce(p_alias, ''), '\s+', ' ', 'g')));
begin
  if not (private.ph_can('plan') or public.is_admin()) then
    raise exception 'Hanya planner atau admin yang bisa mengubah nama lain.' using errcode = '42501';
  end if;
  if char_length(v) < 2 or char_length(v) > 40 or v !~ '^[[:alpha:]][[:alpha:] .''-]*$' then
    raise exception 'Nama lain harus 2–40 huruf.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.profiles where id = p_profile
                 and lower(btrim(coalesce(division, ''))) in ('automation', 'process', 'mechanical', 'workshop', '3d')) then
    raise exception 'Nama lain hanya untuk tim engineering (Automation / Process / Mechanical).' using errcode = '22023';
  end if;
  insert into public.ph_person_alias (alias, profile_id, updated_by, updated_at) values (v, p_profile, auth.uid(), now())
  on conflict (alias) do update set profile_id = excluded.profile_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  return public.ph_person_aliases();
end $$;

drop function if exists public.ph_availability(date, date);
create or replace function public.ph_availability(p_from date, p_to date, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_names boolean;
  v_div text := private.ph_division_match(p_discipline);
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 400 then
    raise exception 'Rentang tanggal tidak valid (paling lama 400 hari).' using errcode = '22023';
  end if;
  v_names := private.ph_can_disc('plan', p_discipline) or public.is_admin();
  return (with
    team as (select pr.id from public.profiles pr where lower(btrim(coalesce(pr.division, ''))) = v_div),
    off as (
      select w.user_id as id, w.log_date as day, false as half
      from public.work_logs w where w.is_leave and w.log_date between p_from and p_to and w.user_id in (select id from team)
      union all
      select a.user_id, a.work_date, false
      from public.attendance_days a where a.leave_type is not null and btrim(a.leave_type) <> '' and a.work_date between p_from and p_to
        and a.user_id in (select id from team)
      union all
      select l.profile_id, l.day, l.half_day
      from public.ph_leave l where l.day between p_from and p_to and l.profile_id in (select id from team)
    ),
    per as (select id, day, bool_and(half) as half from off group by id, day)
    select case when v_names then jsonb_build_object('level', 'names', 'people',
        (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'days', q.days)), '[]'::jsonb)
         from (select id, jsonb_agg(jsonb_build_object('day', day, 'half', half) order by day) as days from per group by id) q))
      else jsonb_build_object('level', 'counts', 'counts',
        (select coalesce(jsonb_agg(jsonb_build_object('day', c.day, 'n', c.n) order by c.day), '[]'::jsonb)
         from (select day, count(*) as n from per group by day) c)) end);
end $$;

-- ─── 6. Multi-discipline Plan CRUD (ph_plan_*) ──────────────────────────────────
drop function if exists private.ph_plan_lock(uuid, int);
create or replace function private.ph_plan_lock(p_project uuid, p_version int, p_discipline text default 'electrical_automation') returns int
language plpgsql set search_path = '' as $$
declare
  v int;
  v_by text;
  v_disc text := private.ph_norm_discipline(p_discipline);
begin
  if not private.ph_can_disc('plan', v_disc) then
    raise exception 'Hanya planner divisi ini yang bisa mengubah plan.' using errcode = '42501';
  end if;
  select pp.version, pr.full_name into v, v_by from public.ph_plan_projects pp
  left join public.profiles pr on pr.id = pp.updated_by
  where pp.project_id = p_project and pp.discipline = v_disc
  for update of pp;
  if v is null then
    raise exception 'Proyek ini belum punya plan Weave.' using errcode = 'P0002';
  end if;
  if p_version is distinct from v then
    raise exception 'Plan baru saja diubah oleh %, muat ulang dulu.', coalesce(v_by, 'orang lain') using errcode = '40001';
  end if;
  perform set_config('ph.plan_write', 'on', true);
  return v;
end $$;

drop function if exists private.ph_plan_finish(uuid);
create or replace function private.ph_plan_finish(p_project uuid, p_discipline text default 'electrical_automation') returns void
language plpgsql set search_path = '' as $$
declare v_disc text := private.ph_norm_discipline(p_discipline);
begin
  if private.ph_links_loop((select coalesce(jsonb_agg(jsonb_build_object('from', f.type_slot, 'to', t.type_slot)), '[]'::jsonb)
      from public.ph_plan_links l join public.ph_plan_tasks f on f.task_id = l.from_task join public.ph_plan_tasks t on t.task_id = l.to_task
      where l.project_id = p_project and l.discipline = v_disc and l.active)) then
    raise exception 'Link membentuk lingkaran (loop); tidak disimpan.' using errcode = '22023';
  end if;
  update public.ph_plan_projects set version = version + 1, updated_at = now(), updated_by = auth.uid()
   where project_id = p_project and discipline = v_disc;
  update public.project_tasks pt set planned_start = p.start_date, planned_end = p.finish_date, budget_hours = p.allocated_hours
    from public.ph_plan_tasks p
   where p.project_id = p_project and p.discipline = v_disc and pt.id = p.task_id
     and (pt.planned_start, pt.planned_end, pt.budget_hours) is distinct from (p.start_date, p.finish_date, p.allocated_hours);
end $$;

-- Update ph_plan_set_task_v22 so people validation follows the task's own discipline (Automation or Process) and writes discipline on ph_plan_changes.
create or replace function private.ph_plan_set_task_v22(p_batch bigint, p_project uuid, p_task uuid, p jsonb, p_reason text, p_undo_of bigint)
returns int language plpgsql set search_path = '' as $$
declare
  o public.ph_plan_tasks;
  n public.ph_plan_tasks;
  k int := 0;
  v_old uuid[];
  v_new uuid[];
  v_seg_old jsonb;
  v_seg_new jsonb;
  v_wd numeric;
  v_div text;
  e jsonb;
  v_prev date;
  i int := 0;
begin
  select * into o from public.ph_plan_tasks where task_id = p_task and project_id = p_project;
  if o.task_id is null then
    raise exception 'Tipe pekerjaan tidak ada di plan proyek ini.' using errcode = '22023';
  end if;
  v_div := private.ph_division_match(o.discipline);
  v_wd := coalesce((select s.workdays_per_week from public.ph_settings s where s.upload_id = private.ph_current()), 5);
  n := o;
  if p ? 'start' then n.start_date := (p ->> 'start')::date; end if;
  if p ? 'finish' then n.finish_date := (p ->> 'finish')::date; end if;
  if p ? 'duration_days' then n.duration_days := (p ->> 'duration_days')::int; end if;
  if p ? 'mode' then n.mode := p ->> 'mode'; end if;
  if p ? 'constraint_type' then n.constraint_type := coalesce(p ->> 'constraint_type', 'asap'); end if;
  if p ? 'constraint_date' then n.constraint_date := (p ->> 'constraint_date')::date; end if;
  if n.constraint_type in ('asap', 'alap') then n.constraint_date := null; end if;
  if p ? 'allocated_hours' then n.allocated_hours := (p ->> 'allocated_hours')::numeric; end if;

  v_seg_old := private.ph_plan_segments_of(p_task);
  if p ? 'segments' then
    v_seg_new := coalesce(nullif(p -> 'segments', 'null'::jsonb), '[]'::jsonb);
    if jsonb_typeof(v_seg_new) <> 'array' then
      raise exception 'Bagian tipe % harus berupa daftar.', o.type_slot using errcode = '22023';
    end if;
    if jsonb_array_length(v_seg_new) < 2 then v_seg_new := '[]'::jsonb; end if;
    if jsonb_array_length(v_seg_new) >= 2 then
      v_seg_new := (select jsonb_agg(x order by (x ->> 'start')::date nulls first) from jsonb_array_elements(v_seg_new) x);
    end if;
    for e in select x from jsonb_array_elements(v_seg_new) x loop
      i := i + 1;
      if (e ->> 'start') is null or (e ->> 'finish') is null or (e ->> 'finish')::date < (e ->> 'start')::date then
        raise exception 'Bagian % tipe % tidak valid: selesai sebelum mulai.', i, o.type_slot using errcode = '22023';
      end if;
      if v_prev is not null and (e ->> 'start')::date <= v_prev + 1 then
        raise exception 'Bagian tipe % harus berurutan dengan jeda di antaranya.', o.type_slot using errcode = '22023';
      end if;
      v_prev := (e ->> 'finish')::date;
    end loop;
    if jsonb_array_length(v_seg_new) >= 2 then
      v_seg_new := (select jsonb_agg(jsonb_build_object('start', (x ->> 'start')::date, 'finish', (x ->> 'finish')::date) order by (x ->> 'start')::date)
                    from jsonb_array_elements(v_seg_new) x);
      n.start_date := (v_seg_new -> 0 ->> 'start')::date;
      n.finish_date := (v_seg_new -> -1 ->> 'finish')::date;
    end if;
  elsif v_seg_old <> '[]'::jsonb and (o.start_date, o.finish_date) is distinct from (n.start_date, n.finish_date) then
    v_seg_new := '[]'::jsonb;
  else
    v_seg_new := v_seg_old;
  end if;

  if (n.start_date is null) <> (n.finish_date is null) or n.finish_date < n.start_date then
    raise exception 'Tanggal tidak valid untuk tipe %: selesai sebelum mulai.', o.type_slot using errcode = '22023';
  end if;
  if n.constraint_type not in ('asap', 'alap') and n.constraint_date is null then
    raise exception 'Constraint % butuh tanggal.', upper(n.constraint_type) using errcode = '22023';
  end if;
  if not p ? 'duration_days' and ((o.start_date, o.finish_date) is distinct from (n.start_date, n.finish_date) or v_seg_new is distinct from v_seg_old) then
    n.duration_days := case when n.start_date is null then null
      when jsonb_array_length(v_seg_new) >= 2 then greatest(1, (select sum(private.ph_workdays((x ->> 'start')::date, (x ->> 'finish')::date, v_wd)) from jsonb_array_elements(v_seg_new) x)::int)
      else greatest(1, private.ph_workdays(n.start_date, n.finish_date, v_wd)) end;
  end if;

  if (o.start_date, o.finish_date, o.duration_days) is distinct from (n.start_date, n.finish_date, n.duration_days) then
    insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, o.discipline, p_task, 'dates',
      jsonb_build_object('start', o.start_date, 'finish', o.finish_date, 'duration_days', o.duration_days),
      jsonb_build_object('start', n.start_date, 'finish', n.finish_date, 'duration_days', n.duration_days), p_reason, p_undo_of);
    k := k + 1;
  end if;
  if (o.mode, o.constraint_type, o.constraint_date) is distinct from (n.mode, n.constraint_type, n.constraint_date) then
    insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, o.discipline, p_task, 'constraint',
      jsonb_build_object('mode', o.mode, 'constraint_type', o.constraint_type, 'constraint_date', o.constraint_date),
      jsonb_build_object('mode', n.mode, 'constraint_type', n.constraint_type, 'constraint_date', n.constraint_date), p_reason, p_undo_of);
    k := k + 1;
  end if;
  if o.allocated_hours is distinct from n.allocated_hours then
    insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, o.discipline, p_task, 'hours', jsonb_build_object('hours', o.allocated_hours),
      jsonb_build_object('hours', n.allocated_hours), p_reason, p_undo_of);
    k := k + 1;
  end if;
  if k > 0 then
    update public.ph_plan_tasks set start_date = n.start_date, finish_date = n.finish_date, duration_days = n.duration_days,
      mode = n.mode, constraint_type = n.constraint_type, constraint_date = n.constraint_date, allocated_hours = n.allocated_hours,
      updated_at = now(), updated_by = auth.uid()
    where task_id = p_task;
  end if;
  if v_seg_new is distinct from v_seg_old then
    delete from public.ph_plan_segments where task_id = p_task;
    insert into public.ph_plan_segments (task_id, seq, start_date, finish_date)
      select p_task, x.ord::int, (x.e ->> 'start')::date, (x.e ->> 'finish')::date from jsonb_array_elements(v_seg_new) with ordinality x(e, ord);
    insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, o.discipline, p_task, 'segments', jsonb_build_object('segments', v_seg_old),
      jsonb_build_object('segments', v_seg_new), p_reason, p_undo_of);
    update public.ph_plan_tasks set updated_at = now(), updated_by = auth.uid() where task_id = p_task;
    k := k + 1;
  end if;
  if p ? 'people' then
    select coalesce(array_agg(distinct x::uuid order by x::uuid), '{}') into v_new
    from jsonb_array_elements_text(coalesce(nullif(p -> 'people', 'null'::jsonb), '[]'::jsonb)) x;
    if exists (select 1 from unnest(v_new) u where not exists (select 1 from public.profiles pr where pr.id = u
                 and lower(btrim(coalesce(pr.division, ''))) = v_div)) then
      raise exception 'PIC harus orang divisi %.', initcap(v_div) using errcode = '22023';
    end if;
    select coalesce(array_agg(pe.profile_id order by pe.profile_id), '{}') into v_old from public.ph_plan_people pe where pe.task_id = p_task;
    if v_old is distinct from v_new then
      delete from public.ph_plan_people where task_id = p_task and profile_id <> all (v_new);
      insert into public.ph_plan_people (task_id, profile_id) select p_task, u from unnest(v_new) u on conflict do nothing;
      insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason, undo_of)
      values (p_batch, auth.uid(), p_project, o.discipline, p_task, 'people', jsonb_build_object('people', to_jsonb(v_old)),
        jsonb_build_object('people', to_jsonb(v_new)), p_reason, p_undo_of);
      update public.ph_plan_tasks set updated_at = now(), updated_by = auth.uid() where task_id = p_task;
      k := k + 1;
    end if;
  end if;
  return k;
end $$;

create or replace function private.ph_plan_set_task(p_batch bigint, p_project uuid, p_task uuid, p jsonb, p_reason text, p_undo_of bigint)
returns int language plpgsql set search_path = '' as $$
declare
  k int;
  v_disc text;
  v_old jsonb;
  v_new jsonb;
  v_sum numeric;
  v_n int;
  v_set int;
  e record;
  v numeric;
begin
  select discipline into v_disc from public.ph_plan_tasks where task_id = p_task and project_id = p_project;
  select coalesce(jsonb_object_agg(pe.profile_id::text, pe.share), '{}'::jsonb) into v_old from public.ph_plan_people pe where pe.task_id = p_task;
  k := private.ph_plan_set_task_v22(p_batch, p_project, p_task, p - 'shares', p_reason, p_undo_of);

  if p ? 'shares' then
    if jsonb_typeof(coalesce(p -> 'shares', '{}'::jsonb)) <> 'object' then
      raise exception 'Pembagian jam harus berupa {PIC: bagian}.' using errcode = '22023';
    end if;
    for e in select key, value from jsonb_each(coalesce(p -> 'shares', '{}'::jsonb)) loop
      if e.value <> 'null'::jsonb then
        if jsonb_typeof(e.value) <> 'number' then
          raise exception 'Bagian jam PIC harus angka.' using errcode = '22023';
        end if;
        v := round((e.value::text)::numeric, 3);
        if v <= 0 or v > 1 then
          raise exception 'Bagian jam PIC harus lebih dari 0%% dan paling banyak 100%%.' using errcode = '22023';
        end if;
      end if;
      if not exists (select 1 from public.ph_plan_people where task_id = p_task and profile_id::text = e.key) then
        raise exception 'Bagian jam hanya untuk PIC tipe ini.' using errcode = '22023';
      end if;
    end loop;
    update public.ph_plan_people pe set share = round(((p -> 'shares' ->> pe.profile_id::text))::numeric, 3) where pe.task_id = p_task;
  end if;

  select count(*), count(share), coalesce(sum(share), 0) into v_n, v_set, v_sum from public.ph_plan_people where task_id = p_task;
  if v_set > 0 and (v_sum > 1.0005 or (v_set = v_n and abs(v_sum - 1) > 0.0005) or (v_set < v_n and v_sum >= 0.9995)) then
    if p ? 'shares' then
      raise exception 'Bagian jam PIC harus berjumlah 100%%, dan kurang dari 100%% bila ada PIC tanpa bagian.' using errcode = '22023';
    end if;
    update public.ph_plan_people set share = null where task_id = p_task;
  end if;

  select coalesce(jsonb_object_agg(pe.profile_id::text, pe.share), '{}'::jsonb) into v_new from public.ph_plan_people pe where pe.task_id = p_task;
  if exists (select 1 from jsonb_each(v_old) o where o.value <> 'null'::jsonb and (v_new -> o.key) is distinct from o.value)
     or exists (select 1 from jsonb_each(v_new) n where n.value <> 'null'::jsonb and (v_old -> n.key) is distinct from n.value) then
    insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, coalesce(v_disc, 'electrical_automation'), p_task, 'shares',
      jsonb_build_object('shares', v_old), jsonb_build_object('shares', v_new), p_reason, p_undo_of);
    update public.ph_plan_tasks set updated_at = now(), updated_by = auth.uid() where task_id = p_task;
    k := k + 1;
  end if;
  return k;
end $$;

create or replace function private.ph_plan_set_link(p_batch bigint, p_project uuid, p_from uuid, p_to uuid, p jsonb, p_reason text, p_undo_of bigint)
returns int language plpgsql set search_path = '' as $$
declare
  o public.ph_plan_links;
  v_type text;
  v_lag int;
  v_disc_from text;
  v_disc_to text;
begin
  select discipline into v_disc_from from public.ph_plan_tasks where task_id = p_from and project_id = p_project;
  select discipline into v_disc_to from public.ph_plan_tasks where task_id = p_to and project_id = p_project;
  if v_disc_from is null or v_disc_to is null or v_disc_from <> v_disc_to then
    raise exception 'Link hanya antar tipe pekerjaan proyek dan divisi yang sama.' using errcode = '22023';
  end if;
  if p_from = p_to then
    raise exception 'Tipe pekerjaan tidak bisa di-link ke dirinya sendiri.' using errcode = '22023';
  end if;
  select * into o from public.ph_plan_links where from_task = p_from and to_task = p_to;
  if p is null then
    if o.id is null then return 0; end if;
    delete from public.ph_plan_links where id = o.id;
    insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason, undo_of)
    values (p_batch, auth.uid(), p_project, v_disc_from, p_to, 'link',
      jsonb_build_object('from_task', p_from, 'to_task', p_to, 'type', o.link_type, 'lag_days', o.lag_days, 'active', o.active), null, p_reason, p_undo_of);
    return 1;
  end if;
  v_type := upper(coalesce(p ->> 'type', 'FS'));
  v_lag := coalesce((p ->> 'lag_days')::int, 0);
  if v_type not in ('FS', 'SS', 'FF', 'SF') or v_lag not between -365 and 365 then
    raise exception 'Link tidak valid (% %).', v_type, v_lag using errcode = '22023';
  end if;
  if o.id is not null and o.link_type = v_type and o.lag_days = v_lag and o.active then return 0; end if;
  insert into public.ph_plan_links (project_id, discipline, from_task, to_task, link_type, lag_days, active)
  values (p_project, v_disc_from, p_from, p_to, v_type, v_lag, true)
  on conflict (from_task, to_task) do update set link_type = excluded.link_type, lag_days = excluded.lag_days, active = true;
  insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason, undo_of)
  values (p_batch, auth.uid(), p_project, v_disc_from, p_to, 'link',
    case when o.id is null then null else jsonb_build_object('from_task', p_from, 'to_task', p_to, 'type', o.link_type, 'lag_days', o.lag_days, 'active', o.active) end,
    jsonb_build_object('from_task', p_from, 'to_task', p_to, 'type', v_type, 'lag_days', v_lag, 'active', true), p_reason, p_undo_of);
  return 1;
end $$;

drop function if exists public.ph_plan_get(uuid);
create or replace function public.ph_plan_get(p_project uuid, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_disc text := private.ph_norm_discipline(p_discipline);
begin
  if not (private.ph_can_disc('view', v_disc) or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk badge Anda.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'discipline', v_disc,
    'project', (select jsonb_build_object('id', pr.id, 'code', pr.project_code, 'name', pr.name, 'company', nullif(pr.company, ''))
                from public.projects pr where pr.id = p_project),
    'can_plan', private.ph_can_disc('plan', v_disc),
    'plan', (select jsonb_build_object('version', pp.version, 'seeded_upload', pp.seeded_upload, 'seeded_at', pp.seeded_at,
               'proposal_upload', pp.proposal_upload, 'updated_at', pp.updated_at,
               'updated_by', (select pr.full_name from public.profiles pr where pr.id = pp.updated_by))
             from public.ph_plan_projects pp where pp.project_id = p_project and pp.discipline = v_disc),
    'tasks', (select coalesce(jsonb_agg(jsonb_build_object('task_id', p.task_id, 'type_slot', p.type_slot, 'name', t.name,
                'start', p.start_date, 'finish', p.finish_date, 'duration_days', p.duration_days, 'allocated_hours', p.allocated_hours,
                'mode', p.mode, 'constraint_type', p.constraint_type, 'constraint_date', p.constraint_date, 'progress', t.progress,
                'segments', private.ph_plan_segments_of(p.task_id))
              order by p.type_slot), '[]'::jsonb)
              from public.ph_plan_tasks p join public.project_tasks t on t.id = p.task_id
              where p.project_id = p_project and p.discipline = v_disc),
    'links', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'from_task', l.from_task, 'to_task', l.to_task,
                'from_slot', f.type_slot, 'to_slot', t.type_slot, 'type', l.link_type, 'lag_days', l.lag_days, 'active', l.active)
              order by t.type_slot, f.type_slot), '[]'::jsonb)
              from public.ph_plan_links l join public.ph_plan_tasks f on f.task_id = l.from_task
              join public.ph_plan_tasks t on t.task_id = l.to_task
              where l.project_id = p_project and l.discipline = v_disc),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('task_id', pe.task_id, 'profile_id', pe.profile_id,
                 'name', pr.full_name, 'share', pe.share) order by p.type_slot, pr.full_name), '[]'::jsonb)
               from public.ph_plan_people pe join public.ph_plan_tasks p on p.task_id = pe.task_id
               join public.profiles pr on pr.id = pe.profile_id
               where p.project_id = p_project and p.discipline = v_disc),
    'baseline', (select jsonb_build_object('id', b.id, 'taken_at', b.taken_at, 'upload_id', b.upload_id, 'tasks', b.tasks,
                   'count', (select count(*) from public.ph_plan_baselines x where x.project_id = p_project and x.discipline = v_disc))
                 from public.ph_plan_baselines b where b.project_id = p_project and b.discipline = v_disc and b.is_current),
    'signals', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'task_id', s.task_id, 'kind', s.kind, 'note', s.note,
                  'set_by', (select pr.full_name from public.profiles pr where pr.id = s.set_by), 'set_at', s.set_at) order by s.id), '[]'::jsonb)
                from public.ph_plan_signals s join public.ph_plan_tasks p on p.task_id = s.task_id
                where p.project_id = p_project and p.discipline = v_disc and s.cleared_at is null),
    'changes', (select coalesce(jsonb_agg(x.j order by x.id desc), '[]'::jsonb) from (
                  select c.id, jsonb_build_object('batch_id', c.batch_id, 'at', c.at, 'task_id', c.task_id, 'field', c.field,
                    'old', c.old, 'new', c.new, 'reason', c.reason,
                    'by', (select pr.full_name from public.profiles pr where pr.id = c.by)) as j
                  from public.ph_plan_changes c where c.project_id = p_project and c.discipline = v_disc order by c.id desc limit 50) x)
  );
end $$;

-- 1-click Weave-native plan creation (no Excel workbook needed): seeds 8 standard tasks + empty plan ready to edit in Rencana.
create or replace function public.ph_plan_create(p_project uuid, p_discipline text default 'process') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_names text[] := public.discipline_task_names(v_disc);
  v_batch bigint;
  v_wd numeric := coalesce((select s.workdays_per_week from public.ph_settings s where s.upload_id = private.ph_current()), 5);
begin
  if not private.ph_can_disc('plan', v_disc) then
    raise exception 'Hanya planner divisi ini yang bisa membuat plan.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.ph_plan_projects where project_id = p_project and discipline = v_disc) then
    return public.ph_plan_get(p_project, v_disc);
  end if;

  if v_disc = 'process' then perform public.seed_process_tasks(p_project);
  else perform public.seed_automation_tasks(p_project); end if;

  if (select count(distinct private.ph_type_task(p_project, s, v_names[s], v_disc)) from generate_series(1, array_length(v_names, 1)) s) <> array_length(v_names, 1) then
    raise exception 'Proyek ini belum memiliki % tahap standar yang terpisah.', array_length(v_names, 1) using errcode = '22023';
  end if;

  perform set_config('ph.plan_write', 'on', true);
  v_batch := nextval('public.ph_plan_batch_seq');
  insert into public.ph_plan_projects (project_id, discipline, seeded_upload, proposal_upload, updated_by)
  values (p_project, v_disc, null, null, auth.uid());

  insert into public.ph_plan_tasks (task_id, project_id, discipline, type_slot, start_date, finish_date, duration_days, allocated_hours, updated_by)
  select t.id, p_project, v_disc, s,
    t.planned_start, t.planned_end,
    case when t.planned_start is not null and t.planned_end >= t.planned_start
         then greatest(1, private.ph_workdays(t.planned_start, t.planned_end, v_wd)) end,
    coalesce(t.budget_hours, 0), auth.uid()
  from generate_series(1, array_length(v_names, 1)) s
  join public.project_tasks t on t.id = private.ph_type_task(p_project, s, v_names[s], v_disc);

  insert into public.ph_plan_baselines (project_id, discipline, taken_by, upload_id, tasks)
  select p_project, v_disc, auth.uid(), null,
    jsonb_agg(jsonb_build_object('task_id', pl.task_id, 'type_slot', pl.type_slot,
      'start', pl.start_date, 'finish', pl.finish_date, 'hours', pl.allocated_hours) order by pl.type_slot)
  from public.ph_plan_tasks pl where pl.project_id = p_project and pl.discipline = v_disc;

  insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason)
  select v_batch, auth.uid(), p_project, v_disc, pl.task_id, 'seed', null,
    jsonb_build_object('start', pl.start_date, 'finish', pl.finish_date, 'duration_days', pl.duration_days,
      'hours', pl.allocated_hours, 'source', 'weave_native'), 'seed'
  from public.ph_plan_tasks pl where pl.project_id = p_project and pl.discipline = v_disc;

  return public.ph_plan_get(p_project, v_disc);
end $$;

drop function if exists public.ph_plan_apply(uuid, int, jsonb);
create or replace function public.ph_plan_apply(p_project uuid, p_version int, p_changes jsonb, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_batch bigint := nextval('public.ph_plan_batch_seq');
  x jsonb;
  k int := 0;
begin
  perform private.ph_plan_lock(p_project, p_version, v_disc);
  for x in select e from jsonb_array_elements(coalesce(p_changes -> 'tasks', '[]'::jsonb)) e loop
    k := k + private.ph_plan_set_task(v_batch, p_project, (x ->> 'task_id')::uuid, x - 'task_id', 'edit', null);
  end loop;
  for x in select e from jsonb_array_elements(coalesce(p_changes -> 'links', '[]'::jsonb)) e loop
    k := k + private.ph_plan_set_link(v_batch, p_project, (x ->> 'from_task')::uuid, (x ->> 'to_task')::uuid,
      case when coalesce((x ->> 'remove')::boolean, false) then null else x end, 'edit', null);
  end loop;
  if k > 0 then perform private.ph_plan_finish(p_project, v_disc); end if;
  return public.ph_plan_get(p_project, v_disc);
end $$;

drop function if exists public.ph_plan_undo(uuid, int);
create or replace function public.ph_plan_undo(p_project uuid, p_version int, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_last bigint;
  v_batch bigint;
  c record;
begin
  perform private.ph_plan_lock(p_project, p_version, v_disc);
  select max(e.batch_id) into v_last from public.ph_plan_changes e
  where e.project_id = p_project and e.discipline = v_disc and e.reason = 'edit'
    and not exists (select 1 from public.ph_plan_changes u where u.project_id = p_project and u.discipline = v_disc and u.undo_of = e.batch_id);
  if v_last is null then
    raise exception 'Tidak ada perubahan yang bisa dibatalkan.' using errcode = 'P0002';
  end if;
  v_batch := nextval('public.ph_plan_batch_seq');
  for c in select * from public.ph_plan_changes where batch_id = v_last order by (field = 'shares'), id desc loop
    if c.field = 'link' then
      perform private.ph_plan_set_link(v_batch, p_project, (coalesce(c.old, c.new) ->> 'from_task')::uuid, (coalesce(c.old, c.new) ->> 'to_task')::uuid,
        c.old, 'undo', v_last);
    elsif c.field = 'segments' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('segments', c.old -> 'segments'), 'undo', v_last);
    elsif c.field = 'dates' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id,
        case when private.ph_plan_segments_of(c.task_id) <> '[]'::jsonb then c.old || jsonb_build_object('segments', private.ph_plan_segments_of(c.task_id)) else c.old end,
        'undo', v_last);
    elsif c.field = 'constraint' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, c.old, 'undo', v_last);
    elsif c.field = 'people' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('people', c.old -> 'people'), 'undo', v_last);
    elsif c.field = 'hours' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('allocated_hours', c.old -> 'hours'), 'undo', v_last);
    elsif c.field = 'shares' then
      perform private.ph_plan_set_task(v_batch, p_project, c.task_id, jsonb_build_object('shares',
        (select coalesce(jsonb_object_agg(x.key, x.value), '{}'::jsonb) from jsonb_each(c.old -> 'shares') x
         where exists (select 1 from public.ph_plan_people pe where pe.task_id = c.task_id and pe.profile_id::text = x.key))), 'undo', v_last);
    end if;
  end loop;
  if not exists (select 1 from public.ph_plan_changes where batch_id = v_batch) then
    insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason, undo_of)
    values (v_batch, auth.uid(), p_project, v_disc, null, 'noop', null, null, 'undo', v_last);
  end if;
  perform private.ph_plan_finish(p_project, v_disc);
  return public.ph_plan_get(p_project, v_disc);
end $$;

drop function if exists public.ph_plan_baseline_take(uuid, int);
create or replace function public.ph_plan_baseline_take(p_project uuid, p_version int, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_disc text := private.ph_norm_discipline(p_discipline);
begin
  perform private.ph_plan_lock(p_project, p_version, v_disc);
  update public.ph_plan_baselines set is_current = false where project_id = p_project and discipline = v_disc and is_current;
  insert into public.ph_plan_baselines (project_id, discipline, taken_by, upload_id, tasks)
  select p_project, v_disc, auth.uid(), null, jsonb_agg(jsonb_build_object('task_id', p.task_id, 'type_slot', p.type_slot,
    'start', p.start_date, 'finish', p.finish_date, 'hours', p.allocated_hours) order by p.type_slot)
  from public.ph_plan_tasks p where p.project_id = p_project and p.discipline = v_disc;
  update public.ph_plan_projects set updated_at = now(), updated_by = auth.uid() where project_id = p_project and discipline = v_disc;
  return public.ph_plan_get(p_project, v_disc);
end $$;

create or replace function public.ph_plan_signal_set(p_task uuid, p_kind text, p_note text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_project uuid; v_disc text;
begin
  select p.project_id, p.discipline into v_project, v_disc from public.ph_plan_tasks p where p.task_id = p_task;
  if v_project is null then
    raise exception 'Tipe ini belum punya plan Weave.' using errcode = 'P0002';
  end if;
  if not private.ph_can_disc('plan', v_disc) then
    raise exception 'Hanya planner divisi ini yang bisa memberi sinyal.' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('blocker', 'menunggu_klien', 'keputusan', 'material', 'sdm') then
    raise exception 'Jenis sinyal tidak dikenal: %.', coalesce(p_kind, '') using errcode = '22023';
  end if;
  update public.ph_plan_signals set note = left(btrim(coalesce(p_note, '')), 500), set_by = auth.uid(), set_at = now()
  where task_id = p_task and kind = p_kind and cleared_at is null;
  if not found then
    insert into public.ph_plan_signals (task_id, kind, note, set_by) values (p_task, p_kind, left(btrim(coalesce(p_note, '')), 500), auth.uid());
  end if;
  return public.ph_plan_get(v_project, v_disc);
end $$;

create or replace function public.ph_plan_signal_clear(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_project uuid; v_disc text;
begin
  select p.project_id, p.discipline into v_project, v_disc
    from public.ph_plan_signals s join public.ph_plan_tasks p on p.task_id = s.task_id
   where s.id = p_id and s.cleared_at is null;
  if v_project is null then
    raise exception 'Sinyal ini tidak ada atau sudah dihapus.' using errcode = 'P0002';
  end if;
  if not private.ph_can_disc('plan', v_disc) then
    raise exception 'Hanya planner divisi ini yang bisa menghapus sinyal.' using errcode = '42501';
  end if;
  update public.ph_plan_signals set cleared_by = auth.uid(), cleared_at = now() where id = p_id and cleared_at is null;
  return public.ph_plan_get(v_project, v_disc);
end $$;

-- ─── 7. Multi-discipline MS Project Maps, Import, Sync, Weekly Status ───────────
drop function if exists public.ph_mpp_maps();
create or replace function public.ph_mpp_maps(p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_disc text := private.ph_norm_discipline(p_discipline);
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('project_id', m.project_id, 'code', p.project_code, 'root_name', m.root_name,
            'picks', m.picks, 'updated_at', m.updated_at) order by p.project_code), '[]'::jsonb)
          from public.ph_mpp_maps m join public.projects p on p.id = m.project_id
          where m.discipline = v_disc);
end $$;

drop function if exists public.ph_mpp_map_set(uuid, text, jsonb);
create or replace function public.ph_mpp_map_set(p_project uuid, p_root_name text, p_picks jsonb, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_picks jsonb := '{}'::jsonb;
  k text;
  v jsonb;
begin
  if not private.ph_can_disc('plan', v_disc) then
    raise exception 'Hanya planner divisi ini yang bisa menyimpan pemetaan MS Project.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
  if p_picks is not null and jsonb_typeof(p_picks) <> 'object' then
    raise exception 'Pilihan task harus berupa objek {tipe: [UID]}.' using errcode = '22023';
  end if;
  for k, v in select * from jsonb_each(coalesce(p_picks, '{}'::jsonb)) loop
    if k !~ '^[1-8]$' or jsonb_typeof(v) <> 'array'
       or exists (select 1 from jsonb_array_elements(v) x where jsonb_typeof(x) <> 'number' or (x::text)::numeric <> trunc((x::text)::numeric)) then
      raise exception 'Pilihan task tidak valid untuk tipe %.', k using errcode = '22023';
    end if;
    if jsonb_array_length(v) > 0 then v_picks := v_picks || jsonb_build_object(k, v); end if;
  end loop;
  insert into public.ph_mpp_maps (project_id, discipline, root_name, picks, updated_by, updated_at)
  values (p_project, v_disc, left(btrim(coalesce(p_root_name, '')), 300), v_picks, auth.uid(), now())
  on conflict (project_id, discipline) do update set root_name = excluded.root_name, picks = excluded.picks,
    updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  return public.ph_mpp_maps(v_disc);
end $$;

drop function if exists private.ph_mpp_check(jsonb);
create or replace function private.ph_mpp_check(p jsonb, p_discipline text default 'electrical_automation') returns void
language plpgsql stable set search_path = '' as $$
declare
  v_div text := private.ph_division_match(p_discipline);
  x jsonb;
  v_slots int[] := '{}';
  v_s int;
  v_start date;
  v_finish date;
begin
  if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p -> 'types') is distinct from 'array' then
    raise exception 'Data impor tidak lengkap.' using errcode = '22023';
  end if;
  if length(coalesce(p ->> 'file_name', '')) not between 1 and 300 or length(coalesce(p ->> 'revision', '')) > 10 then
    raise exception 'Nama file impor tidak valid.' using errcode = '22023';
  end if;
  for x in select e from jsonb_array_elements(p -> 'types') e loop
    v_s := (x ->> 'slot')::int;
    if v_s is null or v_s not between 1 and 8 or v_s = any (v_slots) then
      raise exception 'Tipe pekerjaan % tidak valid atau dobel.', coalesce(x ->> 'slot', '?') using errcode = '22023';
    end if;
    v_slots := v_slots || v_s;
    v_start := (x ->> 'start')::date; v_finish := (x ->> 'finish')::date;
    if (v_start is null) <> (v_finish is null) or v_finish < v_start then
      raise exception 'Tanggal tipe % tidak valid: selesai sebelum mulai.', v_s using errcode = '22023';
    end if;
    if coalesce((x ->> 'hours')::numeric, 0) not between 0 and 100000 then
      raise exception 'Jam tipe % tidak valid.', v_s using errcode = '22023';
    end if;
    if exists (select 1 from jsonb_array_elements_text(coalesce(x -> 'people', '[]'::jsonb)) u
               where not exists (select 1 from public.profiles pr where pr.id = u::uuid
                                   and lower(btrim(coalesce(pr.division, ''))) = v_div)) then
      raise exception 'PIC tipe % harus orang divisi %.', v_s, initcap(v_div) using errcode = '22023';
    end if;
  end loop;
  for x in select e from jsonb_array_elements(coalesce(p -> 'links', '[]'::jsonb)) e loop
    if (x ->> 'from')::int not between 1 and 8 or (x ->> 'to')::int not between 1 and 8 or (x ->> 'from') = (x ->> 'to')
       or upper(coalesce(x ->> 'type', 'FS')) not in ('FS', 'SS', 'FF', 'SF') or coalesce((x ->> 'lag')::int, 0) not between -365 and 365 then
      raise exception 'Link di file tidak valid.' using errcode = '22023';
    end if;
  end loop;
  if private.ph_links_loop(coalesce(p -> 'links', '[]'::jsonb)) then
    raise exception 'Link di file membentuk lingkaran (loop).' using errcode = '22023';
  end if;
end $$;

drop function if exists public.ph_mpp_import(uuid, jsonb);
create or replace function public.ph_mpp_import(p_project uuid, p jsonb, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql security definer set search_path = '' set jit = off as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_names text[] := public.discipline_task_names(v_disc);
  v_id bigint;
  v_batch bigint;
  v_wd numeric := coalesce((select s.workdays_per_week from public.ph_settings s where s.upload_id = private.ph_current()), 5);
  v_seed boolean;
begin
  if not private.ph_can_disc('plan', v_disc) then
    raise exception 'Hanya planner divisi ini yang bisa mengimpor MS Project.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Proyek tidak ada.' using errcode = 'P0002';
  end if;
  perform private.ph_mpp_check(p, v_disc);
  v_seed := not exists (select 1 from public.ph_plan_projects where project_id = p_project and discipline = v_disc);

  insert into public.ph_mpp_imports (project_id, discipline, imported_by, file_name, revision, file_saved_at, root_name, types, links, baseline, outcome)
  values (p_project, v_disc, auth.uid(), p ->> 'file_name', nullif(p ->> 'revision', ''), (nullif(p ->> 'saved_at', ''))::timestamptz,
    nullif(p ->> 'root_name', ''), p -> 'types', coalesce(p -> 'links', '[]'::jsonb), nullif(p -> 'baseline', 'null'::jsonb),
    case when v_seed then 'seeded' else 'proposal' end)
  returning id into v_id;
  if not v_seed then
    return jsonb_build_object('import_id', v_id, 'outcome', 'proposal');
  end if;

  perform set_config('ph.plan_write', 'on', true);
  if v_disc = 'process' then perform public.seed_process_tasks(p_project);
  else perform public.seed_automation_tasks(p_project); end if;

  if (select count(distinct private.ph_type_task(p_project, s, v_names[s], v_disc)) from generate_series(1, 8) s) <> 8 then
    raise exception 'Proyek ini belum punya 8 tugas % yang terpisah.', v_disc using errcode = '22023';
  end if;
  v_batch := nextval('public.ph_plan_batch_seq');
  insert into public.ph_plan_projects (project_id, discipline, seeded_upload, proposal_upload, updated_by)
  values (p_project, v_disc, null, null, auth.uid());

  insert into public.ph_plan_tasks (task_id, project_id, discipline, type_slot, start_date, finish_date, duration_days, allocated_hours, updated_by)
  select private.ph_type_task(p_project, s, v_names[s], v_disc), p_project, v_disc, s,
    (t ->> 'start')::date, (t ->> 'finish')::date,
    case when t ->> 'start' is not null then greatest(1, private.ph_workdays((t ->> 'start')::date, (t ->> 'finish')::date, v_wd)) end,
    coalesce((t ->> 'hours')::numeric, 0), auth.uid()
  from generate_series(1, 8) s
  left join lateral (select e from jsonb_array_elements(p -> 'types') e where (e ->> 'slot')::int = s) f(t) on true;

  insert into public.ph_plan_people (task_id, profile_id)
  select pt.task_id, u::uuid
  from jsonb_array_elements(p -> 'types') e
  join public.ph_plan_tasks pt on pt.project_id = p_project and pt.discipline = v_disc and pt.type_slot = (e ->> 'slot')::int
  cross join lateral jsonb_array_elements_text(coalesce(e -> 'people', '[]'::jsonb)) u
  on conflict do nothing;

  insert into public.ph_plan_links (project_id, discipline, from_task, to_task, link_type, lag_days)
  select p_project, v_disc, f.task_id, t.task_id, upper(coalesce(l ->> 'type', 'FS')), coalesce((l ->> 'lag')::int, 0)
  from jsonb_array_elements(coalesce(p -> 'links', '[]'::jsonb)) l
  join public.ph_plan_tasks f on f.project_id = p_project and f.discipline = v_disc and f.type_slot = (l ->> 'from')::int
  join public.ph_plan_tasks t on t.project_id = p_project and t.discipline = v_disc and t.type_slot = (l ->> 'to')::int
  on conflict (from_task, to_task) do nothing;

  update public.project_tasks pt set planned_start = pl.start_date, planned_end = pl.finish_date, budget_hours = pl.allocated_hours
  from public.ph_plan_tasks pl where pl.project_id = p_project and pl.discipline = v_disc and pt.id = pl.task_id;

  insert into public.ph_plan_baselines (project_id, discipline, taken_by, upload_id, tasks)
  select p_project, v_disc, auth.uid(), null, jsonb_agg(jsonb_build_object('task_id', pl.task_id, 'type_slot', pl.type_slot,
    'start', coalesce((b ->> 'start')::date, pl.start_date), 'finish', coalesce((b ->> 'finish')::date, pl.finish_date),
    'hours', coalesce((b ->> 'hours')::numeric, pl.allocated_hours)) order by pl.type_slot)
  from public.ph_plan_tasks pl
  left join lateral (select e from jsonb_array_elements(coalesce(nullif(p -> 'baseline', 'null'::jsonb), '[]'::jsonb)) e
                     where (e ->> 'slot')::int = pl.type_slot) bl(b) on true
  where pl.project_id = p_project and pl.discipline = v_disc;

  insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason)
  select v_batch, auth.uid(), p_project, v_disc, pl.task_id, 'seed', null,
    jsonb_build_object('start', pl.start_date, 'finish', pl.finish_date, 'duration_days', pl.duration_days, 'hours', pl.allocated_hours,
      'source', 'mpp', 'file', p ->> 'file_name'), 'seed'
  from public.ph_plan_tasks pl where pl.project_id = p_project and pl.discipline = v_disc;

  return jsonb_build_object('import_id', v_id, 'outcome', 'seeded');
end $$;

drop function if exists public.ph_mpp_latest(text);
create or replace function public.ph_mpp_latest(p_code text, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_pid uuid;
begin
  if not (private.ph_can('view') or coalesce(public.is_admin(), false)) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  select id into v_pid from public.projects where project_code = btrim(coalesce(p_code, ''));
  if v_pid is null then raise exception 'Proyek % tidak ada di Weave.', coalesce(p_code, '') using errcode = 'P0002'; end if;
  return (select jsonb_build_object('id', m.id, 'file_name', m.file_name, 'revision', m.revision, 'imported_at', m.imported_at,
      'by', pr.full_name, 'outcome', m.outcome, 'root_name', m.root_name, 'types', m.types, 'links', m.links, 'baseline', m.baseline,
      'synced', m.synced)
    from public.ph_mpp_imports m left join public.profiles pr on pr.id = m.imported_by
    where m.project_id = v_pid and m.discipline = v_disc order by m.id desc limit 1);
end $$;

drop function if exists public.ph_mpp_sync(uuid, int, bigint, int[]);
create or replace function public.ph_mpp_sync(p_project uuid, p_version int, p_import bigint, p_slots int[], p_discipline text default 'electrical_automation') returns jsonb
language plpgsql security definer set search_path = '' set jit = off as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  m public.ph_mpp_imports;
  v_batch bigint := nextval('public.ph_plan_batch_seq');
  v_task uuid;
  t jsonb;
  l record;
  s int;
  k int := 0;
begin
  perform private.ph_plan_lock(p_project, p_version, v_disc);
  select * into m from public.ph_mpp_imports where id = p_import and project_id = p_project and discipline = v_disc;
  if m.id is null then raise exception 'Impor MPP tidak ada untuk proyek ini.' using errcode = 'P0002'; end if;
  if exists (select 1 from public.ph_mpp_imports where project_id = p_project and discipline = v_disc and id > p_import) then
    raise exception 'Ada impor MPP yang lebih baru; muat ulang halaman.' using errcode = '40001';
  end if;
  for s in select distinct x from unnest(coalesce(p_slots, '{}')) x where x between 1 and 8 order by 1 loop
    select e into t from jsonb_array_elements(m.types) e where (e ->> 'slot')::int = s;
    if t is null then continue; end if;
    select pt.task_id into v_task from public.ph_plan_tasks pt where pt.project_id = p_project and pt.discipline = v_disc and pt.type_slot = s;
    if v_task is null then continue; end if;
    k := k + private.ph_plan_set_task(v_batch, p_project, v_task,
      jsonb_build_object('start', t ->> 'start', 'finish', t ->> 'finish', 'allocated_hours', coalesce((t ->> 'hours')::numeric, 0))
      || case when jsonb_array_length(coalesce(t -> 'people', '[]'::jsonb)) > 0 then jsonb_build_object('people', t -> 'people') else '{}'::jsonb end,
      'mpp_sync', null);
    for l in select from_task, to_task from public.ph_plan_links where project_id = p_project and discipline = v_disc and to_task = v_task loop
      k := k + private.ph_plan_set_link(v_batch, p_project, l.from_task, l.to_task, null, 'mpp_sync', null);
    end loop;
    for l in
      select f.task_id as from_task, upper(coalesce(e ->> 'type', 'FS')) as type, coalesce((e ->> 'lag')::int, 0) as lag
      from jsonb_array_elements(m.links) e
      join public.ph_plan_tasks f on f.project_id = p_project and f.discipline = v_disc and f.type_slot = (e ->> 'from')::int
      where (e ->> 'to')::int = s
    loop
      k := k + private.ph_plan_set_link(v_batch, p_project, l.from_task, v_task,
        jsonb_build_object('type', l.type, 'lag_days', l.lag), 'mpp_sync', null);
    end loop;
  end loop;
  if k > 0 then
    perform private.ph_plan_finish(p_project, v_disc);
    update public.ph_plan_baselines set is_current = false where project_id = p_project and discipline = v_disc and is_current;
    insert into public.ph_plan_baselines (project_id, discipline, taken_by, upload_id, tasks)
    select p_project, v_disc, auth.uid(), null, jsonb_agg(jsonb_build_object('task_id', pt.task_id, 'type_slot', pt.type_slot,
      'start', pt.start_date, 'finish', pt.finish_date, 'hours', pt.allocated_hours) order by pt.type_slot)
    from public.ph_plan_tasks pt where pt.project_id = p_project and pt.discipline = v_disc;
    update public.ph_mpp_imports set synced = synced || coalesce((
      select jsonb_agg(jsonb_build_object('slot', x, 'at', now(), 'by', auth.uid())) from unnest(p_slots) x), '[]'::jsonb)
    where id = p_import;
  end if;
  return public.ph_plan_get(p_project, v_disc);
end $$;

drop function if exists public.ph_mpp_status_list(uuid);
create or replace function public.ph_mpp_status_list(p_project uuid, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_disc text := private.ph_norm_discipline(p_discipline);
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('week', s.week, 'status_date', s.status_date, 'types', s.types, 'file_name', s.file_name,
            'saved_at', s.saved_at, 'saved_by', (select pr.full_name from public.profiles pr where pr.id = s.saved_by)) order by s.week desc), '[]'::jsonb)
          from (select * from public.ph_mpp_status where project_id = p_project and discipline = v_disc order by week desc limit 12) s);
end $$;

drop function if exists public.ph_mpp_status_set(uuid, date, jsonb, text, bigint);
create or replace function public.ph_mpp_status_set(p_project uuid, p_status_date date, p_types jsonb,
  p_file_name text default null, p_import bigint default null, p_discipline text default 'electrical_automation')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  e jsonb;
  v_types jsonb := '[]'::jsonb;
  v_pct numeric;
begin
  if not private.ph_can_disc('plan', v_disc) then
    raise exception 'Hanya planner divisi ini yang bisa menyimpan progress MS Project.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
  if p_status_date is null or p_status_date < date '2020-01-01' or p_status_date > (now() at time zone 'Asia/Jakarta')::date + 31 then
    raise exception 'Tanggal status tidak masuk akal.' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_types, 'null'::jsonb)) <> 'array' then
    raise exception 'Progress per tipe harus berupa daftar.' using errcode = '22023';
  end if;
  for e in select x from jsonb_array_elements(p_types) x loop
    if coalesce(e ->> 'slot', '') !~ '^[1-8]$' then
      raise exception 'Tipe harus 1–8.' using errcode = '22023';
    end if;
    if jsonb_typeof(e -> 'pct') <> 'number' then
      raise exception 'Progress tipe % harus angka.', e ->> 'slot' using errcode = '22023';
    end if;
    v_pct := round((e ->> 'pct')::numeric, 4);
    if v_pct < 0 or v_pct > 1 then
      raise exception 'Progress tipe % harus 0–100%%.', e ->> 'slot' using errcode = '22023';
    end if;
    v_types := v_types || jsonb_build_array(jsonb_build_object('slot', (e ->> 'slot')::int, 'pct', trim_scale(v_pct),
      'actual_start', (nullif(e ->> 'actual_start', ''))::date, 'actual_finish', (nullif(e ->> 'actual_finish', ''))::date,
      'tasks', coalesce((e ->> 'tasks')::int, 0)));
  end loop;
  insert into public.ph_mpp_status (project_id, discipline, week, status_date, types, file_name, import_id, saved_by, saved_at)
  values (p_project, v_disc, p_status_date - (extract(isodow from p_status_date)::int - 1), p_status_date, v_types,
    left(nullif(btrim(coalesce(p_file_name, '')), ''), 200), p_import, auth.uid(), now())
  on conflict (project_id, discipline, week) do update set status_date = excluded.status_date, types = excluded.types,
    file_name = excluded.file_name, import_id = excluded.import_id, saved_by = excluded.saved_by, saved_at = excluded.saved_at;
  return public.ph_mpp_status_list(p_project, v_disc);
end $$;

drop function if exists private.ph_with_mpp_status(jsonb);
create or replace function private.ph_with_mpp_status(j jsonb, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  p jsonb; t jsonb; out jsonb := '[]'::jsonb; types jsonb; v_pid uuid; cur record; prev record; x jsonb; px jsonb;
begin
  if j is null or jsonb_typeof(j -> 'projects') <> 'array' then return j; end if;
  for p in select e from jsonb_array_elements(j -> 'projects') e loop
    v_pid := coalesce(nullif(p ->> 'project_id', '')::uuid, (select pr.id from public.projects pr where pr.project_code = p ->> 'code' limit 1));
    select * into cur from public.ph_mpp_status s where s.project_id = v_pid and s.discipline = v_disc order by s.week desc limit 1;
    if v_pid is null or cur.project_id is null then out := out || jsonb_build_array(p); continue; end if;
    select * into prev from public.ph_mpp_status s where s.project_id = v_pid and s.discipline = v_disc and s.week < cur.week order by s.week desc limit 1;
    types := '[]'::jsonb;
    for t in select e from jsonb_array_elements(coalesce(p -> 'types', '[]'::jsonb)) e loop
      select e into x from jsonb_array_elements(cur.types) e where (e ->> 'slot')::int = (t ->> 'slot')::int;
      px := null;
      if prev.project_id is not null then select e into px from jsonb_array_elements(prev.types) e where (e ->> 'slot')::int = (t ->> 'slot')::int; end if;
      types := types || jsonb_build_array(case when x is null then t else t || jsonb_build_object(
        'mpp_pct', (x ->> 'pct')::numeric, 'mpp_pct_date', cur.status_date, 'mpp_pct_prev', (px ->> 'pct')::numeric,
        'mpp_actual_start', x ->> 'actual_start', 'mpp_actual_finish', x ->> 'actual_finish') end);
    end loop;
    out := out || jsonb_build_array(p || jsonb_build_object('types', types, 'mpp_status_date', cur.status_date));
  end loop;
  return jsonb_set(j, '{projects}', out);
end $$;

-- ─── 8. Single Project Page & S-Curve (per discipline) ──────────────────────────
drop function if exists public.ph_project(text);
create or replace function public.ph_project(p_code text, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' set jit = off as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_pid uuid;
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_week date;
  v_out jsonb;
begin
  if not (private.ph_can('view') or coalesce(public.is_admin(), false)) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  select p.id into v_pid from public.projects p where p.project_code = btrim(coalesce(p_code, ''));
  if v_pid is null then
    raise exception 'Proyek % tidak ada di Weave.', coalesce(p_code, '') using errcode = 'P0002';
  end if;
  v_week := v_today - ((extract(isodow from v_today)::int - 1));

  with
  hrs as materialized (select * from private.ph_task_hours(v_pid)),
  base as materialized (
    select b.taken_at, b.tasks from public.ph_plan_baselines b where b.project_id = v_pid and b.discipline = v_disc and b.is_current
  ),
  -- Weighted leaf rollup per task so parent stages with sub-tasks (e.g. Process 1 P&ID with 1.1..1.5) display exact rolled-up progress.
  raw_tasks as materialized (
    select t.id, t.parent_id, t.discipline, t.wbs, t.name, t.sort_order, coalesce(t.weight, 1) as weight,
      coalesce((select u.to_progress from public.task_progress_updates u
                where u.task_id = t.id and u.status = 'approved' and u.log_date <= v_today
                order by u.log_date desc, u.to_progress desc limit 1), t.progress) as self_progress,
      t.planned_start, t.planned_end, t.budget_hours, coalesce(t.opening_hours, 0) as opening_hours,
      not exists (select 1 from public.project_tasks c where c.parent_id = t.id and c.archived_at is null) as is_leaf
    from public.project_tasks t
    where t.project_id = v_pid and t.archived_at is null
  ),
  leaf_root as materialized (
    select rt.id, rt.self_progress, rt.weight,
      coalesce(p3.id, p2.id, p1.id, rt.id) as root_id
    from raw_tasks rt
    left join raw_tasks p1 on p1.id = rt.parent_id
    left join raw_tasks p2 on p2.id = p1.parent_id
    left join raw_tasks p3 on p3.id = p2.parent_id
    where rt.is_leaf
  ),
  root_prog as materialized (
    select lr.root_id,
      coalesce(sum(lr.self_progress * lr.weight) / nullif(sum(lr.weight), 0), 0) as rolled_progress
    from leaf_root lr
    group by lr.root_id
  ),
  task_rows as (
    select t.id, t.parent_id, t.discipline, t.wbs, t.name, t.sort_order,
      case when not t.is_leaf and t.parent_id is null and rp.root_id is not null then rp.rolled_progress
           else t.self_progress end as progress,
      case when pt.discipline = v_disc then pt.type_slot end as type_slot,
      case when pt.discipline = v_disc then pt.mode end as mode,
      case when pt.discipline = v_disc then pt.constraint_type end as constraint_type,
      case when pt.discipline = v_disc then pt.constraint_date end as constraint_date,
      coalesce(case when pt.discipline = v_disc then pt.start_date end, t.planned_start) as plan_start,
      coalesce(case when pt.discipline = v_disc then pt.finish_date end, t.planned_end) as plan_finish,
      coalesce(case when pt.discipline = v_disc then pt.allocated_hours end, t.budget_hours) as allocated,
      (select (be ->> 'start')::date from base, jsonb_array_elements(base.tasks) be where (be ->> 'task_id')::uuid = t.id limit 1) as base_start,
      (select (be ->> 'finish')::date from base, jsonb_array_elements(base.tasks) be where (be ->> 'task_id')::uuid = t.id limit 1) as base_finish,
      (select (be ->> 'hours')::numeric from base, jsonb_array_elements(base.tasks) be where (be ->> 'task_id')::uuid = t.id limit 1) as base_hours,
      t.opening_hours,
      (select coalesce(sum(h.hours), 0) from hrs h where h.task_id = t.id) + t.opening_hours as hours,
      (select min(h.log_date) from hrs h where h.task_id = t.id and h.hours > 0) as first_log,
      (select max(h.log_date) from hrs h where h.task_id = t.id and h.hours > 0) as last_log,
      (select max(u.to_progress) from public.task_progress_updates u where u.task_id = t.id and u.status = 'pending') as pending,
      (select coalesce(jsonb_agg(pr.full_name order by pr.full_name), '[]'::jsonb)
         from public.ph_plan_people pp join public.profiles pr on pr.id = pp.profile_id where pp.task_id = t.id) as pics,
      (select pr.full_name from hrs h join public.profiles pr on pr.id = h.user_id
         where h.task_id = t.id and h.hours > 0 order by h.log_date desc, pr.full_name limit 1) as last_pic,
      (select coalesce(jsonb_agg(s.kind order by s.kind), '[]'::jsonb)
         from public.ph_plan_signals s where s.task_id = t.id and s.cleared_at is null) as signals
    from raw_tasks t
    left join root_prog rp on rp.root_id = t.id
    left join public.ph_plan_tasks pt on pt.task_id = t.id
  )
  select jsonb_build_object(
    'discipline', private.ph_discipline_meta(v_disc),
    'today', v_today,
    'project', (select jsonb_build_object('id', p.id, 'code', p.project_code, 'name', p.name, 'client', p.company,
                  'description', p.description, 'active', p.is_active) from public.projects p where p.id = v_pid),
    'plan', (select jsonb_build_object('version', pp.version, 'seeded_at', pp.seeded_at, 'updated_at', pp.updated_at,
                  'proposal_upload', pp.proposal_upload, 'baseline_at', (select taken_at from base))
             from public.ph_plan_projects pp where pp.project_id = v_pid and pp.discipline = v_disc),
    'tasks', coalesce((select jsonb_agg(jsonb_build_object(
                  'id', r.id, 'parent_id', r.parent_id, 'discipline', r.discipline, 'wbs', r.wbs, 'name', r.name,
                  'sort_order', r.sort_order, 'progress', r.progress, 'type_slot', r.type_slot, 'mode', r.mode,
                  'constraint', r.constraint_type, 'constraint_date', r.constraint_date,
                  'plan_start', r.plan_start, 'plan_finish', r.plan_finish, 'allocated', r.allocated,
                  'base_start', r.base_start, 'base_finish', r.base_finish, 'base_hours', r.base_hours,
                  'opening_hours', r.opening_hours, 'hours', r.hours,
                  'first_log', r.first_log, 'last_log', r.last_log, 'pending', r.pending,
                  'pics', r.pics, 'last_pic', r.last_pic, 'signals', r.signals)
                order by r.discipline, coalesce(r.type_slot, 99), r.sort_order, r.name) from task_rows r), '[]'::jsonb),
    'links', coalesce((select jsonb_agg(jsonb_build_object('from', l.from_task, 'to', l.to_task, 'type', l.link_type, 'lag', l.lag_days)
                order by l.id) from public.ph_plan_links l where l.project_id = v_pid and l.discipline = v_disc and l.active), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('name', q.name, 'hours', q.hours, 'last_log', q.last_log, 'weeks', q.weeks)
             order by q.hours desc, q.name)
      from (
        select pr.full_name as name, sum(h.hours) as hours, max(h.log_date) as last_log,
          (select coalesce(jsonb_agg(jsonb_build_object('week', g.wk, 'hours', g.wh) order by g.wk), '[]'::jsonb)
             from (select (h2.log_date - (extract(isodow from h2.log_date)::int - 1)) as wk, sum(h2.hours) as wh
                   from hrs h2 where h2.user_id = h.user_id and h2.log_date >= v_week - 49
                   group by 1) g) as weeks
        from hrs h join public.profiles pr on pr.id = h.user_id
        group by h.user_id, pr.full_name
        having sum(h.hours) > 0
      ) q), '[]'::jsonb),
    'untasked_hours', (select coalesce(sum(coalesce(w.hours, 0)), 0) - coalesce((select sum(h.hours) from hrs h), 0)
                       from public.work_logs w
                       where w.project_id = v_pid and not w.is_leave and coalesce(w.category, 'project') = 'project'),
    'changes', coalesce((
      select jsonb_agg(jsonb_build_object('at', c.at, 'by', pr.full_name, 'task_id', c.task_id, 'field', c.field,
               'old', c.old, 'new', c.new, 'reason', c.reason) order by c.id desc)
      from (select * from public.ph_plan_changes c where c.project_id = v_pid and c.discipline = v_disc and c.at >= now() - interval '14 days'
            order by c.id desc limit 40) c
      left join public.profiles pr on pr.id = c.by), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $$;

drop function if exists public.ph_curve(uuid);
create or replace function public.ph_curve(p_project uuid, p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' set jit = off as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_div text := private.ph_division_match(v_disc);
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_opening numeric := 0;
  v_out jsonb;
begin
  if not (private.ph_can('view') or public.is_admin()) then
    raise exception 'Project Hours belum dibuka untuk akun Anda.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;

  select coalesce(sum(coalesce(t.opening_hours, 0)), 0) into v_opening
  from public.project_tasks t
  where t.project_id = p_project and t.discipline = v_disc and t.archived_at is null;

  with
  types as materialized (
    select t.id, coalesce(pt.allocated_hours, t.budget_hours, 0)::numeric as alloc,
      coalesce(pt.start_date, t.planned_start) as start_date, t.progress
    from public.project_tasks t
    left join public.ph_plan_tasks pt on pt.task_id = t.id and pt.discipline = v_disc
    where t.project_id = p_project and t.parent_id is null and t.discipline = v_disc and t.archived_at is null
  ),
  leaves as materialized (
    select t.id, coalesce(p3.id, p2.id, p1.id, t.id) as root_id, coalesce(t.weight, 1)::numeric as weight, t.progress
    from public.project_tasks t
    left join public.project_tasks p1 on p1.id = t.parent_id
    left join public.project_tasks p2 on p2.id = p1.parent_id
    left join public.project_tasks p3 on p3.id = p2.parent_id
    where t.project_id = p_project and t.discipline = v_disc and t.archived_at is null
      and coalesce(p3.id, p2.id, p1.id, t.id) in (select id from types)
      and not exists (select 1 from public.project_tasks c where c.parent_id = t.id and c.archived_at is null)
  ),
  leaf_weights as materialized (
    select root_id, nullif(sum(weight), 0) as total_w from leaves group by root_id
  ),
  hrs as materialized (
    select h.log_date, h.hours
    from private.ph_task_hours(p_project) h
    join public.project_tasks t on t.id = h.task_id
    left join public.project_tasks p1 on p1.id = t.parent_id
    left join public.project_tasks p2 on p2.id = p1.parent_id
    left join public.project_tasks p3 on p3.id = p2.parent_id
    join public.profiles pr on pr.id = h.user_id
    where t.discipline = v_disc
      and coalesce(p3.id, p2.id, p1.id, t.id) in (select id from types)
      and lower(btrim(coalesce(pr.division, ''))) = v_div
      and h.hours > 0
  ),
  first_day as (
    select case when x.d is null then null else greatest(x.d, v_today - 7 * 155) end as d
    from (select least((select min(log_date) from hrs), (select min(start_date) from types)) as d) x
  ),
  wk as (
    select (f.d - (extract(isodow from f.d)::int - 1) + 7 * g)::date as w
    from first_day f, generate_series(0, 156) g
    where f.d is not null
  )
  select jsonb_build_object(
    'today', v_today,
    'alloc', (select coalesce(sum(alloc), 0) from types),
    'opening_hours', v_opening,
    'weeks', coalesce((select jsonb_agg(jsonb_build_object('week', w.w,
        'logged', (select round(v_opening + coalesce(sum(h.hours), 0), 1) from hrs h where h.log_date <= w.w + 6),
        'earned', (select round(coalesce(sum(ty.alloc * coalesce(
                      (select sum(lf.weight * coalesce(
                          (select u.to_progress from public.task_progress_updates u
                           where u.task_id = lf.id and u.status = 'approved' and u.log_date <= w.w + 6
                           order by u.log_date desc, u.to_progress desc limit 1),
                          case when w.w + 6 >= v_today and not exists (select 1 from public.task_progress_updates u2
                            where u2.task_id = lf.id and u2.status = 'approved') then lf.progress end, 0))
                        / lw.total_w
                       from leaves lf join leaf_weights lw on lw.root_id = lf.root_id
                       where lf.root_id = ty.id), 0)), 0), 1)
                   from types ty))
      order by w.w) from wk w where w.w <= v_today), '[]'::jsonb))
  into v_out;
  return v_out;
end $$;

-- ─── 9. Weave-Native Multi-Discipline Engine (Process — no Excel upload needed) ─
-- Returns the EXACT same JSON payload contract as private.ph_build() + TV updates/team/load,
-- reading directly from projects, project_tasks (with weighted sub-task rollup!), ph_plan_*, work_logs, and ph_mpp_status.
create or replace function private.ph_native_projects(p_discipline text)
returns table (slot int, project_id uuid, code text, name text, company text)
language sql stable rows 40 set search_path = '' as $$
  with disc as (select private.ph_norm_discipline(p_discipline) as k, private.ph_division_match(p_discipline) as div),
  raw as (
    select p.id, p.parent_project_id, p.project_code, p.name, p.company,
      exists (select 1 from public.ph_plan_projects pp, disc where pp.project_id = p.id and pp.discipline = disc.k) as has_plan,
      coalesce((select sum(coalesce(w.hours, 0)) from public.work_logs w
                join public.profiles pr on pr.id = w.user_id, disc
                where w.project_id = p.id and not w.is_leave and lower(btrim(coalesce(pr.division, ''))) = disc.div), 0) as div_hours,
      exists (select 1 from public.project_tasks t, disc
               where t.project_id = p.id and t.discipline = disc.k and t.archived_at is null
                 and (t.progress > 0 or coalesce(t.opening_hours, 0) > 0 or coalesce(t.budget_hours, 0) > 0)) as has_task_data,
      (p.parent_project_id is null and (
         exists (select 1 from public.ph_project_links l where l.project_id = p.id)
         or exists (select 1 from public.projects c join public.ph_project_links l on l.project_id = c.id where c.parent_project_id = p.id)
      )) as is_linked
    from public.projects p
    where p.is_active
      and p.project_code not ilike 'DEMO-%'
  ),
  candidates as (
    select r.*,
      -- Hide a parent container ONLY when at least one active skid child carries plan/hours/task data for THIS discipline
      -- (so e.g. Montreal 2260301 stays visible with its 18 Process tasks even though Automation split into #1 & #2!).
      exists (
        select 1 from raw c
        where c.parent_project_id = r.id
          and (c.has_plan or c.div_hours > 0 or c.has_task_data)
      ) as child_has_disc
    from raw r
  )
  select row_number() over (order by has_plan desc, has_task_data desc, div_hours desc, is_linked desc, project_code)::int as slot,
    id as project_id, project_code as code, name, company
  from candidates
  where not child_has_disc
    and (has_plan or div_hours > 0 or has_task_data or is_linked)
  order by 1
  limit 20;
$$;

create or replace function private.ph_build_native(p_discipline text, p_ref date, p_mode text) returns jsonb
language plpgsql stable set search_path = '' set jit = off as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_div text := private.ph_division_match(v_disc);
  v_tv boolean := p_mode = 'tv';
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_week date := p_ref - (extract(isodow from p_ref)::int - 1);
  v_month date := date_trunc('month', p_ref)::date;
  v_hpd numeric := coalesce((select s.hours_per_day from public.ph_settings s where s.upload_id = private.ph_current()), 8);
  v_warn numeric := coalesce((select s.warn_pct from public.ph_settings s where s.upload_id = private.ph_current()), 0.75);
  v_crit numeric := coalesce((select s.crit_pct from public.ph_settings s where s.upload_id = private.ph_current()), 0.90);
  v_wd numeric := coalesce((select s.workdays_per_week from public.ph_settings s where s.upload_id = private.ph_current()), 5);
  v_idx_ok numeric := coalesce((select s.index_ok from public.ph_settings s where s.upload_id = private.ph_current()), 0.90);
  v_idx_warn numeric := coalesce((select s.index_warn from public.ph_settings s where s.upload_id = private.ph_current()), 0.75);
  v_idx_min numeric := coalesce((select s.index_min_used from public.ph_settings s where s.upload_id = private.ph_current()), 0.10);
  v_overrun numeric := coalesce((select s.overrun_pct from public.ph_settings s where s.upload_id = private.ph_current()), 0.15);
  v_mpp_date date;
  v_out jsonb;
begin
  select max(s.status_date) into v_mpp_date from public.ph_mpp_status s where s.discipline = v_disc;

  with
  wt as materialized (
    select i::int as slot, x.name
    from public.ph_disciplines d
    cross join lateral unnest(d.task_names) with ordinality x(name, i)
    where d.key = v_disc
  ),
  projs as materialized (select * from private.ph_native_projects(v_disc)),
  people_raw as materialized (
    select pr.id, pr.full_name, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
    from public.profiles pr cross join lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
    where lower(btrim(coalesce(pr.division, ''))) = v_div and btrim(pr.full_name) <> ''
  ),
  people as materialized (
    select row_number() over (order by p.first, p.last)::int as slot, p.id, p.full_name,
      case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1
           then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
    from people_raw p
  ),
  -- Map every live task of this discipline (roots and sub-tasks up to 4 levels) to its top-level stage slot 1..8
  task_tree as materialized (
    select pr.slot as project_slot, pr.project_id, t.id as task_id, t.parent_id, t.name,
      coalesce(t.weight, 1) as weight, t.progress, coalesce(t.opening_hours, 0) as opening_hours,
      r.root_id,
      coalesce(pt.type_slot,
        (select w2.slot from wt w2 where private.ph_key(w2.name) = private.ph_key(r.root_name) limit 1),
        case when v_disc = 'process' and private.ph_key(r.root_name) in ('pid', 'p&id') then 1
             when v_disc = 'process' and private.ph_key(r.root_name) in ('pid approval', 'p&id approval') then 6
             when r.root_order between 1 and 8 then r.root_order end
      )::int as type_slot,
      not exists (select 1 from public.project_tasks c where c.parent_id = t.id and c.archived_at is null) as is_leaf
    from projs pr
    join public.project_tasks t on t.project_id = pr.project_id and t.discipline = v_disc and t.archived_at is null
    left join public.project_tasks p1 on p1.id = t.parent_id
    left join public.project_tasks p2 on p2.id = p1.parent_id
    left join public.project_tasks p3 on p3.id = p2.parent_id
    cross join lateral (
      select coalesce(p3.id, p2.id, p1.id, t.id) as root_id,
             coalesce(p3.name, p2.name, p1.name, t.name) as root_name,
             coalesce(p3.sort_order, p2.sort_order, p1.sort_order, t.sort_order) as root_order
    ) r
    left join public.ph_plan_tasks pt on pt.task_id = r.root_id and pt.discipline = v_disc
  ),
  -- Daily logs by people in this division on these projects, split per task via private.ph_task_hours
  raw_log as materialized (
    select row_number() over (order by h.log_date, pr.slot, tt.type_slot, pe.name)::int as row_no,
      h.log_date as work_date, pr.slot as project_slot, pr.name as project_name,
      tt.type_slot, w.name as type_name, pe.id as user_id, pe.name as pic_name,
      h.hours as hours_eff,
      (select u.to_progress from public.task_progress_updates u
        where u.task_id = h.task_id and u.user_id = h.user_id and u.log_date = h.log_date and u.status = 'approved'
        order by u.created_at desc limit 1) as progress
    from projs pr
    cross join lateral private.ph_task_hours(pr.project_id) h
    join people pe on pe.id = h.user_id
    join task_tree tt on tt.task_id = h.task_id and tt.type_slot is not null
    join wt w on w.slot = tt.type_slot
    where h.log_date <= p_ref and h.hours > 0
  ),
  day_tot as (
    select l.user_id, l.work_date, sum(l.hours_eff) as total_day, count(distinct (l.project_slot, l.type_slot)) as n_combo
    from raw_log l group by l.user_id, l.work_date
  ),
  lg as materialized (
    select l.*,
      (l.progress >= 1) as done,
      case when dt.total_day > v_hpd then 'BENTROK (overload)'
           when dt.n_combo > 1 then 'Multi-task'
           else 'OK' end as flag,
      row_number() over (partition by l.user_id, l.work_date order by l.row_no) = 1 as first_in_day,
      case when row_number() over (partition by l.user_id, l.work_date order by l.row_no) = 1 and dt.total_day > v_hpd then 1 else 0 end as bentrok_inc
    from raw_log l join day_tot dt on dt.user_id = l.user_id and dt.work_date = l.work_date
  ),
  -- Per (project_slot, type_slot) task rollup: weighted progress across leaves, opening hours, sub-task counts
  t_rollup as materialized (
    select tt.project_slot, tt.type_slot,
      sum(tt.opening_hours) as opening_hours,
      coalesce(sum(tt.progress * tt.weight) filter (where tt.is_leaf) / nullif(sum(tt.weight) filter (where tt.is_leaf), 0), 0) as task_progress,
      bool_or(tt.is_leaf and tt.progress > 0) as has_task_progress,
      count(*) filter (where tt.parent_id is not null and tt.is_leaf)::int as sub_total,
      count(*) filter (where tt.parent_id is not null and tt.is_leaf and tt.progress >= 1)::int as sub_done
    from task_tree tt
    where tt.type_slot is not null
    group by tt.project_slot, tt.type_slot
  ),
  -- Plan overlay per (project_slot, type_slot) from ph_plan_tasks (fallback to project_tasks.planned_*/budget_hours)
  plan_ov as materialized (
    select pr.slot as project_slot, w.slot as type_slot,
      coalesce(pt.allocated_hours, root_t.budget_hours, 0)::numeric as alloc,
      coalesce(pt.start_date, root_t.planned_start) as plan_start,
      coalesce(pt.finish_date, root_t.planned_end) as plan_finish,
      case when pt.task_id is not null then
             case when pt.start_date is null then 'Plan Weave tanpa tanggal' else 'Plan Weave' end
           when root_t.planned_start is not null then 'Plan Tugas'
           else 'Belum dijadwalkan' end as plan_status,
      coalesce(pt.duration_days,
        case when root_t.planned_start is not null and root_t.planned_end >= root_t.planned_start
             then greatest(1, private.ph_workdays(root_t.planned_start, root_t.planned_end, v_wd)) end) as plan_days
    from projs pr
    cross join wt w
    left join public.ph_plan_tasks pt on pt.project_id = pr.project_id and pt.discipline = v_disc and pt.type_slot = w.slot
    left join lateral (
      select t.planned_start, t.planned_end, t.budget_hours
      from public.project_tasks t
      where t.id = coalesce(pt.task_id, private.ph_type_task(pr.project_id, w.slot, w.name, v_disc))
      limit 1
    ) root_t on true
  ),
  log_agg as materialized (
    select l.project_slot, l.type_slot,
      sum(l.hours_eff) as actual,
      min(l.work_date) as first_log, max(l.work_date) as last_log,
      bool_or(l.done) as is_done,
      coalesce(max(l.progress), 0) as max_progress,
      bool_or(l.progress is not null) as entered,
      max(l.work_date) filter (where l.done) as d_done,
      (array_agg(l.pic_name order by l.row_no desc))[1] as pic_last,
      count(distinct l.user_id)::int as n_pics
    from lg l
    group by l.project_slot, l.type_slot
  ),
  g as (
    select pr.slot as ps, pr.name as pn, w.slot as ts, w.name as tn,
      ov.alloc,
      coalesce(la.actual, 0) + coalesce(tr.opening_hours, 0) as act,
      la.first_log, la.last_log,
      coalesce(la.is_done, false) or (coalesce(tr.has_task_progress, false) and tr.task_progress >= 1) as is_done,
      greatest(coalesce(la.max_progress, 0), case when coalesce(tr.has_task_progress, false) then tr.task_progress else 0 end) as maxp,
      coalesce(la.entered, false) or coalesce(tr.has_task_progress, false) as entered,
      la.d_done, la.pic_last, coalesce(la.n_pics, 0) as n_pics,
      ov.plan_start, ov.plan_finish, ov.plan_status, ov.plan_days,
      coalesce(tr.sub_total, 0) as sub_total, coalesce(tr.sub_done, 0) as sub_done
    from projs pr
    cross join wt w
    join plan_ov ov on ov.project_slot = pr.slot and ov.type_slot = w.slot
    left join log_agg la on la.project_slot = pr.slot and la.type_slot = w.slot
    left join t_rollup tr on tr.project_slot = pr.slot and tr.type_slot = w.slot
  ),
  c as (
    select g.*,
      case when g.alloc = 0 then 0 else g.act / g.alloc end as k_used,
      case when g.is_done then 1::numeric else g.maxp end as u_prog,
      case when g.is_done then g.d_done end as afin
    from g
  ),
  d as (
    select c.*, c.alloc * c.u_prog as earned_,
      case when c.act = 0 or not c.entered or c.alloc = 0 then null else (c.alloc * c.u_prog) / c.act end as idx_,
      case when c.u_prog = 0 or c.act = 0 then null else c.act / c.u_prog end as eac_
    from c
  ),
  tc as materialized (
    select d.ps as project_slot, d.ts as type_slot, d.pn as project, d.tn as work_type,
      d.alloc as allocated, d.pic_last, d.n_pics, d.first_log, d.last_log,
      case when v_hpd = 0 then 0 else d.act / v_hpd end as man_days,
      d.act as actual, d.alloc - d.act as remaining, d.k_used as pct_used,
      case when d.is_done then 'Selesai' when d.act = 0 and d.u_prog = 0 then 'Belum Mulai' else 'Berjalan' end as status,
      case when d.alloc = 0 then '-' when d.k_used > 1 then 'OVER QUOTA' when d.k_used >= v_crit then 'Kritis'
           when d.k_used >= v_warn then 'Waspada' else 'Aman' end as quota_alert,
      null::text as remark, d.plan_start, d.plan_finish, d.plan_status, d.plan_days,
      null::text as mpp_task, null::numeric as mpp_pct,
      d.first_log as actual_start, d.afin as actual_finish,
      case when d.plan_start is null then '-'
           when d.first_log is null then
             case when d.is_done or d.act > 0 or d.u_prog > 0 then 'Tepat waktu'
                  when p_ref > d.plan_start then 'Terlambat ' || (p_ref - d.plan_start) || ' hr (belum mulai)'
                  else 'Belum jatuh tempo' end
           when d.first_log > d.plan_start then 'Terlambat ' || (d.first_log - d.plan_start) || ' hr'
           else 'Tepat waktu' end as status_start,
      case when d.plan_finish is null then '-'
           when d.afin is not null then case when d.afin > d.plan_finish then 'Terlambat ' || (d.afin - d.plan_finish) || ' hr' else 'Tepat waktu' end
           when d.is_done then 'Tepat waktu'
           when p_ref > d.plan_finish then 'Terlambat ' || (p_ref - d.plan_finish) || ' hr (belum selesai)'
           else 'Belum jatuh tempo' end as status_finish,
      d.u_prog as progress, d.earned_ as earned, d.idx_ as idx, d.eac_ as eac,
      case when d.eac_ is null then null else d.eac_ - d.alloc end as projection,
      case when d.alloc = 0 and d.act = 0 and d.u_prog = 0 then '-'
           when d.act = 0 then case when d.u_prog > 0 then 'Progress tanpa jam (cek log)' else 'Belum mulai' end
           when d.alloc = 0 then 'Jam tanpa allocated'
           when not d.entered then 'Progress belum diisi'
           when d.k_used < v_idx_min then 'Belum dinilai (jam < ' || private.ph_xl_pct(v_idx_min) || ')'
           when d.idx_ >= v_idx_ok then 'Sebanding'
           when d.idx_ >= v_idx_warn then 'Waspada'
           else 'Tidak sebanding' end as prog_vs_hours,
      d.entered as progress_entered,
      d.sub_total, d.sub_done
    from d
  ),
  p_agg as (
    select tc.project_slot as ps,
      sum(tc.allocated) as alloc, sum(tc.actual) as act, sum(tc.earned) as earned,
      sum(tc.progress * tc.allocated) as pa,
      avg(tc.progress) filter (where tc.allocated > 0 or tc.actual > 0 or tc.progress > 0 or tc.sub_total > 0) as prog_unweighted,
      sum(case when tc.progress_entered then tc.earned else 0 end) as ab,
      sum(case when tc.progress_entered then tc.actual else 0 end) as ac,
      bool_or(tc.progress_entered) as any_entered,
      count(*) filter (where tc.eac is not null) as n_x,
      count(*) filter (where tc.actual > 0) as n_i,
      coalesce(sum(tc.eac), 0) as sum_x,
      sum(case when tc.actual = 0 then tc.allocated else 0 end) as alloc_no_hours,
      count(*) filter (where tc.status = 'Selesai') as n_done,
      count(*) filter (where tc.quota_alert = 'OVER QUOTA') as n_over,
      count(*) filter (where tc.quota_alert = 'Kritis') as n_kritis,
      count(*) filter (where tc.status_start like 'Terlambat%') + count(*) filter (where tc.status_finish like 'Terlambat%') as late,
      count(*) filter (where tc.prog_vs_hours = 'Tidak sebanding') as n_tidak,
      count(*) filter (where tc.prog_vs_hours = 'Progress belum diisi') as n_kosong,
      count(*) filter (where tc.prog_vs_hours = 'Jam tanpa allocated') as n_noalloc,
      min(tc.plan_start) as plan_start, max(tc.plan_finish) as plan_finish
    from tc group by tc.project_slot
  ),
  px as (
    select pr.slot, pr.project_id, pr.code, pr.name, pr.company, a.*,
      coalesce((select sum(l.bentrok_inc) from lg l where l.project_slot = pr.slot), 0)::int as bentrok,
      case when a.alloc > 0 then a.pa / a.alloc else coalesce(a.prog_unweighted, 0) end as prog,
      case when a.ac = 0 or a.alloc = 0 then null else a.ab / a.ac end as idx_,
      case when a.act = 0 or a.n_x < a.n_i or a.alloc = 0 then null else a.sum_x + a.alloc_no_hours end as eac_
    from projs pr join p_agg a on a.ps = pr.slot
  ),
  py as (
    select px.*,
      case when px.eac_ is null then null else px.eac_ - px.alloc end as proj,
      case when px.alloc = 0 then case when px.act > 0 then null else 0 end else px.act / px.alloc end as used,
      case when px.alloc = 0 and px.act = 0 and px.prog = 0 then '-'
           when px.act = 0 then case when px.prog > 0 then 'Progress tanpa jam (cek log)' else 'Belum mulai' end
           when px.alloc = 0 then 'Jam tanpa allocated'
           when not px.any_entered then 'Progress belum diisi'
           when px.act / px.alloc < v_idx_min then 'Belum dinilai (jam < ' || private.ph_xl_pct(v_idx_min) || ')'
           when px.idx_ is null then 'Sebanding'
           when px.idx_ >= v_idx_ok then 'Sebanding'
           when px.idx_ >= v_idx_warn then 'Waspada'
           else 'Tidak sebanding' end as pvh
    from px
  ),
  pz as (
    select py.*,
      (py.alloc > 0 and py.act > py.alloc) as a_w, py.n_over > 0 as a_x, py.pvh = 'Tidak sebanding' as a_z,
      (py.proj is not null and py.proj > py.alloc * v_overrun) as a_ac,
      py.n_kritis > 0 as a_y, py.pvh = 'Waspada' as a_aa, py.n_tidak > 0 as a_ab, py.late > 0 as a_ad, py.bentrok > 0 as a_ae,
      py.n_kosong > 0 as a_af, py.n_noalloc > 0 as a_ag
    from py
  ),
  pc as materialized (
    select pz.*,
      (pz.a_w::int + pz.a_x::int + pz.a_z::int + pz.a_ac::int) as n_kritis_alarms,
      (pz.a_y::int + pz.a_aa::int + pz.a_ab::int + pz.a_ad::int + pz.a_ae::int + pz.a_af::int + pz.a_ag::int) as n_waspada_alarms,
      case when (pz.a_w or pz.a_x or pz.a_z or pz.a_ac) then 'KRITIS'
           when (pz.a_y or pz.a_aa or pz.a_ab or pz.a_ad or pz.a_ae or pz.a_af or pz.a_ag) then 'WASPADA'
           when pz.act = 0 and pz.prog = 0 then 'Belum mulai'
           else 'ON TRACK' end as health,
      array_remove(array[
        case when pz.a_w then 'KRITIS — Over quota total (' || private.ph_xl_pct(pz.used) || ' dari allocated)' end,
        case when pz.a_x then 'KRITIS — ' || pz.n_over || ' tipe OVER QUOTA' end,
        case when pz.a_z then 'KRITIS — Progress tidak sebanding dengan jam (indeks ' || private.ph_xl_dec2(pz.idx_) || ')' end,
        case when pz.a_ac then 'KRITIS — Proyeksi overrun +' || private.ph_xl_int(pz.proj) || ' jam' end,
        case when pz.a_y then 'WASPADA — ' || pz.n_kritis || ' tipe di zona kritis' end,
        case when pz.a_aa then 'WASPADA — Indeks efisiensi waspada (' || private.ph_xl_dec2(pz.idx_) || ')' end,
        case when pz.a_ab then 'WASPADA — ' || pz.n_tidak || ' tipe progress tidak sebanding' end,
        case when pz.a_ad then 'WASPADA — ' || pz.late || ' jadwal terlambat vs plan' end,
        case when pz.a_ae then 'WASPADA — ' || pz.bentrok || ' hari bentrok (overload)' end,
        case when pz.a_af then 'WASPADA — ' || pz.n_kosong || ' tipe ada jam tapi progress belum diisi' end,
        case when pz.a_ag then 'WASPADA — ' || pz.n_noalloc || ' tipe ada jam tanpa alokasi' end
      ], null) as alarm_list
    from pz
  ),
  weeks as (select (v_week - 7 * g)::date as w from generate_series(7, 0, -1) g),
  pic_tot as (select coalesce(sum(hours_eff), 0) as total_all from lg),
  pic_stats as (
    select pe.slot, pe.id, pe.name,
      coalesce((select sum(l.hours_eff) from lg l where l.user_id = pe.id), 0) as total_hours,
      coalesce((select count(distinct l.work_date) from lg l where l.user_id = pe.id), 0)::int as work_days,
      coalesce((select sum(l.bentrok_inc) from lg l where l.user_id = pe.id), 0)::int as bentrok_days,
      coalesce((select count(distinct l.work_date) from lg l where l.user_id = pe.id and l.flag = 'Multi-task'), 0)::int as multi_days,
      coalesce((select count(distinct (l.project_slot, l.type_slot)) from lg l where l.user_id = pe.id), 0)::int as jobs,
      coalesce((select count(distinct pt.task_id) from public.ph_plan_people pp
                  join public.ph_plan_tasks pt on pt.task_id = pp.task_id
                  join projs pr on pr.project_id = pt.project_id
                 where pp.profile_id = pe.id and pt.discipline = v_disc), 0)::int as jobs_allocated,
      coalesce((select sum(l.hours_eff) from lg l where l.user_id = pe.id and l.work_date >= v_week and l.work_date <= p_ref), 0) as hours_week,
      coalesce((select sum(l.hours_eff) from lg l where l.user_id = pe.id and l.work_date >= v_month and l.work_date <= p_ref), 0) as hours_month,
      coalesce((select sum(l.bentrok_inc) from lg l where l.user_id = pe.id and l.work_date >= v_month and l.work_date <= p_ref), 0)::int as bentrok_days_month
    from people pe
  ),
  port as (
    select
      coalesce(sum(alloc), 0) as alloc,
      coalesce(sum(act), 0) as act,
      coalesce(sum(earned), 0) as earned,
      coalesce(sum(ab), 0) as ab,
      coalesce(sum(ac), 0) as ac,
      coalesce(sum(n_done), 0)::int as n_done,
      coalesce(sum(n_over + n_kritis), 0)::int as over_kritis,
      coalesce(sum(late), 0)::int as late,
      coalesce(sum(bentrok), 0)::int as bentrok,
      coalesce(sum(n_kritis_alarms + n_waspada_alarms), 0)::int as alarms,
      count(*)::int as active,
      count(*) filter (where health = 'KRITIS')::int as n_kritis,
      count(*) filter (where health = 'WASPADA')::int as n_waspada,
      count(*) filter (where health = 'ON TRACK')::int as n_on_track,
      count(*) filter (where health = 'Belum mulai')::int as n_not_started,
      case when coalesce(sum(alloc), 0) > 0 then sum(prog * alloc) / sum(alloc) else coalesce(avg(prog), 0) end as prog,
      case when coalesce(sum(ac), 0) = 0 or coalesce(sum(alloc), 0) = 0 then null else sum(ab) / sum(ac) end as idx_,
      case when coalesce(sum(act), 0) = 0 or count(*) filter (where eac_ is null and act > 0) > 0 or coalesce(sum(alloc), 0) = 0
           then null else coalesce(sum(coalesce(eac_, alloc)), 0) end as eac_,
      (select count(*)::int from tc where allocated > 0 or actual > 0 or progress > 0 or sub_total > 0) as n_types,
      coalesce((select name from pc order by
        case health when 'KRITIS' then 0 when 'WASPADA' then 1 when 'Belum mulai' then 2 else 3 end,
        (n_kritis_alarms + n_waspada_alarms) desc, late desc, act desc, slot limit 1), '-') as most_attention
    from pc
  )
  select jsonb_build_object(
    'discipline', private.ph_discipline_meta(v_disc),
    'generated_at', now(), 'timezone', 'Asia/Jakarta', 'today', v_today, 'ref_date', p_ref,
    'upload', jsonb_build_object('id', 0, 'uploaded_at', now(), 'mpp_export_date', v_mpp_date,
      'file_modified_at', null, 'native', true)
      || case when v_tv then '{}'::jsonb else jsonb_build_object('file_name', 'Weave Native (' || initcap(v_div) || ')', 'check_ok', true) end,
    'settings', jsonb_build_object('hours_per_day', v_hpd, 'warn_pct', v_warn, 'crit_pct', v_crit,
      'workdays_per_week', v_wd, 'index_ok', v_idx_ok, 'index_warn', v_idx_warn,
      'index_min_used', v_idx_min, 'overrun_pct', v_overrun, 'manual_ref_date', null),
    'portfolio', (select jsonb_build_object(
        'allocated', pt.alloc,
        'actual', pt.act,
        'pct_used', case when pt.alloc = 0 then 0 else pt.act / pt.alloc end,
        'progress', pt.prog,
        'earned', pt.earned,
        'idx', pt.idx_,
        'eac', pt.eac_,
        'projection', case when pt.eac_ is null then null else pt.eac_ - pt.alloc end,
        'n_done', pt.n_done,
        'n_types', pt.n_types,
        'over_kritis', pt.over_kritis,
        'late', pt.late,
        'bentrok', pt.bentrok,
        'alarms', pt.alarms,
        'active', pt.active,
        'n_kritis', pt.n_kritis,
        'n_waspada', pt.n_waspada,
        'n_on_track', pt.n_on_track,
        'n_not_started', pt.n_not_started,
        'most_attention', pt.most_attention
      ) from port pt),
    'work_types', (select coalesce(jsonb_agg(jsonb_build_object('slot', w.slot, 'name', w.name) order by w.slot), '[]'::jsonb) from wt w),
    'projects', (select coalesce(jsonb_agg(jsonb_build_object(
        'slot', p.slot, 'name', p.name, 'code', p.code, 'client', nullif(p.company, ''),
        'allocated', p.alloc, 'actual', p.act, 'pct_used', p.used, 'pct_used_na', (p.alloc = 0 and p.act > 0),
        'progress', p.prog, 'earned', p.earned, 'idx', p.idx_, 'eac', p.eac_, 'projection', p.proj,
        'n_done', p.n_done, 'n_over', p.n_over, 'n_kritis', p.n_kritis, 'over_kritis', p.n_over + p.n_kritis,
        'late', p.late, 'bentrok', p.bentrok, 'prog_vs_hours', p.pvh, 'health', p.health,
        'n_kritis_alarms', p.n_kritis_alarms, 'n_waspada_alarms', p.n_waspada_alarms,
        'alarms', p.n_kritis_alarms + p.n_waspada_alarms, 'alarm_list', to_jsonb(p.alarm_list),
        'plan_start', p.plan_start, 'plan_finish', p.plan_finish,
        'pics', (select coalesce(jsonb_agg(q.pic_name order by q.ord, q.pic_name), '[]'::jsonb) from (
                   select distinct on (x.pic_name) x.pic_name, x.ord from (
                     select l.pic_name, min(l.row_no) as ord from lg l where l.project_slot = p.slot group by l.pic_name
                     union all
                     select pe.name as pic_name, 1000000 + pe.slot as ord
                       from public.ph_plan_tasks pt
                       join public.ph_plan_people pp on pp.task_id = pt.task_id
                       join people pe on pe.id = pp.profile_id
                      where pt.project_id = p.project_id and pt.discipline = v_disc
                   ) x order by x.pic_name, x.ord
                 ) q),
        'types', (select coalesce(jsonb_agg(jsonb_build_object(
            'slot', t.type_slot, 'name', t.work_type, 'allocated', t.allocated, 'actual', t.actual, 'remaining', t.remaining,
            'pct_used', t.pct_used, 'man_days', t.man_days, 'pic_last', t.pic_last, 'n_pics', t.n_pics,
            'first_log', t.first_log, 'last_log', t.last_log, 'status', t.status, 'quota_alert', t.quota_alert,
            'plan_start', t.plan_start, 'plan_finish', t.plan_finish, 'plan_status', t.plan_status, 'plan_days', t.plan_days,
            'mpp_task', t.mpp_task, 'mpp_pct', t.mpp_pct, 'actual_start', t.actual_start, 'actual_finish', t.actual_finish,
            'status_start', t.status_start, 'status_finish', t.status_finish, 'progress', t.progress,
            'earned', t.earned, 'idx', t.idx, 'eac', t.eac, 'projection', t.projection, 'prog_vs_hours', t.prog_vs_hours,
            'sub_total', t.sub_total, 'sub_done', t.sub_done
          ) || case when v_tv then '{}'::jsonb else jsonb_build_object('remark', t.remark) end
          order by t.type_slot), '[]'::jsonb) from tc t where t.project_slot = p.slot)
      ) || case when v_tv then '{}'::jsonb else jsonb_build_object('project_id', p.project_id, 'project_name', p.name, 'remarks', null, 'mgmt_note', null, 'alarm_text', array_to_string(p.alarm_list, ' | ')) end
      order by p.slot), '[]'::jsonb) from pc p),
    'weeks', (select jsonb_agg(w order by w) from weeks),
    'pics', (select coalesce(jsonb_agg(jsonb_build_object(
        'slot', ps.slot, 'name', ps.name,
        'total_hours', ps.total_hours,
        'share', case when (select total_all from pic_tot) > 0 then ps.total_hours / (select total_all from pic_tot) else 0 end,
        'work_days', ps.work_days,
        'bentrok_days', ps.bentrok_days,
        'multi_days', ps.multi_days,
        'jobs', ps.jobs,
        'jobs_allocated', ps.jobs_allocated,
        'alert', case when ps.total_hours = 0 then '-'
                      when ps.bentrok_days > 0 then 'BENTROK'
                      when ps.hours_week > v_hpd * v_wd then 'Beban tinggi'
                      else 'Normal' end,
        'hours_week', ps.hours_week,
        'hours_month', ps.hours_month,
        'bentrok_days_month', ps.bentrok_days_month,
        'weeks', (select jsonb_agg(jsonb_build_object('start', w.w,
            'hours', coalesce((select sum(l.hours_eff) from lg l where l.user_id = ps.id and l.work_date >= w.w and l.work_date < w.w + 7), 0),
            'bentrok_days', coalesce((select sum(l.bentrok_inc) from lg l where l.user_id = ps.id and l.work_date >= w.w and l.work_date < w.w + 7), 0))
          order by w.w) from weeks w)
      ) order by ps.slot), '[]'::jsonb) from pic_stats ps),
    'log', case when v_tv then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object('row_no', l.row_no, 'date', l.work_date, 'project_slot', l.project_slot,
        'project', l.project_name, 'type_slot', l.type_slot, 'work_type', l.type_name, 'pic', l.pic_name,
        'hours', l.hours_eff, 'hours_entered', l.hours_eff, 'progress', l.progress, 'done', l.done, 'flag', l.flag, 'note', null) order by l.work_date desc, l.row_no desc)
      from lg l), '[]'::jsonb) end
  ) into v_out;

  return case when v_tv then v_out - 'log' else v_out end;
end $$;

-- Native TV updates, team, and workload for any non-workbook discipline (e.g. 'process').
create or replace function private.ph_tv_native_updates(p_discipline text) returns jsonb
language plpgsql stable set search_path = '' set jit = off as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_div text := private.ph_division_match(v_disc);
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_weave jsonb;
  v_plan jsonb;
begin
  with
  projs as materialized (select * from private.ph_native_projects(v_disc)),
  wt as materialized (
    select i::int as slot, x.name from public.ph_disciplines d
    cross join lateral unnest(d.task_names) with ordinality x(name, i) where d.key = v_disc
  ),
  people_raw as (
    select pr.id, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
    from public.profiles pr cross join lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
    where lower(btrim(coalesce(pr.division, ''))) = v_div and btrim(pr.full_name) <> ''
  ),
  people as materialized (
    select p.id, case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1
                      then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
    from people_raw p
  ),
  lg as materialized (
    select row_number() over (order by h.log_date, pr.slot, pe.name)::int as row_no,
      h.log_date as work_date, pr.slot as project_slot, pr.name as project_name,
      coalesce(pt.type_slot, w2.slot, case when t.sort_order between 1 and 8 then t.sort_order end) as type_slot,
      coalesce(w3.name, t.name) as type_name,
      pe.name as pic_name, h.hours as hours_eff
    from projs pr
    cross join lateral private.ph_task_hours(pr.project_id) h
    join people pe on pe.id = h.user_id
    join public.project_tasks t on t.id = h.task_id and t.discipline = v_disc
    left join public.project_tasks p1 on p1.id = t.parent_id
    left join public.project_tasks p2 on p2.id = p1.parent_id
    left join public.project_tasks p3 on p3.id = p2.parent_id
    left join public.ph_plan_tasks pt on pt.task_id = coalesce(p3.id, p2.id, p1.id, t.id) and pt.discipline = v_disc
    left join wt w2 on private.ph_key(w2.name) = private.ph_key(coalesce(p3.name, p2.name, p1.name, t.name))
    left join wt w3 on w3.slot = coalesce(pt.type_slot, w2.slot)
    where h.log_date between v_today - 6 and v_today and h.hours > 0
  )
  select jsonb_build_object(
    'last_entry_at', (select max(w.updated_at) from public.work_logs w
                      join public.profiles pr on pr.id = w.user_id and lower(btrim(coalesce(pr.division, ''))) = v_div
                      where w.project_id in (select project_id from projs) and not w.is_leave),
    'hours_today', coalesce((select sum(hours_eff) from lg where work_date = v_today), 0),
    'hours_7d', coalesce((select sum(hours_eff) from lg), 0),
    'projects', coalesce((select jsonb_agg(x order by (x ->> 'today')::numeric desc, (x ->> 'week')::numeric desc) from (
        select jsonb_build_object('slot', pr.slot, 'name', pr.name,
          'today', coalesce(sum(lg.hours_eff) filter (where lg.work_date = v_today), 0),
          'week', coalesce(sum(lg.hours_eff), 0),
          'days', (select jsonb_agg(coalesce((select sum(l2.hours_eff) from lg l2 where l2.project_slot = pr.slot and l2.work_date = v_today - g), 0) order by g desc)
                   from generate_series(0, 6) g),
          'pics_today', coalesce(jsonb_agg(distinct lg.pic_name) filter (where lg.work_date = v_today), '[]'::jsonb)) as x
        from projs pr join lg on lg.project_slot = pr.slot
        group by pr.slot, pr.name
        having sum(lg.hours_eff) > 0) y), '[]'::jsonb),
    'latest', coalesce((select jsonb_agg(jsonb_build_object('date', z.work_date, 'project', z.project_name,
                 'work_type', z.type_name, 'pic', z.pic_name, 'hours', z.hours_eff, 'progress', null, 'done', false)
                 order by z.work_date desc, z.row_no desc)
               from (select * from lg order by work_date desc, row_no desc limit 8) z), '[]'::jsonb)
  ) into v_weave;

  with
  projs as (select * from private.ph_native_projects(v_disc)),
  wt as (
    select i::int as slot, x.name from public.ph_disciplines d
    cross join lateral unnest(d.task_names) with ordinality x(name, i) where d.key = v_disc
  ),
  batches as (
    select c.batch_id, c.project_id, min(c.at) as at, (array_agg(c.by order by c.id))[1] as by_id,
      case when bool_or(c.reason = 'undo') then 'undo' else 'edit' end as kind,
      coalesce(jsonb_agg(distinct c.field) filter (where c.field <> 'noop'), '[]'::jsonb) as fields
    from public.ph_plan_changes c
    where c.discipline = v_disc and c.reason in ('edit', 'undo') and c.at >= now() - interval '14 days'
      and c.project_id in (select project_id from projs)
    group by c.batch_id, c.project_id
  ),
  events as (
    select b.at, b.by_id, b.project_id, b.kind, b.fields,
      (select coalesce(jsonb_agg(jsonb_build_object('slot', pt.type_slot, 'name', w.name,
          'old_start', c.old ->> 'start', 'old_finish', c.old ->> 'finish', 'new_start', c.new ->> 'start', 'new_finish', c.new ->> 'finish')
          order by pt.type_slot), '[]'::jsonb)
       from public.ph_plan_changes c join public.ph_plan_tasks pt on pt.task_id = c.task_id
       left join wt w on w.slot = pt.type_slot
       where c.batch_id = b.batch_id and c.field = 'dates') as types,
      (select count(distinct c.task_id) from public.ph_plan_changes c where c.batch_id = b.batch_id and c.task_id is not null) as n_types
    from batches b
    union all
    select bl.taken_at, bl.taken_by, bl.project_id, 'baseline', '[]'::jsonb, '[]'::jsonb, jsonb_array_length(bl.tasks)
    from public.ph_plan_baselines bl
    where bl.discipline = v_disc and bl.upload_id is null and bl.taken_at >= now() - interval '14 days'
      and bl.project_id in (select project_id from projs)
  )
  select coalesce(jsonb_agg(jsonb_build_object('at', e.at, 'kind', e.kind, 'project_slot', s.slot, 'project', s.name,
      'by', (select split_part(btrim(pr.full_name), ' ', 1) from public.profiles pr where pr.id = e.by_id),
      'fields', e.fields, 'n_types', e.n_types, 'types', e.types) order by e.at desc), '[]'::jsonb)
  into v_plan
  from (select * from events order by at desc limit 12) e join projs s on s.project_id = e.project_id;

  return jsonb_build_object('source', 'weave', 'weave', v_weave, 'plan_changes', v_plan);
end $$;

create or replace function private.ph_tv_native_team(p_discipline text) returns jsonb
language sql stable set search_path = '' as $$
  with disc as (select private.ph_norm_discipline(p_discipline) as k, private.ph_division_match(p_discipline) as div),
  people as (
    select pr.id, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
    from public.profiles pr, disc, lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
    where lower(btrim(coalesce(pr.division, ''))) = disc.div and btrim(pr.full_name) <> ''
  ),
  named as (
    select p.id, case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1
                      then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
    from people p
  ),
  sheet as (select project_id, slot from private.ph_native_projects(p_discipline))
  select coalesce(jsonb_agg(jsonb_build_object('name', n.name,
      'assigned', (select coalesce(jsonb_agg(jsonb_build_object('project_slot', s.slot, 'type_slot', t.type_slot,
                     'shared', (select count(*) from public.ph_plan_people x where x.task_id = t.task_id))
                   order by s.slot, t.type_slot), '[]'::jsonb)
                   from public.ph_plan_people pe
                   join public.ph_plan_tasks t on t.task_id = pe.task_id
                   join sheet s on s.project_id = t.project_id, disc
                   where pe.profile_id = n.id and t.discipline = disc.k)) order by n.name), '[]'::jsonb)
  from named n;
$$;

create or replace function private.ph_tv_native_load(p_discipline text, p_ref date) returns jsonb
language sql stable set search_path = '' set jit = off as $$
  with s as (select coalesce((select hours_per_day from public.ph_settings where upload_id = private.ph_current()), 8) as hpd),
  disc as (select private.ph_division_match(p_discipline) as div),
  people as (
    select pr.id, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
    from public.profiles pr, disc, lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
    where lower(btrim(coalesce(pr.division, ''))) = disc.div and btrim(pr.full_name) <> ''
  ),
  named as (
    select p.id, case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1
                      then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
    from people p
  ),
  wk as (select (p_ref - (extract(isodow from p_ref)::int - 1) - 7 * g)::date as w from generate_series(7, 0, -1) g),
  days as (
    select w.user_id, w.log_date,
      sum(coalesce(w.hours, 0)) filter (where not w.is_leave) as h,
      bool_or(w.is_leave) as leave
    from public.work_logs w
    where w.user_id in (select id from named)
      and w.log_date >= (select min(wk.w) from wk) and w.log_date <= p_ref + 40
    group by w.user_id, w.log_date
  )
  select coalesce(jsonb_agg(jsonb_build_object('name', n.name,
      'weeks', (select jsonb_agg(jsonb_build_object('start', wk.w,
                  'hours', coalesce((select sum(d.h) from days d where d.user_id = n.id and d.log_date >= wk.w and d.log_date < wk.w + 7), 0),
                  'bentrok_days', (select count(*) from days d, s where d.user_id = n.id and d.log_date >= wk.w and d.log_date < wk.w + 7 and d.h > s.hpd),
                  'leave_days', (select count(*) from days d where d.user_id = n.id and d.log_date >= wk.w and d.log_date < wk.w + 7 and d.leave))
                order by wk.w) from wk),
      'hours_month', coalesce((select sum(d.h) from days d where d.user_id = n.id and date_trunc('month', d.log_date) = date_trunc('month', p_ref)), 0),
      'bentrok_days_month', (select count(*) from days d, s where d.user_id = n.id and date_trunc('month', d.log_date) = date_trunc('month', p_ref) and d.h > s.hpd))
    order by n.name), '[]'::jsonb)
  from named n;
$$;

-- ─── 10. Unified Explorer & TV Entrypoints ──────────────────────────────────────
create or replace function public.ph_explorer(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_disc text := private.ph_norm_discipline(p ->> 'discipline');
  v_upload bigint := private.ph_current();
  v_ref date;
begin
  if not (private.ph_can_disc('view', v_disc) or public.is_admin()) then
    raise exception 'Project Hours divisi % belum dibuka untuk badge Anda.', v_disc using errcode = '42501';
  end if;
  v_ref := coalesce(nullif(p ->> 'as_of', '')::date,
    case when v_disc = 'electrical_automation' then private.ph_ref_date(v_upload)
         else (now() at time zone 'Asia/Jakarta')::date end);
  if v_ref < date '2020-01-01' or v_ref > date '2100-01-01' then
    raise exception 'Tanggal acuan tidak masuk akal.' using errcode = '22023';
  end if;
  if v_disc = 'electrical_automation' then
    return private.ph_with_demos(private.ph_with_mpp_status(private.ph_build(v_upload, v_ref, 'explorer'), v_disc))
      || jsonb_build_object('discipline', private.ph_discipline_meta(v_disc));
  end if;
  return private.ph_with_mpp_status(private.ph_build_native(v_disc, v_ref, 'explorer'), v_disc);
end $$;

drop function if exists public.ph_dashboard_tv();
create or replace function public.ph_dashboard_tv(p_discipline text default 'electrical_automation') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_disc text := private.ph_norm_discipline(p_discipline);
  v_upload bigint := private.ph_current();
  v_ref date := (now() at time zone 'Asia/Jakarta')::date;
begin
  if v_disc = 'electrical_automation' then
    return private.ph_with_mpp_status(private.ph_build(v_upload, private.ph_ref_date(v_upload), 'tv'), v_disc)
      || jsonb_build_object(
        'discipline', private.ph_discipline_meta(v_disc),
        'updates', private.ph_tv_updates(v_upload),
        'team', coalesce(private.ph_tv_team(v_upload), '[]'::jsonb),
        'load', coalesce(private.ph_tv_load(v_upload, private.ph_ref_date(v_upload)), '[]'::jsonb)
      );
  end if;
  return private.ph_with_mpp_status(private.ph_build_native(v_disc, v_ref, 'tv'), v_disc)
    || jsonb_build_object(
      'updates', private.ph_tv_native_updates(v_disc),
      'team', coalesce(private.ph_tv_native_team(v_disc), '[]'::jsonb),
      'load', coalesce(private.ph_tv_native_load(v_disc, v_ref), '[]'::jsonb)
    );
end $$;

-- ─── 11. Keep v32 skid sync Process-aware too ───────────────────────────────────
create or replace function private.ph_sync_skid_from_parent(p_parent uuid, p_child uuid, p_copy_progress boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.seed_automation_tasks(p_child);
  perform public.seed_process_tasks(p_child);

  if p_copy_progress then
    update public.project_tasks c
       set progress = p.progress, updated_at = now()
      from public.project_tasks p
     where p.project_id = p_parent
       and p.discipline in ('electrical_automation', 'process')
       and p.parent_id is null
       and p.archived_at is null
       and p.progress > 0
       and c.project_id = p_child
       and c.discipline = p.discipline
       and c.parent_id is null
       and c.archived_at is null
       and c.progress = 0
       and private.ph_key(c.name) = private.ph_key(p.name);
  end if;

  if exists (select 1 from public.ph_plan_projects pp where pp.project_id = p_child and pp.discipline = 'electrical_automation')
     and not exists (
       select 1 from public.ph_plan_people pe join public.ph_plan_tasks ct on ct.task_id = pe.task_id
        where ct.project_id = p_child and ct.discipline = 'electrical_automation'
     ) then
    insert into public.ph_plan_people (task_id, profile_id, share)
    select ct.task_id, pp.profile_id, pp.share
      from public.ph_plan_tasks pt
      join public.ph_plan_people pp on pp.task_id = pt.task_id
      join public.ph_plan_tasks ct on ct.project_id = p_child and ct.discipline = pt.discipline and ct.type_slot = pt.type_slot
     where pt.project_id = p_parent and pt.discipline = 'electrical_automation'
    on conflict (task_id, profile_id) do nothing;
  end if;
end $$;

-- ─── 11b. Scope Automation's workbook overlay/seeder/TV helpers to 'electrical_automation' ──
-- Prevents Process plans on the same project from colliding with Automation's workbook overlay.
create or replace function private.ph_plan_overlay(p_upload bigint)
returns table (project_slot int, type_slot int, start_date date, finish_date date, duration_days int, allocated_hours numeric)
language sql stable rows 160 set search_path = '' as $$
  select p.slot::int, pt.type_slot::int, pt.start_date, pt.finish_date, pt.duration_days, pt.allocated_hours
  from public.ph_projects p cross join lateral private.ph_link(p.name) lk
  join public.ph_plan_tasks pt on pt.project_id = lk.project_id and pt.discipline = 'electrical_automation'
  where p.upload_id = p_upload and not private.ph_workbook_only();
$$;

create or replace function private.ph_seed_plans(p_upload bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare
  r record;
  v_batch bigint;
  v_wd numeric;
  v_links jsonb;
  v_loop boolean;
  v_seeded jsonb := '[]'::jsonb;
  v_proposed jsonb := '[]'::jsonb;
  v_missing jsonb := '[]'::jsonb;
  v_n_tasks int;
  v_n_links int;
begin
  if p_upload is null then
    return jsonb_build_object('seeded', v_seeded, 'proposed', v_proposed, 'missing_tasks', v_missing);
  end if;
  select s.workdays_per_week into v_wd from public.ph_settings s where s.upload_id = p_upload;
  perform set_config('ph.plan_write', 'on', true);

  for r in
    select pc.slot, pc.name, lk.project_id, lk.project_code
    from private.ph_calc_projects(p_upload, private.ph_ref_date(p_upload)) pc
    cross join lateral private.ph_link(pc.name) lk
    where pc.active
    order by pc.slot
  loop
    if exists (select 1 from public.ph_plan_projects pp where pp.project_id = r.project_id and pp.discipline = 'electrical_automation') then
      update public.ph_plan_projects set proposal_upload = p_upload
       where project_id = r.project_id and discipline = 'electrical_automation';
      v_proposed := v_proposed || jsonb_build_object('slot', r.slot, 'name', r.name, 'project_id', r.project_id, 'code', r.project_code);
      continue;
    end if;

    perform public.seed_automation_tasks(r.project_id);
    if (select count(distinct private.ph_type_task(r.project_id, wt.slot, wt.name, 'electrical_automation')) from public.ph_work_types wt
        where wt.upload_id = p_upload) <> 8 then
      v_missing := v_missing || jsonb_build_object('slot', r.slot, 'name', r.name, 'code', r.project_code);
      continue;
    end if;

    v_batch := nextval('public.ph_plan_batch_seq');
    insert into public.ph_plan_projects (project_id, discipline, seeded_upload, proposal_upload, updated_by)
    values (r.project_id, 'electrical_automation', p_upload, p_upload, auth.uid());

    insert into public.ph_plan_tasks (task_id, project_id, discipline, type_slot, start_date, finish_date, duration_days, allocated_hours, updated_by)
    select private.ph_type_task(r.project_id, wt.slot, wt.name, 'electrical_automation'), r.project_id, 'electrical_automation', wt.slot,
      case when pl.plan_finish >= pl.plan_start then pl.plan_start end,
      case when pl.plan_finish >= pl.plan_start then pl.plan_finish end,
      case when pl.plan_finish >= pl.plan_start then greatest(1, private.ph_workdays(pl.plan_start, pl.plan_finish, v_wd)) end,
      coalesce(a.hours, 0), auth.uid()
    from public.ph_work_types wt
    left join private.ph_plan(p_upload) pl on pl.project_slot = r.slot and pl.type_slot = wt.slot
    left join public.ph_allocations a on a.upload_id = p_upload and a.project_slot = r.slot and a.type_slot = wt.slot
    where wt.upload_id = p_upload;
    get diagnostics v_n_tasks = row_count;

    select coalesce(jsonb_agg(jsonb_build_object('from', l.from_slot, 'to', l.type_slot)), '[]'::jsonb) into v_links
    from public.ph_mpp_links l where l.upload_id = p_upload and l.project_slot = r.slot;
    v_loop := private.ph_links_loop(v_links);
    v_n_links := 0;
    if not v_loop then
      insert into public.ph_plan_links (project_id, discipline, from_task, to_task, link_type, lag_days)
      select r.project_id, 'electrical_automation', f.task_id, t.task_id, l.link_type, l.lag_days
      from public.ph_mpp_links l
      join public.ph_plan_tasks f on f.project_id = r.project_id and f.discipline = 'electrical_automation' and f.type_slot = l.from_slot
      join public.ph_plan_tasks t on t.project_id = r.project_id and t.discipline = 'electrical_automation' and t.type_slot = l.type_slot
      where l.upload_id = p_upload and l.project_slot = r.slot;
      get diagnostics v_n_links = row_count;
    end if;

    update public.project_tasks pt set planned_start = p.start_date, planned_end = p.finish_date, budget_hours = p.allocated_hours
    from public.ph_plan_tasks p where p.project_id = r.project_id and p.discipline = 'electrical_automation' and pt.id = p.task_id;

    insert into public.ph_plan_baselines (project_id, discipline, taken_by, upload_id, tasks)
    select r.project_id, 'electrical_automation', auth.uid(), p_upload, jsonb_agg(jsonb_build_object('task_id', p.task_id, 'type_slot', p.type_slot,
      'start', p.start_date, 'finish', p.finish_date, 'hours', p.allocated_hours) order by p.type_slot)
    from public.ph_plan_tasks p where p.project_id = r.project_id and p.discipline = 'electrical_automation';

    insert into public.ph_plan_changes (batch_id, by, project_id, discipline, task_id, field, old, new, reason)
    select v_batch, auth.uid(), r.project_id, 'electrical_automation', p.task_id, 'seed', null,
      jsonb_build_object('start', p.start_date, 'finish', p.finish_date, 'duration_days', p.duration_days, 'hours', p.allocated_hours,
        'links', (select coalesce(jsonb_agg(jsonb_build_object('from', f.type_slot, 'type', l.link_type, 'lag_days', l.lag_days)
                    order by f.type_slot), '[]'::jsonb)
                  from public.ph_plan_links l join public.ph_plan_tasks f on f.task_id = l.from_task where l.to_task = p.task_id)),
      'seed'
    from public.ph_plan_tasks p where p.project_id = r.project_id and p.discipline = 'electrical_automation';

    v_seeded := v_seeded || jsonb_build_object('slot', r.slot, 'name', r.name, 'project_id', r.project_id, 'code', r.project_code,
      'tasks', v_n_tasks, 'links', v_n_links, 'links_loop', v_loop,
      'dated', (select count(*) from public.ph_plan_tasks p where p.project_id = r.project_id and p.discipline = 'electrical_automation' and p.start_date is not null));
  end loop;
  return jsonb_build_object('seeded', v_seeded, 'proposed', v_proposed, 'missing_tasks', v_missing);
end $$;

create or replace function private.ph_tv_team(p_upload bigint) returns jsonb
language sql stable set search_path = '' as $$
  with people as (
    select pr.id, x.w[1] as first, x.w[cardinality(x.w)] as last, cardinality(x.w) as n
    from public.profiles pr cross join lateral (select regexp_split_to_array(btrim(pr.full_name), '\s+') as w) x
    where lower(btrim(coalesce(pr.division, ''))) = 'automation' and btrim(pr.full_name) <> ''
  ),
  named as (
    select p.id, case when count(*) over (partition by lower(p.first)) > 1 and p.n > 1
                      then p.first || ' ' || upper(left(p.last, 1)) || '.' else p.first end as name
    from people p
  ),
  sheet as (
    select distinct on (lk.project_id) lk.project_id, p.slot
    from public.ph_projects p cross join lateral private.ph_link(p.name) lk
    where p.upload_id = p_upload and private.ph_key(p.name) is not null and lk.project_id is not null
    order by lk.project_id, p.slot
  )
  select coalesce(jsonb_agg(jsonb_build_object('name', n.name,
      'assigned', (select coalesce(jsonb_agg(jsonb_build_object('project_slot', s.slot, 'type_slot', t.type_slot,
                     'shared', (select count(*) from public.ph_plan_people x where x.task_id = t.task_id))
                   order by s.slot, t.type_slot), '[]'::jsonb)
                   from public.ph_plan_people pe
                   join public.ph_plan_tasks t on t.task_id = pe.task_id and t.discipline = 'electrical_automation'
                   join sheet s on s.project_id = t.project_id
                   where pe.profile_id = n.id)) order by n.name), '[]'::jsonb)
  from named n
  where p_upload is not null;
$$;

create or replace function private.ph_tv_updates(p_upload bigint) returns jsonb
language plpgsql stable set search_path = '' set jit = off as $$
declare
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_source text := private.ph_log_source();
  v_weave jsonb;
  v_plan jsonb;
begin
  if p_upload is null then
    return jsonb_build_object('source', v_source, 'weave', null, 'plan_changes', '[]'::jsonb);
  end if;

  if v_source = 'weave' then
    with lg as materialized (select * from private.ph_calc_log(p_upload)),
    sheet as (select p.slot, p.name, private.ph_key(p.name) as k from public.ph_projects p
              where p.upload_id = p_upload and private.ph_key(p.name) is not null),
    linked as (select distinct lk.project_id from sheet s cross join lateral private.ph_link(s.name) lk where lk.project_id is not null)
    select jsonb_build_object(
      'last_entry_at', (select max(w.updated_at) from public.work_logs w
                        join public.profiles pr on pr.id = w.user_id and lower(btrim(coalesce(pr.division, ''))) = 'automation'
                        where w.project_id in (select project_id from linked) and not w.is_leave),
      'hours_today', (select coalesce(sum(lg.hours_eff), 0) from lg where lg.work_date = v_today),
      'hours_7d', (select coalesce(sum(lg.hours_eff), 0) from lg where lg.work_date between v_today - 6 and v_today),
      'projects', (select coalesce(jsonb_agg(x order by (x ->> 'today')::numeric desc, (x ->> 'week')::numeric desc), '[]'::jsonb) from (
          select jsonb_build_object('slot', s.slot, 'name', s.name,
            'today', coalesce(sum(lg.hours_eff) filter (where lg.work_date = v_today), 0),
            'week', coalesce(sum(lg.hours_eff), 0),
            'days', (select jsonb_agg(coalesce((select sum(l2.hours_eff) from lg l2 where l2.project_key = s.k and l2.work_date = v_today - g), 0) order by g desc)
                     from generate_series(0, 6) g),
            'pics_today', coalesce(jsonb_agg(distinct lg.pic_name) filter (where lg.work_date = v_today and lg.pic_name is not null), '[]'::jsonb)) as x
          from sheet s join lg on lg.project_key = s.k and lg.work_date between v_today - 6 and v_today
          group by s.slot, s.name, s.k
          having sum(lg.hours_eff) > 0 or bool_or(lg.progress is not null)) y),
      'latest', (select coalesce(jsonb_agg(jsonb_build_object('date', z.work_date, 'project', z.project_name, 'work_type', z.type_name,
                   'pic', z.pic_name, 'hours', z.hours_eff, 'progress', z.progress, 'done', z.done) order by z.work_date desc, z.row_no desc), '[]'::jsonb)
                 from (select * from lg where lg.work_date <= v_today and lg.project_name is not null
                       order by lg.work_date desc, lg.row_no desc limit 8) z)
    ) into v_weave;
  end if;

  with sheet as (
    select distinct on (lk.project_id) lk.project_id, p.slot, p.name
    from public.ph_projects p cross join lateral private.ph_link(p.name) lk
    where p.upload_id = p_upload and private.ph_key(p.name) is not null and lk.project_id is not null
    order by lk.project_id, p.slot
  ),
  batches as (
    select c.batch_id, c.project_id, min(c.at) as at, (array_agg(c.by order by c.id))[1] as by_id,
      case when bool_or(c.reason = 'undo') then 'undo' else 'edit' end as kind,
      coalesce(jsonb_agg(distinct c.field) filter (where c.field <> 'noop'), '[]'::jsonb) as fields
    from public.ph_plan_changes c
    where c.discipline = 'electrical_automation' and c.reason in ('edit', 'undo')
      and c.at >= now() - interval '14 days' and c.project_id in (select project_id from sheet)
    group by c.batch_id, c.project_id
  ),
  events as (
    select b.at, b.by_id, b.project_id, b.kind, b.fields,
      (select coalesce(jsonb_agg(jsonb_build_object('slot', pt.type_slot, 'name', wt.name,
          'old_start', c.old ->> 'start', 'old_finish', c.old ->> 'finish', 'new_start', c.new ->> 'start', 'new_finish', c.new ->> 'finish')
          order by pt.type_slot), '[]'::jsonb)
       from public.ph_plan_changes c join public.ph_plan_tasks pt on pt.task_id = c.task_id
       left join public.ph_work_types wt on wt.upload_id = p_upload and wt.slot = pt.type_slot
       where c.batch_id = b.batch_id and c.field = 'dates') as types,
      (select count(distinct c.task_id) from public.ph_plan_changes c where c.batch_id = b.batch_id and c.task_id is not null) as n_types
    from batches b
    union all
    select bl.taken_at, bl.taken_by, bl.project_id, 'baseline', '[]'::jsonb, '[]'::jsonb, jsonb_array_length(bl.tasks)
    from public.ph_plan_baselines bl
    where bl.discipline = 'electrical_automation' and bl.upload_id is null
      and bl.taken_at >= now() - interval '14 days' and bl.project_id in (select project_id from sheet)
  )
  select coalesce(jsonb_agg(jsonb_build_object('at', e.at, 'kind', e.kind, 'project_slot', s.slot, 'project', s.name,
      'by', (select split_part(btrim(pr.full_name), ' ', 1) from public.profiles pr where pr.id = e.by_id),
      'fields', e.fields, 'n_types', e.n_types, 'types', e.types) order by e.at desc), '[]'::jsonb)
  into v_plan
  from (select * from events order by at desc limit 12) e join sheet s on s.project_id = e.project_id;

  return jsonb_build_object('source', v_source, 'weave', v_weave, 'plan_changes', v_plan);
end $$;

-- ─── 11b. Sub-task proportional opening_hours (v31) & Skid sync discipline guard (v32) ─
-- Makes "Isi jam alokasi sesuai progres saat diubah" & "Sesuaikan jam dari progres" in Admin Task Modal
-- work seamlessly on Process sub-tasks (e.g. Montreal 1.1..1.5 under 1 P&ID) by distributing the root stage's
-- allocated hours proportionally across its active leaves by weight when a sub-task has no budget_hours of its own.
create or replace function private.ph_task_allocated(p_task uuid) returns numeric
language sql stable set search_path = '' as $$
  with t as (
    select t.id, t.project_id, t.parent_id, t.discipline, t.name, t.sort_order, t.budget_hours,
           coalesce(t.weight, 1)::numeric as weight,
           pt.allocated_hours as plan_hours, pt.type_slot,
           coalesce(p3.id, p2.id, p1.id, t.id) as root_id,
           coalesce(p3.name, p2.name, p1.name, t.name) as root_name,
           coalesce(p3.sort_order, p2.sort_order, p1.sort_order, t.sort_order) as root_order,
           coalesce(p3.budget_hours, p2.budget_hours, p1.budget_hours, t.budget_hours) as root_budget
    from public.project_tasks t
    left join public.project_tasks p1 on p1.id = t.parent_id
    left join public.project_tasks p2 on p2.id = p1.parent_id
    left join public.project_tasks p3 on p3.id = p2.parent_id
    left join public.ph_plan_tasks pt on pt.task_id = t.id
    where t.id = p_task
  ),
  root_pt as (
    select pt.allocated_hours, pt.type_slot
    from t join public.ph_plan_tasks pt on pt.task_id = t.root_id
    limit 1
  ),
  up as (select private.ph_current() as id),
  wb as (
    select a.hours
    from t
    join up on up.id is not null
    join public.ph_projects p on p.upload_id = up.id and private.ph_key(p.name) is not null
    cross join lateral private.ph_link(p.name) lk
    join public.ph_work_types wt on wt.upload_id = up.id and wt.slot = coalesce(
      (select r.type_slot from root_pt r),
      (select w2.slot from public.ph_work_types w2
       where w2.upload_id = up.id and private.ph_key(w2.name) = private.ph_key(t.root_name)
       order by w2.slot limit 1),
      case when t.root_order between 1 and 8 then t.root_order end
    )
    join public.ph_allocations a on a.upload_id = up.id and a.project_slot = p.slot and a.type_slot = wt.slot
    where t.discipline = 'electrical_automation' and lk.project_id = t.project_id
    order by p.slot
    limit 1
  ),
  root_alloc as (
    select coalesce((select allocated_hours from root_pt), (select root_budget from t), (select hours from wb), 0)::numeric as hrs
  ),
  sibling_w as (
    select coalesce(sum(coalesce(l.weight, 1)), 0)::numeric as total_w
    from t
    join public.project_tasks l on l.project_id = t.project_id and l.discipline = t.discipline and l.archived_at is null
    left join public.project_tasks lp1 on lp1.id = l.parent_id
    left join public.project_tasks lp2 on lp2.id = lp1.parent_id
    left join public.project_tasks lp3 on lp3.id = lp2.parent_id
    where coalesce(lp3.id, lp2.id, lp1.id, l.id) = t.root_id
      and not exists (select 1 from public.project_tasks c where c.parent_id = l.id and c.archived_at is null)
  )
  select case
    when (select plan_hours from t) is not null then (select plan_hours from t)::numeric
    when (select budget_hours from t) is not null and (select budget_hours from t) > 0 then (select budget_hours from t)::numeric
    when (select id = root_id from t) then (select hrs from root_alloc)
    when (select total_w from sibling_w) > 0 then round((select hrs from root_alloc) * (select weight from t) / (select total_w from sibling_w), 2)
    else 0::numeric
  end;
$$;

-- Keep v32 Automation skid sync scoped strictly to electrical_automation plans.
create or replace function private.ph_sync_skid_from_parent(p_parent uuid, p_child uuid, p_copy_progress boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.seed_automation_tasks(p_child);
  perform public.seed_process_tasks(p_child);

  if p_copy_progress then
    update public.project_tasks c
       set progress = p.progress,
           updated_at = now()
      from public.project_tasks p
     where p.project_id = p_parent
       and p.discipline = 'electrical_automation'
       and p.parent_id is null
       and p.archived_at is null
       and p.progress > 0
       and c.project_id = p_child
       and c.discipline = 'electrical_automation'
       and c.parent_id is null
       and c.archived_at is null
       and c.progress = 0
       and private.ph_key(c.name) = private.ph_key(p.name);
  end if;

  if exists (select 1 from public.ph_plan_projects pp where pp.project_id = p_child and pp.discipline = 'electrical_automation')
     and not exists (
       select 1
         from public.ph_plan_people pe
         join public.ph_plan_tasks ct on ct.task_id = pe.task_id
        where ct.project_id = p_child and ct.discipline = 'electrical_automation'
     ) then
    insert into public.ph_plan_people (task_id, profile_id, share)
    select ct.task_id, pp.profile_id, pp.share
      from public.ph_plan_tasks pt
      join public.ph_plan_people pp on pp.task_id = pt.task_id
      join public.ph_plan_tasks ct on ct.project_id = p_child and ct.discipline = 'electrical_automation' and ct.type_slot = pt.type_slot
     where pt.project_id = p_parent and pt.discipline = 'electrical_automation'
    on conflict (task_id, profile_id) do nothing;
  end if;
end $$;

-- ─── 12. Grants & PostgREST schema reload ───────────────────────────────────────
revoke all on all functions in schema private from public, anon, authenticated;

revoke all on function
  public.ph_my_access(),
  public.ph_access_list(),
  public.ph_access_set(text, boolean, boolean, text, boolean, text[]),
  public.ph_team(text),
  public.ph_person_alias_set(text, uuid),
  public.ph_availability(date, date, text),
  public.ph_plan_get(uuid, text),
  public.ph_plan_create(uuid, text),
  public.ph_plan_apply(uuid, int, jsonb, text),
  public.ph_plan_undo(uuid, int, text),
  public.ph_plan_baseline_take(uuid, int, text),
  public.ph_plan_signal_set(uuid, text, text),
  public.ph_plan_signal_clear(bigint),
  public.ph_mpp_maps(text),
  public.ph_mpp_map_set(uuid, text, jsonb, text),
  public.ph_mpp_import(uuid, jsonb, text),
  public.ph_mpp_latest(text, text),
  public.ph_mpp_sync(uuid, int, bigint, int[], text),
  public.ph_mpp_status_list(uuid, text),
  public.ph_mpp_status_set(uuid, date, jsonb, text, bigint, text),
  public.ph_project(text, text),
  public.ph_curve(uuid, text),
  public.ph_explorer(jsonb)
  from public, anon;

grant execute on function
  public.ph_my_access(),
  public.ph_access_list(),
  public.ph_access_set(text, boolean, boolean, text, boolean, text[]),
  public.ph_team(text),
  public.ph_person_alias_set(text, uuid),
  public.ph_availability(date, date, text),
  public.ph_plan_get(uuid, text),
  public.ph_plan_create(uuid, text),
  public.ph_plan_apply(uuid, int, jsonb, text),
  public.ph_plan_undo(uuid, int, text),
  public.ph_plan_baseline_take(uuid, int, text),
  public.ph_plan_signal_set(uuid, text, text),
  public.ph_plan_signal_clear(bigint),
  public.ph_mpp_maps(text),
  public.ph_mpp_map_set(uuid, text, jsonb, text),
  public.ph_mpp_import(uuid, jsonb, text),
  public.ph_mpp_latest(text, text),
  public.ph_mpp_sync(uuid, int, bigint, int[], text),
  public.ph_mpp_status_list(uuid, text),
  public.ph_mpp_status_set(uuid, date, jsonb, text, bigint, text),
  public.ph_project(text, text),
  public.ph_curve(uuid, text),
  public.ph_explorer(jsonb)
  to authenticated;

revoke all on function public.ph_dashboard_tv(text) from public, anon, authenticated;
grant execute on function public.ph_dashboard_tv(text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
