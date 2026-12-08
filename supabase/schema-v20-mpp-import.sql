-- Migration v20: Project Hours steps C2 + H4 — MS Project XML into one project's plan ("Perbarui referensi MPP").
-- Run once in the Weave Supabase project's SQL Editor, AFTER v19. Safe to run again.
--
-- The page /proyek/[kode] reads the PM's MS Project XML in the browser (lib/projectHours/msproject.ts: the 8 work types,
-- their dates, Work hours, resources and links, and Baseline 0) and sends the result here:
--   ph_mpp_import(project, p)  planners. Every import is kept (ph_mpp_imports). A project WITHOUT a Weave plan gets its
--                              plan from the file: the 8 types, PICs and links, and the file's Baseline 0 as baseline R0
--                              (the plan itself when the file has none). A project WITH a plan keeps it: the file is stored
--                              as a proposal ("MPP berbeda"), never applied by itself.
--   ph_mpp_latest(code)        viewers and Weave admins: the project's latest import, for the page's proposal table.
--   ph_mpp_sync(project, version, import, slots)  planners: takes the chosen work types over from that import (dates,
--                              hours, PICs, the links into them), one batch of changes with reason 'mpp_sync', then
--                              records a new baseline (each sync is a new baseline, REWORK-PLAN C3).
-- Rencana stays the master of the plan after the first import (MSPROJECT-CONVENTIONS.md, "After the first import").

create table if not exists public.ph_mpp_imports (
  id bigint generated always as identity primary key,
  project_id uuid not null references public.projects(id) on delete cascade,
  imported_at timestamptz not null default now(),
  imported_by uuid references public.profiles(id) on delete set null,
  file_name text not null,
  revision text,                                   -- R0, R1 … read from the file name
  file_saved_at timestamptz,
  root_name text,                                  -- the part of the file that is this project
  types jsonb not null,                            -- [{slot, start, finish, hours, people: [profile id], tasks: [{uid, name}]}]
  links jsonb not null default '[]'::jsonb,        -- [{from, to, type, lag}] between type slots
  baseline jsonb,                                  -- [{slot, start, finish, hours}] from the file's Baseline 0, or null
  outcome text not null check (outcome in ('seeded', 'proposal')),
  synced jsonb not null default '[]'::jsonb        -- [{slot, at, by}] rows taken over by ph_mpp_sync
);
create index if not exists ph_mpp_imports_project on public.ph_mpp_imports (project_id, id desc);
alter table public.ph_mpp_imports enable row level security;
revoke all on public.ph_mpp_imports from public, anon, authenticated;

-- The import's content, checked before anything is written.
create or replace function private.ph_mpp_check(p jsonb) returns void
language plpgsql stable set search_path = '' as $$
declare x jsonb; v_slots int[] := '{}'; v_s int; v_start date; v_finish date;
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
                                   and lower(btrim(coalesce(pr.division, ''))) = 'automation')) then
      raise exception 'PIC tipe % harus orang divisi Automation.', v_s using errcode = '22023';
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

