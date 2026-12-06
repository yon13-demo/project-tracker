-- TEST ONLY. v15: who does each work type (ph_plan_people) through ph_plan_apply / ph_plan_undo, and ph_team().
-- Runs after ph-v14.sql: Alpha is planned (version 3), the Automation people Ana, Budi S., Budi W. and Citra (Process) exist.
select set_config('tests.file', 'ph-v15', false);
create temp table v13 as select (select id from public.projects where project_code = '2250102') as pid;
grant select on v13 to authenticated, anon;
delete from public.ph_plan_people;

select tests.login('00000000-0000-0000-0000-000000000077');
select tests.eq('team: Automation people with Log Harian names', (select string_agg(e ->> 'name', ', ' order by o) from jsonb_array_elements(public.ph_team()) with ordinality x(e, o)
  where e ->> 'name' in ('Ana', 'Budi S.', 'Budi W.', 'Citra')), 'Ana, Budi S., Budi W.');
select tests.logout();
select tests.anon();
select tests.throws('anon: ph_team refused', $$select public.ph_team()$$, '42501');
select tests.logout();

select tests.login('00000000-0000-0000-0000-000000000002');
create temp table a1 as select public.ph_plan_apply((select pid from v13), tests.version(), jsonb_build_object('tasks', jsonb_build_array(
  jsonb_build_object('task_id', tests.task(5), 'people', jsonb_build_array('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b2')),
  jsonb_build_object('task_id', tests.task(6), 'people', jsonb_build_array('00000000-0000-0000-0000-0000000000b1'))))) as j;
select tests.logout();
select tests.eq('apply: people saved, returned by ph_plan_get', (select string_agg(format('%s:%s', t.type_slot, split_part(e ->> 'name', ' ', 1) || ' ' || split_part(e ->> 'name', ' ', 2)), ', ' order by t.type_slot, e ->> 'name')
  from a1, jsonb_array_elements(j -> 'people') e join public.ph_plan_tasks t on t.task_id = (e ->> 'task_id')::uuid), '5:Ana Putri, 5:Budi Wijaya, 6:Budi Santoso');
select tests.eq('apply: one batch, field people', (select string_agg(distinct field, ',') from public.ph_plan_changes where batch_id = (select max(batch_id) from public.ph_plan_changes)), 'people');

select tests.login('00000000-0000-0000-0000-000000000002');
select tests.eq('apply: the same people again changes nothing (version kept)', (select (public.ph_plan_apply((select pid from v13), tests.version(), jsonb_build_object('tasks', jsonb_build_array(
  jsonb_build_object('task_id', tests.task(6), 'people', jsonb_build_array('00000000-0000-0000-0000-0000000000b1'))))) #>> '{plan,version}')::int), tests.version());
select tests.throws('apply: a non-Automation person refused', format($$select public.ph_plan_apply((select pid from v13), %s, '{"tasks":[{"task_id":"%s","people":["00000000-0000-0000-0000-0000000000c1"]}]}')$$, tests.version(), tests.task(5)), '22023');
select public.ph_plan_apply((select pid from v13), tests.version(), jsonb_build_object('tasks', jsonb_build_array(
  jsonb_build_object('task_id', tests.task(5), 'people', jsonb_build_array('00000000-0000-0000-0000-0000000000b1')),
  jsonb_build_object('task_id', tests.task(6), 'people', '[]'::jsonb))));
select tests.logout();
select tests.eq('apply: replaced and cleared', (select string_agg(format('%s:%s', t.type_slot, pe.profile_id), ', ') from public.ph_plan_people pe join public.ph_plan_tasks t on t.task_id = pe.task_id),
  '5:00000000-0000-0000-0000-0000000000b1');
select tests.login('00000000-0000-0000-0000-000000000002');
select public.ph_plan_undo((select pid from v13), tests.version());
select tests.logout();
select tests.eq('undo: people back', (select string_agg(format('%s:%s', t.type_slot, pr.full_name), ', ' order by t.type_slot, pr.full_name) from public.ph_plan_people pe
  join public.ph_plan_tasks t on t.task_id = pe.task_id join public.profiles pr on pr.id = pe.profile_id), '5:Ana Putri, 5:Budi Wijaya, 6:Budi Santoso');
select tests.anon();
select tests.ok('tv: the save shows as a plan change with field people', (select bool_or(e -> 'fields' ? 'people')
  from jsonb_array_elements(public.ph_dashboard_tv() #> '{updates,plan_changes}') e));
select tests.logout();
