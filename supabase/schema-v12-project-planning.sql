-- Migration v12: Project Hours phase 6a — the plan lives in Weave (PROJECT_HOURS_DASHBOARD.md §13).
-- Run once in the Weave Supabase project's SQL Editor, AFTER v7, v10 and v11. Safe to run again.
--
-- What it does:
--   1. ph_access.can_plan — the "planner" right. On the first run every uploader becomes a planner (today: badge 2).
--   2. ph_mpp_map.predecessors + ph_mpp_links — workbook v24's MPP Mapping column P, per upload snapshot.
--   3. ph_plan_* — the plan, kept across uploads: one row per Weave project × work type, hung on the 8 Automation
--      project_tasks that v10 gives every project. Links, people, baselines, change history, health signals.
--      ph_calendar_holidays / ph_leave — filled later by the attendance sync (step 6e); empty is fine.
--   4. project_tasks.planned_start / planned_end / budget_hours of a planned row are a mirror of the plan: only the
--      plan functions may change them (trigger).
--   5. ph_upload (v11 + column P + seeding), ph_link_project (seeds when a project is linked), ph_my_access,
--      ph_access_list / ph_access_set (can_plan), ph_plan_get.
-- Seeding: the first upload that has a project linked to a Weave project creates that project's plan from the
-- upload (MPP dates, allocated hours, column P links) and its first baseline. Later uploads change nothing in the
-- plan: they are remembered as its "proposal" (Sync dari MPP comes in step 6d).

-- ─── 1. The planner right ───────────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'ph_access' and column_name = 'can_plan') then
    alter table public.ph_access add column can_plan boolean not null default false;
    update public.ph_access set can_plan = can_upload;
  end if;
end $$;

-- p_kind 'upload', 'plan' or 'view'; uploaders and planners can view too.
create or replace function private.ph_can(p_kind text) returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.profile_badges b
    join public.ph_access a on private.ph_badge_key(a.badge_number) = private.ph_badge_key(b.badge_number)
    where b.profile_id = auth.uid()
      and case p_kind when 'upload' then a.can_upload when 'plan' then a.can_plan
                      when 'view' then a.can_view or a.can_upload or a.can_plan else false end
  );
$$;

-- ─── 2. Column P in the snapshot ────────────────────────────────────────────────
alter table public.ph_mpp_map add column if not exists predecessors text;
-- One link INTO (project_slot, type_slot) from work type from_slot of the same project.
create table if not exists public.ph_mpp_links (
  upload_id bigint not null references public.ph_uploads(id) on delete cascade,
  project_slot smallint not null check (project_slot between 1 and 20),
  type_slot smallint not null check (type_slot between 1 and 8),
  from_slot smallint not null check (from_slot between 1 and 8),
  link_type text not null check (link_type in ('FS', 'SS', 'FF', 'SF')),
  lag_days int not null default 0 check (lag_days between -365 and 365),
  primary key (upload_id, project_slot, type_slot, from_slot),
  check (from_slot <> type_slot)
);