create or replace function public.ph_mpp_import(p_project uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' set jit = off as $$
declare
  v_id bigint;
  v_batch bigint;
  v_wd numeric := coalesce((select s.workdays_per_week from public.ph_settings s where s.upload_id = private.ph_current()), 5);
  v_seed boolean;
  x jsonb;
begin
  if not private.ph_can('plan') then
    raise exception 'Hanya planner yang bisa mengimpor MS Project.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.projects where id = p_project) then
    raise exception 'Proyek tidak ada.' using errcode = 'P0002';
  end if;
  perform private.ph_mpp_check(p);
  v_seed := not exists (select 1 from public.ph_plan_projects where project_id = p_project);

  insert into public.ph_mpp_imports (project_id, imported_by, file_name, revision, file_saved_at, root_name, types, links, baseline, outcome)
  values (p_project, auth.uid(), p ->> 'file_name', nullif(p ->> 'revision', ''), (nullif(p ->> 'saved_at', ''))::timestamptz,
    nullif(p ->> 'root_name', ''), p -> 'types', coalesce(p -> 'links', '[]'::jsonb), nullif(p -> 'baseline', 'null'::jsonb),
    case when v_seed then 'seeded' else 'proposal' end)
  returning id into v_id;
  if not v_seed then
    return jsonb_build_object('import_id', v_id, 'outcome', 'proposal');
  end if;

  -- No plan yet: the plan comes from the file (as v12's seeding does from a workbook upload).
  perform set_config('ph.plan_write', 'on', true);
  perform public.seed_automation_tasks(p_project);                         -- v10: the 8 tasks exist
  if (select count(distinct private.ph_type_task(p_project, s, (public.automation_task_names())[s])) from generate_series(1, 8) s) <> 8 then
    raise exception 'Proyek ini belum punya 8 tugas Automation yang terpisah.' using errcode = '22023';
  end if;
  v_batch := nextval('public.ph_plan_batch_seq');
  insert into public.ph_plan_projects (project_id, seeded_upload, proposal_upload, updated_by) values (p_project, null, null, auth.uid());
  insert into public.ph_plan_tasks (task_id, project_id, type_slot, start_date, finish_date, duration_days, allocated_hours, updated_by)
  select private.ph_type_task(p_project, s, (public.automation_task_names())[s]), p_project, s,
    (t ->> 'start')::date, (t ->> 'finish')::date,
    case when t ->> 'start' is not null then greatest(1, private.ph_workdays((t ->> 'start')::date, (t ->> 'finish')::date, v_wd)) end,
    coalesce((t ->> 'hours')::numeric, 0), auth.uid()
  from generate_series(1, 8) s
  left join lateral (select e from jsonb_array_elements(p -> 'types') e where (e ->> 'slot')::int = s) f(t) on true;
  insert into public.ph_plan_people (task_id, profile_id)
  select pt.task_id, u::uuid
  from jsonb_array_elements(p -> 'types') e
  join public.ph_plan_tasks pt on pt.project_id = p_project and pt.type_slot = (e ->> 'slot')::int
  cross join lateral jsonb_array_elements_text(coalesce(e -> 'people', '[]'::jsonb)) u
  on conflict do nothing;
  insert into public.ph_plan_links (project_id, from_task, to_task, link_type, lag_days)
  select p_project, f.task_id, t.task_id, upper(coalesce(l ->> 'type', 'FS')), coalesce((l ->> 'lag')::int, 0)
  from jsonb_array_elements(coalesce(p -> 'links', '[]'::jsonb)) l
  join public.ph_plan_tasks f on f.project_id = p_project and f.type_slot = (l ->> 'from')::int
  join public.ph_plan_tasks t on t.project_id = p_project and t.type_slot = (l ->> 'to')::int
  on conflict (from_task, to_task) do nothing;
  update public.project_tasks pt set planned_start = pl.start_date, planned_end = pl.finish_date, budget_hours = pl.allocated_hours
  from public.ph_plan_tasks pl where pl.project_id = p_project and pt.id = pl.task_id;
  -- Baseline R0: the file's Baseline 0 where it has one for a type, else the plan as imported.
  insert into public.ph_plan_baselines (project_id, taken_by, upload_id, tasks)
  select p_project, auth.uid(), null, jsonb_agg(jsonb_build_object('task_id', pl.task_id, 'type_slot', pl.type_slot,
    'start', coalesce((b ->> 'start')::date, pl.start_date), 'finish', coalesce((b ->> 'finish')::date, pl.finish_date),
    'hours', coalesce((b ->> 'hours')::numeric, pl.allocated_hours)) order by pl.type_slot)
  from public.ph_plan_tasks pl
  left join lateral (select e from jsonb_array_elements(coalesce(nullif(p -> 'baseline', 'null'::jsonb), '[]'::jsonb)) e
                     where (e ->> 'slot')::int = pl.type_slot) bl(b) on true
  where pl.project_id = p_project;
  insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason)
  select v_batch, auth.uid(), p_project, pl.task_id, 'seed', null,
    jsonb_build_object('start', pl.start_date, 'finish', pl.finish_date, 'duration_days', pl.duration_days, 'hours', pl.allocated_hours,
      'source', 'mpp', 'file', p ->> 'file_name'), 'seed'
  from public.ph_plan_tasks pl where pl.project_id = p_project;
  return jsonb_build_object('import_id', v_id, 'outcome', 'seeded');
end $$;

create or replace function public.ph_mpp_latest(p_code text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_pid uuid;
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
    where m.project_id = v_pid order by m.id desc limit 1);
end $$;

create or replace function public.ph_mpp_sync(p_project uuid, p_version int, p_import bigint, p_slots int[]) returns jsonb
language plpgsql security definer set search_path = '' set jit = off as $$
declare
  m public.ph_mpp_imports;
  v_batch bigint := nextval('public.ph_plan_batch_seq');
  v_task uuid;
  t jsonb;
  l record;
  s int;
  k int := 0;
begin
  perform private.ph_plan_lock(p_project, p_version);             -- planners only, and nobody saved in between
  select * into m from public.ph_mpp_imports where id = p_import and project_id = p_project;
  if m.id is null then raise exception 'Impor MPP tidak ada untuk proyek ini.' using errcode = 'P0002'; end if;
  if exists (select 1 from public.ph_mpp_imports where project_id = p_project and id > p_import) then
    raise exception 'Ada impor MPP yang lebih baru; muat ulang halaman.' using errcode = '40001';
  end if;
  if coalesce(cardinality(p_slots), 0) = 0 then raise exception 'Pilih tipe pekerjaan yang diambil.' using errcode = '22023'; end if;

  foreach s in array p_slots loop
    select e into t from jsonb_array_elements(m.types) e where (e ->> 'slot')::int = s;
    if t is null or jsonb_array_length(coalesce(t -> 'tasks', '[]'::jsonb)) = 0 then
      raise exception 'Tipe % tidak ada di file.', s using errcode = '22023';
    end if;
    select task_id into v_task from public.ph_plan_tasks where project_id = p_project and type_slot = s;
    k := k + private.ph_plan_set_task(v_batch, p_project, v_task,
      jsonb_build_object('start', t ->> 'start', 'finish', t ->> 'finish', 'allocated_hours', coalesce((t ->> 'hours')::numeric, 0))
        || case when jsonb_array_length(coalesce(t -> 'people', '[]'::jsonb)) > 0 then jsonb_build_object('people', t -> 'people') else '{}'::jsonb end,
      'mpp_sync', null);
    -- The links INTO this type become the file's.
    for l in
      select pl.from_task from public.ph_plan_links pl join public.ph_plan_tasks f on f.task_id = pl.from_task
      where pl.to_task = v_task and not exists (select 1 from jsonb_array_elements(m.links) x where (x ->> 'to')::int = s and (x ->> 'from')::int = f.type_slot)
    loop
      k := k + private.ph_plan_set_link(v_batch, p_project, l.from_task, v_task, null, 'mpp_sync', null);
    end loop;
    for l in
      select f.task_id as from_task, upper(coalesce(x ->> 'type', 'FS')) as typ, coalesce((x ->> 'lag')::int, 0) as lag
      from jsonb_array_elements(m.links) x join public.ph_plan_tasks f on f.project_id = p_project and f.type_slot = (x ->> 'from')::int
      where (x ->> 'to')::int = s
    loop
      k := k + private.ph_plan_set_link(v_batch, p_project, l.from_task, v_task, jsonb_build_object('type', l.typ, 'lag_days', l.lag), 'mpp_sync', null);
    end loop;
  end loop;

  if k > 0 then perform private.ph_plan_finish(p_project); end if;
  -- Each sync is a new baseline.
  update public.ph_plan_baselines set is_current = false where project_id = p_project and is_current;
  insert into public.ph_plan_baselines (project_id, taken_by, upload_id, tasks)
  select p_project, auth.uid(), null, jsonb_agg(jsonb_build_object('task_id', pl.task_id, 'type_slot', pl.type_slot,
    'start', pl.start_date, 'finish', pl.finish_date, 'hours', pl.allocated_hours) order by pl.type_slot)
  from public.ph_plan_tasks pl where pl.project_id = p_project;
  update public.ph_mpp_imports set synced = synced || (select jsonb_agg(jsonb_build_object('slot', x, 'at', now(), 'by', auth.uid())) from unnest(p_slots) x)
  where id = p_import;
  return jsonb_build_object('changed', k, 'version', (select version from public.ph_plan_projects where project_id = p_project));
end $$;

revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.ph_mpp_import(uuid, jsonb), public.ph_mpp_latest(text), public.ph_mpp_sync(uuid, int, bigint, int[]) from public, anon;
grant execute on function public.ph_mpp_import(uuid, jsonb), public.ph_mpp_latest(text), public.ph_mpp_sync(uuid, int, bigint, int[]) to authenticated;

notify pgrst, 'reload schema';
