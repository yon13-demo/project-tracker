-- Migration v25: a demo project for trying Rencana (owner 9 Dec 2026: "clone Paragon … I just need it for testing /rencana
-- and the data that reflects from Rencana"). Run once in the Weave Supabase project's SQL Editor, AFTER v24. Safe to run
-- again.
--
-- The demo is a Weave project of its own ("DEMO-2260504"), switched off for logging (is_active = false), with a copy of
-- Paragon's Weave plan: the 8 work types, dates, hours, PICs, links, pauses, the current baseline. A planner changes it in
-- Rencana and sees the change on /proyek; Paragon itself is never touched.
--   /proyek and Rencana (ph_explorer) list it after the workbook's projects, as a copy of the workbook row it mirrors
--     ("Paragon") with its own plan: plan dates and hours from the demo's plan, no hours logged.
--   The office TV (ph_dashboard_tv) does not show it: that function is not changed.
--   ph_demo_reset(p_project) makes it a fresh copy again (planners).

create table if not exists public.ph_demo_projects (
  project_id uuid primary key references public.projects(id) on delete cascade,
  source_project uuid not null references public.projects(id) on delete cascade,   -- whose plan is copied
  mirror_sheet text not null,                                                        -- the workbook project it is shown like
  label text not null,                                                               -- its name on /proyek and in Rencana
  reset_at timestamptz not null default now(),
  check (project_id <> source_project)
);
alter table public.ph_demo_projects enable row level security;
revoke all on public.ph_demo_projects from public, anon, authenticated;

-- The demo's plan = a copy of the source's (replacing what the demo had).
create or replace function private.ph_demo_clone(p_demo uuid, p_source uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_batch bigint; v_map jsonb;
begin
  if not exists (select 1 from public.ph_plan_projects where project_id = p_source) then
    raise exception 'Proyek sumber belum punya plan Weave.' using errcode = '22023';
  end if;
  perform set_config('ph.plan_write', 'on', true);
  delete from public.ph_plan_projects where project_id = p_demo;            -- tasks, links, people, segments, baselines go with it
  perform public.seed_automation_tasks(p_demo);
  if (select count(distinct private.ph_type_task(p_demo, s, (public.automation_task_names())[s])) from generate_series(1, 8) s) <> 8 then
    raise exception 'Proyek demo belum punya 8 tugas Automation yang terpisah.' using errcode = '22023';
  end if;
  insert into public.ph_plan_projects (project_id, seeded_upload, proposal_upload, updated_by) values (p_demo, null, null, auth.uid());
  insert into public.ph_plan_tasks (task_id, project_id, type_slot, start_date, finish_date, duration_days, allocated_hours, mode,
    constraint_type, constraint_date, updated_by)
  select private.ph_type_task(p_demo, s.type_slot, (public.automation_task_names())[s.type_slot]), p_demo, s.type_slot, s.start_date,
    s.finish_date, s.duration_days, s.allocated_hours, s.mode, s.constraint_type, s.constraint_date, auth.uid()
  from public.ph_plan_tasks s where s.project_id = p_source;
  -- source task → demo task, by work type
  select jsonb_object_agg(s.task_id::text, d.task_id::text) into v_map
  from public.ph_plan_tasks s join public.ph_plan_tasks d on d.project_id = p_demo and d.type_slot = s.type_slot
  where s.project_id = p_source;
  insert into public.ph_plan_people (task_id, profile_id, share)
  select (v_map ->> pp.task_id::text)::uuid, pp.profile_id, pp.share
  from public.ph_plan_people pp join public.ph_plan_tasks s on s.task_id = pp.task_id and s.project_id = p_source;
  insert into public.ph_plan_links (project_id, from_task, to_task, link_type, lag_days, active)
  select p_demo, (v_map ->> l.from_task::text)::uuid, (v_map ->> l.to_task::text)::uuid, l.link_type, l.lag_days, l.active
  from public.ph_plan_links l where l.project_id = p_source;
  insert into public.ph_plan_segments (task_id, seq, start_date, finish_date)
  select (v_map ->> sg.task_id::text)::uuid, sg.seq, sg.start_date, sg.finish_date
  from public.ph_plan_segments sg join public.ph_plan_tasks s on s.task_id = sg.task_id and s.project_id = p_source;
  insert into public.ph_plan_baselines (project_id, taken_by, upload_id, tasks)
  select p_demo, auth.uid(), b.upload_id,
    (select coalesce(jsonb_agg(e || jsonb_build_object('task_id', v_map ->> (e ->> 'task_id'))), '[]'::jsonb) from jsonb_array_elements(b.tasks) e)
  from public.ph_plan_baselines b where b.project_id = p_source and b.is_current;
  update public.project_tasks pt set planned_start = pl.start_date, planned_end = pl.finish_date, budget_hours = pl.allocated_hours
  from public.ph_plan_tasks pl where pl.project_id = p_demo and pt.id = pl.task_id;
  v_batch := nextval('public.ph_plan_batch_seq');
  insert into public.ph_plan_changes (batch_id, by, project_id, task_id, field, old, new, reason)
  values (v_batch, auth.uid(), p_demo, null, 'demo', null, jsonb_build_object('copy_of', p_source), 'seed');
  update public.ph_demo_projects set reset_at = now() where project_id = p_demo;
end $$;

-- A planner makes the demo a fresh copy of its source again.
create or replace function public.ph_demo_reset(p_project uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_src uuid;
begin
  if not private.ph_can('plan') then
    raise exception 'Hanya planner yang bisa mengulang proyek demo.' using errcode = '42501';
  end if;
  select source_project into v_src from public.ph_demo_projects where project_id = p_project;
  if v_src is null then
    raise exception 'Ini bukan proyek demo.' using errcode = '22023';
  end if;
  perform private.ph_demo_clone(p_project, v_src);
  return public.ph_plan_get(p_project);
end $$;

-- The explorer's answer with the demo projects added after the workbook's: each a copy of the row it mirrors, with the
-- demo's own plan per work type and nothing logged. Only for the explorer (the TV's answer is built without this).
create or replace function private.ph_with_demos(j jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare d record; src jsonb; types jsonb; e jsonb; pt record; n int := 0; out jsonb := coalesce(j -> 'projects', '[]'::jsonb);
begin
  if j is null or j -> 'projects' is null then return j; end if;
  for d in select dp.*, p.project_code, p.name as project_name from public.ph_demo_projects dp join public.projects p on p.id = dp.project_id
           where exists (select 1 from public.ph_plan_projects pp where pp.project_id = dp.project_id) order by dp.label loop
    select x into src from jsonb_array_elements(j -> 'projects') x where lower(x ->> 'name') = lower(d.mirror_sheet) limit 1;
    if src is null then continue; end if;
    n := n + 1;
    types := '[]'::jsonb;
    for e in select x from jsonb_array_elements(coalesce(src -> 'types', '[]'::jsonb)) x order by (x ->> 'slot')::int loop
      select * into pt from public.ph_plan_tasks t where t.project_id = d.project_id and t.type_slot = (e ->> 'slot')::int;
      types := types || jsonb_build_array(e || jsonb_build_object(
        'plan_start', pt.start_date, 'plan_finish', pt.finish_date, 'allocated', coalesce(pt.allocated_hours, 0),
        'actual', 0, 'remaining', coalesce(pt.allocated_hours, 0), 'pct_used', 0, 'progress', 0, 'earned', 0, 'idx', null,
        'eac', null, 'projection', null, 'prog_vs_hours', null, 'pic_last', null, 'n_pics', 0, 'man_days', 0,
        'first_log', null, 'last_log', null, 'actual_start', null, 'actual_finish', null, 'status', 'Belum mulai',
        'status_start', null, 'status_finish', null, 'quota_alert', null, 'remark', 'Proyek demo'));
    end loop;
    out := out || jsonb_build_array(src || jsonb_build_object(
      'slot', 900 + n, 'name', d.label, 'code', d.project_code, 'client', 'Uji coba', 'demo', true,
      'project_id', d.project_id, 'project_name', d.project_name,
      'health', 'Belum mulai', 'alarms', 0, 'n_kritis_alarms', 0, 'n_waspada_alarms', 0, 'alarm_list', '[]'::jsonb, 'alarm_text', null,
      'allocated', (select coalesce(sum(t.allocated_hours), 0) from public.ph_plan_tasks t where t.project_id = d.project_id),
      'actual', 0, 'pct_used', 0, 'progress', 0, 'earned', 0, 'idx', null, 'eac', null, 'projection', null,
      'n_done', 0, 'n_over', 0, 'n_kritis', 0, 'late', 0, 'bentrok', 0, 'prog_vs_hours', null,
      'plan_start', (select min(t.start_date) from public.ph_plan_tasks t where t.project_id = d.project_id),
      'plan_finish', (select max(t.finish_date) from public.ph_plan_tasks t where t.project_id = d.project_id),
      'pics', '[]'::jsonb, 'remarks', 'Proyek demo: salinan plan ' || d.mirror_sheet || ' untuk mencoba Rencana. Tidak tampil di TV.',
      'mgmt_note', null, 'types', types));
  end loop;
  return jsonb_set(j, '{projects}', out);
end $$;

create or replace function public.ph_explorer(p jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_upload bigint := private.ph_current();
  v_ref date;
begin
  if not private.ph_can('view') then
    raise exception 'Project Hours belum dibuka untuk badge Anda.' using errcode = '42501';
  end if;
  v_ref := coalesce(nullif(p ->> 'as_of', '')::date, private.ph_ref_date(v_upload));
  if v_ref < date '2020-01-01' or v_ref > date '2100-01-01' then
    raise exception 'Tanggal acuan tidak masuk akal.' using errcode = '22023';
  end if;
  return private.ph_with_demos(private.ph_build(v_upload, v_ref, 'explorer'));
end $$;

revoke all on function private.ph_demo_clone(uuid, uuid), private.ph_with_demos(jsonb) from public, anon, authenticated;
revoke all on function public.ph_demo_reset(uuid) from public, anon;
grant execute on function public.ph_demo_reset(uuid) to authenticated;

-- The demo the owner asked for: Paragon_Mixing Skid 10T (2260504), shown like the workbook's "Paragon". Made once; a
-- second run leaves it (and any changes made to it) as it is.
do $$
declare v_src uuid; v_demo uuid;
begin
  select id into v_src from public.projects where project_code = '2260504';
  if v_src is null or not exists (select 1 from public.ph_plan_projects where project_id = v_src) then return; end if;
  if exists (select 1 from public.projects where project_code = 'DEMO-2260504') then return; end if;
  insert into public.projects (project_code, name, description, is_active, created_by, company)
  select 'DEMO-2260504', 'DEMO Paragon Mixing Skid 10T (uji coba)', 'Proyek demo untuk mencoba Rencana; salinan plan 2260504. Tidak untuk log jam.',
    false, p.created_by, 'Uji coba'
  from public.projects p where p.id = v_src
  returning id into v_demo;
  insert into public.ph_demo_projects (project_id, source_project, mirror_sheet, label) values (v_demo, v_src, 'Paragon', 'DEMO Paragon');
  perform private.ph_demo_clone(v_demo, v_src);
end $$;

notify pgrst, 'reload schema';