-- ─── 3. The plan ────────────────────────────────────────────────────────────────
create table if not exists public.ph_plan_projects (
  project_id uuid primary key references public.projects(id) on delete cascade,
  version int not null default 1,                 -- bumped by every save; a save with an older version is refused
  seeded_upload bigint,                           -- uploads are pruned to the last 10: no foreign key
  seeded_at timestamptz not null default now(),
  proposal_upload bigint,                         -- the latest upload, compared with the plan (step 6d)
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null
);
create table if not exists public.ph_plan_tasks (
  task_id uuid primary key references public.project_tasks(id) on delete cascade,
  project_id uuid not null references public.ph_plan_projects(project_id) on delete cascade,
  type_slot smallint not null check (type_slot between 1 and 8),
  start_date date,
  finish_date date,
  duration_days int check (duration_days is null or duration_days >= 1),   -- working days
  allocated_hours numeric(8,1) not null default 0 check (allocated_hours >= 0),
  mode text not null default 'auto' check (mode in ('auto', 'manual')),
  constraint_type text not null default 'asap'
    check (constraint_type in ('asap', 'alap', 'snet', 'snlt', 'fnet', 'fnlt', 'mso', 'mfo')),
  constraint_date date,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  unique (project_id, type_slot),
  check ((constraint_type in ('asap', 'alap')) = (constraint_date is null)),
  check (finish_date is null or start_date is null or finish_date >= start_date)
);
create table if not exists public.ph_plan_links (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.ph_plan_projects(project_id) on delete cascade,
  from_task uuid not null references public.ph_plan_tasks(task_id) on delete cascade,
  to_task uuid not null references public.ph_plan_tasks(task_id) on delete cascade,
  link_type text not null default 'FS' check (link_type in ('FS', 'SS', 'FF', 'SF')),
  lag_days int not null default 0 check (lag_days between -365 and 365),
  active boolean not null default true,
  unique (from_task, to_task),
  check (from_task <> to_task)
);
create table if not exists public.ph_plan_people (
  task_id uuid not null references public.ph_plan_tasks(task_id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  share numeric(4,3) check (share is null or (share > 0 and share <= 1)),   -- null = shared equally
  primary key (task_id, profile_id)
);
create table if not exists public.ph_plan_baselines (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.ph_plan_projects(project_id) on delete cascade,
  taken_at timestamptz not null default now(),
  taken_by uuid references public.profiles(id) on delete set null,
  upload_id bigint,
  tasks jsonb not null,                           -- [{task_id, type_slot, start, finish, hours}]
  is_current boolean not null default true
);
create unique index if not exists ph_plan_baselines_current on public.ph_plan_baselines (project_id) where is_current;
create sequence if not exists public.ph_plan_batch_seq;
create table if not exists public.ph_plan_changes (
  id bigint generated always as identity primary key,
  batch_id bigint not null,                       -- one save = one batch = one undo step
  at timestamptz not null default now(),
  by uuid references public.profiles(id) on delete set null,
  project_id uuid not null references public.ph_plan_projects(project_id) on delete cascade,
  task_id uuid,
  field text not null,
  old jsonb,
  new jsonb,
  reason text not null check (reason in ('seed', 'edit', 'mpp_sync', 'undo'))
);
create index if not exists ph_plan_changes_project on public.ph_plan_changes (project_id, id desc);
create table if not exists public.ph_plan_signals (
  id bigint generated always as identity primary key,
  task_id uuid not null references public.ph_plan_tasks(task_id) on delete cascade,
  kind text not null check (kind in ('blocker', 'menunggu_klien', 'keputusan', 'material', 'sdm')),
  note text not null default '',
  set_by uuid references public.profiles(id) on delete set null,
  set_at timestamptz not null default now(),
  cleared_by uuid references public.profiles(id) on delete set null,
  cleared_at timestamptz
);
create unique index if not exists ph_plan_signals_open on public.ph_plan_signals (task_id, kind) where cleared_at is null;
create table if not exists public.ph_calendar_holidays (
  day date primary key,
  name text not null default ''
);
create table if not exists public.ph_leave (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  day date not null,
  leave_type text not null default '',
  half_day boolean not null default false,
  primary key (profile_id, day)
);

alter table public.ph_mpp_links enable row level security;
alter table public.ph_plan_projects enable row level security;
alter table public.ph_plan_tasks enable row level security;
alter table public.ph_plan_links enable row level security;
alter table public.ph_plan_people enable row level security;
alter table public.ph_plan_baselines enable row level security;
alter table public.ph_plan_changes enable row level security;
alter table public.ph_plan_signals enable row level security;
alter table public.ph_calendar_holidays enable row level security;
alter table public.ph_leave enable row level security;
-- No policies and no table privileges, as in v11: the API roles get a permission error.
revoke all on public.ph_mpp_links, public.ph_plan_projects, public.ph_plan_tasks, public.ph_plan_links, public.ph_plan_people,
  public.ph_plan_baselines, public.ph_plan_changes, public.ph_plan_signals, public.ph_calendar_holidays, public.ph_leave
  from public, anon, authenticated;
revoke all on sequence public.ph_plan_batch_seq from public, anon, authenticated;
do $$
declare s text;
begin
  for s in select pg_get_serial_sequence('public.' || t, 'id') from unnest(array['ph_plan_links', 'ph_plan_baselines',
    'ph_plan_changes', 'ph_plan_signals']) t loop
    execute format('revoke all on sequence %s from public, anon, authenticated', s);
  end loop;
end $$;
grant select, insert, update, delete on public.ph_calendar_holidays, public.ph_leave to service_role;   -- the attendance sync (6e)

-- ─── 4. project_tasks mirror guard ──────────────────────────────────────────────
-- Once a work type is planned, its planned_start / planned_end / budget_hours in project_tasks follow the plan.
-- The plan functions set ph.plan_write for their transaction; any other change is refused.
create or replace function private.ph_project_tasks_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.planned_start, new.planned_end, new.budget_hours) is distinct from (old.planned_start, old.planned_end, old.budget_hours)
     and coalesce(current_setting('ph.plan_write', true), '') <> 'on'
     and exists (select 1 from public.ph_plan_tasks p where p.task_id = old.id) then
    raise exception 'Tanggal dan jam rencana tipe ini diatur di Project Hours (/proyek).' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists ph_project_tasks_guard on public.project_tasks;
create trigger ph_project_tasks_guard before update on public.project_tasks
  for each row execute function private.ph_project_tasks_guard();

-- ─── 5. Helpers ─────────────────────────────────────────────────────────────────
-- Working days from p_from to p_to (both included): ISO weekday ≤ workdays/week (Setup C9), not a holiday.
create or replace function private.ph_workdays(p_from date, p_to date, p_wd numeric) returns int
language sql stable set search_path = '' as $$
  select count(*)::int from generate_series(p_from, p_to, interval '1 day') g(d)
  where extract(isodow from g.d) <= coalesce(p_wd, 5)
    and not exists (select 1 from public.ph_calendar_holidays h where h.day = g.d::date);
$$;

-- The Weave task of work type p_slot in a project: the live top-level Automation task with the workbook's type name,
-- else the one in that position (v10 seeds the 8 with sort_order 1..8).
create or replace function private.ph_type_task(p_project uuid, p_slot int, p_type_name text) returns uuid
language sql stable set search_path = '' as $$
  select t.id from public.project_tasks t
  where t.project_id = p_project and t.discipline = 'electrical_automation' and t.parent_id is null and t.archived_at is null
    and (private.ph_key(t.name) = private.ph_key(p_type_name) or t.sort_order = p_slot)
  order by (private.ph_key(t.name) = private.ph_key(p_type_name)) desc, t.sort_order
  limit 1;
$$;

-- Does a set of links (successor ← predecessor slots) contain a loop?
create or replace function private.ph_links_loop(p_links jsonb) returns boolean
language sql immutable set search_path = '' as $$
  with recursive e as (
    select (x ->> 'from')::int as a, (x ->> 'to')::int as b from jsonb_array_elements(coalesce(p_links, '[]'::jsonb)) x
  ),
  walk(start, node, depth) as (
    select a, b, 1 from e
    union all
    select w.start, e.b, w.depth + 1 from walk w join e on e.a = w.node where w.node <> w.start and w.depth < 9
  )
  select exists (select 1 from walk where node = start);
$$;

-- Creates the plan of every active, linked workbook project that has none yet, from upload p_upload.
-- Projects that already have a plan get p_upload as their proposal. Returns what was done, for the upload page.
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
    if exists (select 1 from public.ph_plan_projects pp where pp.project_id = r.project_id) then
      update public.ph_plan_projects set proposal_upload = p_upload where project_id = r.project_id;
      v_proposed := v_proposed || jsonb_build_object('slot', r.slot, 'name', r.name, 'project_id', r.project_id, 'code', r.project_code);
      continue;
    end if;

    perform public.seed_automation_tasks(r.project_id);   -- v10: makes sure the 8 tasks exist
    if (select count(distinct private.ph_type_task(r.project_id, wt.slot, wt.name)) from public.ph_work_types wt
        where wt.upload_id = p_upload) <> 8 then   -- each of the 8 work types needs its own Weave task
      v_missing := v_missing || jsonb_build_object('slot', r.slot, 'name', r.name, 'code', r.project_code);
      continue;
    end if;

    v_batch := nextval('public.ph_plan_batch_seq');
    insert into public.ph_plan_projects (project_id, seeded_upload, proposal_upload, updated_by)
    values (r.project_id, p_upload, p_upload, auth.uid());

    insert into public.ph_plan_tasks (task_id, project_id, type_slot, start_date, finish_date, duration_days, allocated_hours, updated_by)
    select private.ph_type_task(r.project_id, wt.slot, wt.name), r.project_id, wt.slot,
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
      insert into public.ph_plan_links (project_id, from_task, to_task, link_type, lag_days)
      select r.project_id, f.task_id, t.task_id, l.link_type, l.lag_days
      from public.ph_mpp_links l
      join public.ph_plan_tasks f on f.project_id = r.project_id and f.type_slot = l.from_slot
      join public.ph_plan_tasks t on t.project_id = r.project_id and t.type_slot = l.type_slot
      where l.upload_id = p_upload and l.project_slot = r.slot;
      get diagnostics v_n_links = row_count;
    end if;

    update public.project_tasks pt set planned_start = p.start_date, planned_end = p.finish_date, budget_hours = p.allocated_hours
    from public.ph_plan_tasks p where p.project_id = r.project_id and pt.id = p.task_id;

    insert into public.ph_plan_baselines (project_id, taken_by, upload_id, tasks)
    select r.project_id, auth.uid(), p_upload, jsonb_agg(jsonb_build_object('task_id', p.task_id, 'type_slot', p.type_slot,
      'start', p.start_date, 'finish', p.finish_date, 'hours', p.allocated_hours) order by p.type_slot)
    from public.ph_plan_tasks p where p.project_id = r.project_id;

    insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason)
    select v_batch, auth.uid(), r.project_id, p.task_id, 'seed', null,
      jsonb_build_object('start', p.start_date, 'finish', p.finish_date, 'duration_days', p.duration_days, 'hours', p.allocated_hours,
        'links', (select coalesce(jsonb_agg(jsonb_build_object('from', f.type_slot, 'type', l.link_type, 'lag_days', l.lag_days)
                    order by f.type_slot), '[]'::jsonb)
                  from public.ph_plan_links l join public.ph_plan_tasks f on f.task_id = l.from_task where l.to_task = p.task_id)),
      'seed'
    from public.ph_plan_tasks p where p.project_id = r.project_id;

    v_seeded := v_seeded || jsonb_build_object('slot', r.slot, 'name', r.name, 'project_id', r.project_id, 'code', r.project_code,
      'tasks', v_n_tasks, 'links', v_n_links, 'links_loop', v_loop,
      'dated', (select count(*) from public.ph_plan_tasks p where p.project_id = r.project_id and p.start_date is not null));
  end loop;
  return jsonb_build_object('seeded', v_seeded, 'proposed', v_proposed, 'missing_tasks', v_missing);
end $$;

revoke all on all functions in schema private from public, anon, authenticated;

-- ─── 6. What the app calls ──────────────────────────────────────────────────────
create or replace function public.ph_my_access() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('badge_known', private.ph_badge() is not null, 'can_upload', private.ph_can('upload'),
    'can_view', private.ph_can('view'), 'can_plan', private.ph_can('plan'), 'is_admin', public.is_admin());
$$;

-- v11's ph_upload, plus: column P (predecessors + ph_mpp_links), a links count, and plan seeding.
create or replace function public.ph_upload(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' set jit = off as $$
declare
  v_id bigint;
  v_bad text;
  v_counts jsonb;
  v_check jsonb;
  v_ref date;
  v_plans jsonb;
begin
  if not private.ph_can('upload') then
    raise exception 'Upload belum diizinkan untuk badge Anda.' using errcode = '42501';
  end if;
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'Data upload harus berupa objek JSON.' using errcode = '22023';
  end if;
  if octet_length(p::text) > 5000000 then
    raise exception 'Data upload terlalu besar (maks 5 MB).' using errcode = '22023';
  end if;
  if coalesce(p ->> 'version', '') <> '1' then
    raise exception 'Versi data upload tidak dikenal (%). Muat ulang halaman upload.', coalesce(p ->> 'version', 'kosong') using errcode = '22023';
  end if;
  if jsonb_typeof(p -> 'settings') is distinct from 'object' or jsonb_typeof(p -> 'log') is distinct from 'array'
     or jsonb_typeof(p -> 'mpp') is distinct from 'object' or jsonb_typeof(p -> 'mpp_map') is distinct from 'array' then
    raise exception 'Data upload tidak lengkap.' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p -> 'work_types', '[]')) <> 8 or exists (select 1 from jsonb_array_elements(p -> 'work_types') x where private.ph_key(x ->> 'name') is null) then
    raise exception 'Setup harus berisi 8 tipe pekerjaan.' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p -> 'projects', '[]')) <> 20 then
    raise exception 'Setup harus berisi 20 baris project.' using errcode = '22023';
  end if;
  if jsonb_array_length(p -> 'log') > 2000 or jsonb_array_length(coalesce(p #> '{mpp,tasks}', '[]')) > 3000 then
    raise exception 'Terlalu banyak baris (Log Harian maks 2.000, MPP Data maks 3.000).' using errcode = '22023';
  end if;
  if coalesce((p #>> '{settings,hours_per_day}')::numeric, 0) <= 0 then
    raise exception 'Setup C4 (Jam kerja per hari) harus lebih dari 0.' using errcode = '22023';
  end if;
  select string_agg(format('"%s" (baris %s)', l ->> 'project', l ->> 'row_no'), ', ') into v_bad
  from jsonb_array_elements(p -> 'log') l
  where private.ph_key(l ->> 'project') is not null
    and private.ph_key(l ->> 'project') not in (select private.ph_key(x ->> 'name') from jsonb_array_elements(p -> 'projects') x where private.ph_key(x ->> 'name') is not null);
  if v_bad is not null then
    raise exception 'Project di Log Harian tidak ada di Setup: %', v_bad using errcode = '22023';
  end if;
  select string_agg(format('"%s" (baris %s)', l ->> 'work_type', l ->> 'row_no'), ', ') into v_bad
  from jsonb_array_elements(p -> 'log') l
  where private.ph_key(l ->> 'work_type') is not null
    and private.ph_key(l ->> 'work_type') not in (select private.ph_key(x ->> 'name') from jsonb_array_elements(p -> 'work_types') x);
  if v_bad is not null then
    raise exception 'Tipe pekerjaan di Log Harian tidak ada di Setup: %', v_bad using errcode = '22023';
  end if;

  insert into public.ph_uploads (uploaded_by, file_name, file_modified_at, file_size, mpp_export_date, check_ref_date, warnings, workbook_check)
  values (auth.uid(), left(coalesce(nullif(p #>> '{file,name}', ''), 'workbook.xlsx'), 255), (p #>> '{file,modified_at}')::timestamptz,
          (p #>> '{file,size}')::bigint, (p #>> '{mpp,export_date}')::date, (p ->> 'check_ref_date')::date,
          coalesce(p -> 'warnings', '[]'::jsonb), coalesce(p -> 'workbook_check', '[]'::jsonb))
  returning id into v_id;

  insert into public.ph_settings (upload_id, hours_per_day, warn_pct, crit_pct, workdays_per_week, index_ok, index_warn,
    index_min_used, overrun_pct, manual_ref_date, progress_options)
  select v_id, (s ->> 'hours_per_day')::numeric, (s ->> 'warn_pct')::numeric, (s ->> 'crit_pct')::numeric,
    coalesce((s ->> 'workdays_per_week')::numeric, 5), (s ->> 'index_ok')::numeric, (s ->> 'index_warn')::numeric,
    (s ->> 'index_min_used')::numeric, (s ->> 'overrun_pct')::numeric, (s ->> 'manual_ref_date')::date,
    coalesce((select array_agg(x::numeric) from jsonb_array_elements_text(coalesce(s -> 'progress_options', '[]')) x), '{}')
  from (select p -> 'settings' as s) q;

  insert into public.ph_work_types (upload_id, slot, name)
  select v_id, (x ->> 'slot')::smallint, btrim(x ->> 'name') from jsonb_array_elements(p -> 'work_types') x;
  insert into public.ph_pics (upload_id, slot, name)
  select v_id, (x ->> 'slot')::smallint, btrim(x ->> 'name') from jsonb_array_elements(coalesce(p -> 'pics', '[]')) x
  where private.ph_key(x ->> 'name') is not null;
  insert into public.ph_projects (upload_id, slot, name, mgmt_note)
  select v_id, (x ->> 'slot')::smallint, coalesce(btrim(x ->> 'name'), ''), nullif(btrim(x ->> 'mgmt_note'), '')
  from jsonb_array_elements(p -> 'projects') x;
  insert into public.ph_allocations (upload_id, project_slot, type_slot, hours, remark)
  select v_id, (x ->> 'project_slot')::smallint, (x ->> 'type_slot')::smallint, coalesce((x ->> 'hours')::numeric, 0), nullif(btrim(x ->> 'remark'), '')
  from jsonb_array_elements(coalesce(p -> 'allocations', '[]')) x;
  insert into public.ph_log (upload_id, row_no, work_date, project, work_type, pic, hours_entered, progress, done, note)
  select v_id, (x ->> 'row_no')::int, (x ->> 'work_date')::date, x ->> 'project', x ->> 'work_type', x ->> 'pic',
    (x ->> 'hours')::numeric, (x ->> 'progress')::numeric, coalesce((x ->> 'done')::boolean, false), nullif(btrim(x ->> 'note'), '')
  from jsonb_array_elements(p -> 'log') x;
  insert into public.ph_mpp_tasks (upload_id, row_no, uid, wbs, name, start_date, finish_date, pct_complete, dates_ok)
  select v_id, (x ->> 'row_no')::int, (x ->> 'uid')::bigint, x ->> 'wbs', x ->> 'name', (x ->> 'start')::date, (x ->> 'finish')::date,
    (x ->> 'pct')::numeric, coalesce((x ->> 'dates_ok')::boolean, (x ->> 'start') is not null and (x ->> 'finish') is not null)
  from jsonb_array_elements(coalesce(p #> '{mpp,tasks}', '[]')) x;
  insert into public.ph_mpp_map (upload_id, project_slot, type_slot, rule, uid1, uid2, uid3, manual_start, manual_finish, predecessors)
  select v_id, (x ->> 'project_slot')::smallint, (x ->> 'type_slot')::smallint, nullif(btrim(x ->> 'rule'), ''),
    (x ->> 'uid1')::bigint, (x ->> 'uid2')::bigint, (x ->> 'uid3')::bigint, (x ->> 'manual_start')::date, (x ->> 'manual_finish')::date,
    left(nullif(btrim(x ->> 'predecessors'), ''), 200)
  from jsonb_array_elements(p -> 'mpp_map') x;
  -- Column P as the browser read it (v24). Anything malformed is left out here; the preview has already said so.
  insert into public.ph_mpp_links (upload_id, project_slot, type_slot, from_slot, link_type, lag_days)
  select distinct on (m.ps, m.ts, (l ->> 'from')::int) v_id, m.ps, m.ts, (l ->> 'from')::smallint, upper(l ->> 'type'),
    coalesce((l ->> 'lag_days')::int, 0)
  from (select (x ->> 'project_slot')::smallint as ps, (x ->> 'type_slot')::smallint as ts, x -> 'links' as links
        from jsonb_array_elements(p -> 'mpp_map') x where jsonb_typeof(x -> 'links') = 'array') m
  cross join lateral jsonb_array_elements(m.links) l
  where m.ps between 1 and 20 and m.ts between 1 and 8
    and coalesce(l ->> 'from', '') ~ '^[1-8]$' and (l ->> 'from')::int <> m.ts
    and upper(coalesce(l ->> 'type', '')) in ('FS', 'SS', 'FF', 'SF')
    and coalesce(l ->> 'lag_days', '0') ~ '^-?[0-9]{1,3}$' and abs(coalesce((l ->> 'lag_days')::int, 0)) <= 365
  order by m.ps, m.ts, (l ->> 'from')::int;

  update public.ph_uploads set is_current = false where is_current and id <> v_id;
  update public.ph_uploads set is_current = true where id = v_id;
  delete from public.ph_uploads where not is_current and id not in (select id from public.ph_uploads order by id desc limit 10);

  v_ref := private.ph_ref_date(v_id);
  select jsonb_build_object(
    'log_rows', (select count(*) from public.ph_log where upload_id = v_id),
    'projects', (select count(*) from public.ph_projects where upload_id = v_id),
    'active_projects', (select count(*) from private.ph_calc_projects(v_id, v_ref) where active),
    'pics', (select count(*) from public.ph_pics where upload_id = v_id),
    'mpp_tasks', (select count(*) from public.ph_mpp_tasks where upload_id = v_id),
    'mapping_rows', (select count(*) from private.ph_plan(v_id) pl join private.ph_calc_projects(v_id, v_ref) pc on pc.slot = pl.project_slot
                     where pc.active and pl.rule_idx <> 6),
    'mapping_ok', (select count(*) from private.ph_plan(v_id) pl join private.ph_calc_projects(v_id, v_ref) pc on pc.slot = pl.project_slot
                   where pc.active and pl.rule_idx <> 6 and pl.plan_status in ('OK', 'OK (manual)')),
    'links', (select count(*) from public.ph_mpp_links l join private.ph_calc_projects(v_id, v_ref) pc on pc.slot = l.project_slot
              where l.upload_id = v_id and pc.active)
  ) into v_counts;
  v_check := private.ph_check(v_id);
  update public.ph_uploads set counts = v_counts, check_result = v_check where id = v_id;
  v_plans := private.ph_seed_plans(v_id);

  return jsonb_build_object('upload_id', v_id, 'counts', v_counts, 'check', v_check,
    'check_ok', not jsonb_path_exists(v_check, '$[*] ? (@.ok == false)'), 'plans', v_plans);
end $$;

create or replace function public.ph_link_project(p_sheet_name text, p_project uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.ph_can('upload') then
    raise exception 'Upload belum diizinkan untuk badge Anda.' using errcode = '42501';
  end if;
  if private.ph_key(p_sheet_name) is null then
    raise exception 'Nama project kosong.' using errcode = '22023';
  end if;
  if p_project is null then
    delete from public.ph_project_links where sheet_key = private.ph_key(p_sheet_name);
    return;
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = '22023';
  end if;
  insert into public.ph_project_links (sheet_key, sheet_name, project_id, linked_by)
  values (private.ph_key(p_sheet_name), btrim(p_sheet_name), p_project, auth.uid())
  on conflict (sheet_key) do update set sheet_name = excluded.sheet_name, project_id = excluded.project_id,
    linked_by = excluded.linked_by, linked_at = now();
  perform private.ph_seed_plans(private.ph_current());   -- a project linked after the upload gets its plan now
end $$;

-- p_project: a Weave project id. Everything the Gantt needs for one project's plan; plan = null when it has none.
create or replace function public.ph_plan_get(p_project uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.ph_can('view') then
    raise exception 'Project Hours belum dibuka untuk badge Anda.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Project Weave tidak ditemukan.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'project', (select jsonb_build_object('id', pr.id, 'code', pr.project_code, 'name', pr.name, 'company', nullif(pr.company, ''))
                from public.projects pr where pr.id = p_project),
    'can_plan', private.ph_can('plan'),
    'plan', (select jsonb_build_object('version', pp.version, 'seeded_upload', pp.seeded_upload, 'seeded_at', pp.seeded_at,
               'proposal_upload', pp.proposal_upload, 'updated_at', pp.updated_at,
               'updated_by', (select pr.full_name from public.profiles pr where pr.id = pp.updated_by))
             from public.ph_plan_projects pp where pp.project_id = p_project),
    'tasks', (select coalesce(jsonb_agg(jsonb_build_object('task_id', p.task_id, 'type_slot', p.type_slot, 'name', t.name,
                'start', p.start_date, 'finish', p.finish_date, 'duration_days', p.duration_days, 'allocated_hours', p.allocated_hours,
                'mode', p.mode, 'constraint_type', p.constraint_type, 'constraint_date', p.constraint_date, 'progress', t.progress)
              order by p.type_slot), '[]'::jsonb)
              from public.ph_plan_tasks p join public.project_tasks t on t.id = p.task_id where p.project_id = p_project),
    'links', (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'from_task', l.from_task, 'to_task', l.to_task,
                'from_slot', f.type_slot, 'to_slot', t.type_slot, 'type', l.link_type, 'lag_days', l.lag_days, 'active', l.active)
              order by t.type_slot, f.type_slot), '[]'::jsonb)
              from public.ph_plan_links l join public.ph_plan_tasks f on f.task_id = l.from_task
              join public.ph_plan_tasks t on t.task_id = l.to_task where l.project_id = p_project),
    'people', (select coalesce(jsonb_agg(jsonb_build_object('task_id', pe.task_id, 'profile_id', pe.profile_id,
                 'name', pr.full_name, 'share', pe.share) order by p.type_slot, pr.full_name), '[]'::jsonb)
               from public.ph_plan_people pe join public.ph_plan_tasks p on p.task_id = pe.task_id
               join public.profiles pr on pr.id = pe.profile_id where p.project_id = p_project),
    'baseline', (select jsonb_build_object('id', b.id, 'taken_at', b.taken_at, 'upload_id', b.upload_id, 'tasks', b.tasks,
                   'count', (select count(*) from public.ph_plan_baselines x where x.project_id = p_project))
                 from public.ph_plan_baselines b where b.project_id = p_project and b.is_current),
    'signals', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'task_id', s.task_id, 'kind', s.kind, 'note', s.note,
                  'set_by', (select pr.full_name from public.profiles pr where pr.id = s.set_by), 'set_at', s.set_at) order by s.id), '[]'::jsonb)
                from public.ph_plan_signals s join public.ph_plan_tasks p on p.task_id = s.task_id
                where p.project_id = p_project and s.cleared_at is null),
    'changes', (select coalesce(jsonb_agg(x.j order by x.id desc), '[]'::jsonb) from (
                  select c.id, jsonb_build_object('batch_id', c.batch_id, 'at', c.at, 'task_id', c.task_id, 'field', c.field,
                    'old', c.old, 'new', c.new, 'reason', c.reason,
                    'by', (select pr.full_name from public.profiles pr where pr.id = c.by)) as j
                  from public.ph_plan_changes c where c.project_id = p_project order by c.id desc limit 50) x)
  );
end $$;

create or replace function public.ph_access_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Hanya admin Weave.' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('badge_number', a.badge_number, 'can_upload', a.can_upload, 'can_view', a.can_view,
      'can_plan', a.can_plan, 'note', a.note, 'updated_at', a.updated_at,
      'people', coalesce((select jsonb_agg(pr.full_name order by pr.full_name) from public.profile_badges b
                          join public.profiles pr on pr.id = b.profile_id
                          where private.ph_badge_key(b.badge_number) = private.ph_badge_key(a.badge_number)), '[]'::jsonb))
    order by length(a.badge_number), a.badge_number), '[]'::jsonb) from public.ph_access a);
end $$;

-- p_can_plan null = leave as it is (a new badge gets false).
drop function if exists public.ph_access_set(text, boolean, boolean, text);
create or replace function public.ph_access_set(p_badge text, p_can_upload boolean, p_can_view boolean, p_note text default '',
  p_can_plan boolean default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Hanya admin Weave.' using errcode = '42501';
  end if;
  if private.ph_badge_key(p_badge) is null then
    raise exception 'Nomor badge kosong.' using errcode = '22023';
  end if;
  insert into public.ph_access (badge_number, can_upload, can_view, can_plan, note, updated_at, updated_by)
  values (private.ph_badge_key(p_badge), coalesce(p_can_upload, false), coalesce(p_can_view, false), coalesce(p_can_plan, false),
          coalesce(btrim(p_note), ''), now(), auth.uid())
  on conflict (badge_number) do update set can_upload = excluded.can_upload, can_view = excluded.can_view,
    can_plan = coalesce(p_can_plan, public.ph_access.can_plan), note = excluded.note, updated_at = now(), updated_by = excluded.updated_by;
end $$;

revoke all on function public.ph_my_access(), public.ph_upload(jsonb), public.ph_link_project(text, uuid), public.ph_plan_get(uuid),
  public.ph_access_list(), public.ph_access_set(text, boolean, boolean, text, boolean) from public, anon, authenticated;
grant execute on function public.ph_my_access(), public.ph_upload(jsonb), public.ph_link_project(text, uuid), public.ph_plan_get(uuid),
  public.ph_access_list(), public.ph_access_set(text, boolean, boolean, text, boolean) to authenticated;

notify pgrst, 'reload schema';
