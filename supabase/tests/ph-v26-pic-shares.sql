-- TEST ONLY. v26: how a work type's hours are split between its PICs ("shares"), saved through ph_plan_apply and undone
-- by ph_plan_undo. Runs after ph-v25-demo-project.sql: Alpha's Weave project has a plan; Ana Putri and Budi Wijaya are
-- Automation people, Citra Dewi is not.
select set_config('tests.file', 'ph-v26-pic-shares', false);
create temp table sp as select (select lk.project_id from private.ph_link('Alpha') lk) as pid,
  (select t.task_id from public.ph_plan_tasks t where t.project_id = (select lk.project_id from private.ph_link('Alpha') lk) and t.type_slot = 1) as tid;
grant select on sp to authenticated, anon;
create or replace function pg_temp.ver() returns int language sql as $$ select (public.ph_plan_get((select pid from sp)) -> 'plan' ->> 'version')::int $$;
create or replace function pg_temp.split() returns text language sql as $$
  select string_agg(format('%s=%s', pr.full_name, coalesce(pe.share::text, '-')), ' ' order by pr.full_name)
  from public.ph_plan_people pe join public.profiles pr on pr.id = pe.profile_id where pe.task_id = (select tid from sp) $$;

select tests.login('00000000-0000-0000-0000-000000000002');
select public.ph_plan_apply((select pid from sp), pg_temp.ver(), jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', (select tid from sp),
  'people', jsonb_build_array('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000b2')))));
select tests.logout();
select tests.eq('two PICs, split equally (no share)', pg_temp.split(), 'Ana Putri=- Budi Wijaya=-');
select tests.login('00000000-0000-0000-0000-000000000002');
select public.ph_plan_apply((select pid from sp), pg_temp.ver(), jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', (select tid from sp),
  'shares', jsonb_build_object('00000000-0000-0000-0000-0000000000a1', 0.7)))));
select tests.logout();
select tests.eq('Ana 70%, Budi the rest', pg_temp.split(), 'Ana Putri=0.700 Budi Wijaya=-');
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('more than 100%', format($$select public.ph_plan_apply(%L, %s, %L)$$, (select pid from sp), pg_temp.ver(),
  jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', (select tid from sp),
  'shares', jsonb_build_object('00000000-0000-0000-0000-0000000000a1', 0.7, '00000000-0000-0000-0000-0000000000b2', 0.5))))), '22023');
select tests.throws('everyone set but not 100%', format($$select public.ph_plan_apply(%L, %s, %L)$$, (select pid from sp), pg_temp.ver(),
  jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', (select tid from sp),
  'shares', jsonb_build_object('00000000-0000-0000-0000-0000000000a1', 0.5, '00000000-0000-0000-0000-0000000000b2', 0.3))))), '22023');
select tests.throws('a share for someone not on the type', format($$select public.ph_plan_apply(%L, %s, %L)$$, (select pid from sp), pg_temp.ver(),
  jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', (select tid from sp),
  'shares', jsonb_build_object('00000000-0000-0000-0000-0000000000b1', 0.5))))), '22023');
select tests.throws('zero is not a share', format($$select public.ph_plan_apply(%L, %s, %L)$$, (select pid from sp), pg_temp.ver(),
  jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', (select tid from sp),
  'shares', jsonb_build_object('00000000-0000-0000-0000-0000000000a1', 0))))), '22023');
select public.ph_plan_apply((select pid from sp), pg_temp.ver(), jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', (select tid from sp),
  'shares', jsonb_build_object('00000000-0000-0000-0000-0000000000a1', 0.25, '00000000-0000-0000-0000-0000000000b2', 0.75)))));
select tests.logout();
select tests.eq('both set, 100%', pg_temp.split(), 'Ana Putri=0.250 Budi Wijaya=0.750');
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.eq('ph_plan_get returns the shares', (select string_agg(e ->> 'share', ',' order by e ->> 'share') from jsonb_array_elements(public.ph_plan_get((select pid from sp)) -> 'people') e
  where e ->> 'task_id' = (select tid from sp)::text), '0.250,0.750');
select public.ph_plan_undo((select pid from sp), pg_temp.ver());
select tests.logout();
select tests.eq('undo: the split before (70% / rest)', pg_temp.split(), 'Ana Putri=0.700 Budi Wijaya=-');
select tests.login('00000000-0000-0000-0000-000000000002');
select public.ph_plan_apply((select pid from sp), pg_temp.ver(), jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', (select tid from sp),
  'people', jsonb_build_array('00000000-0000-0000-0000-0000000000b2')))));
select tests.logout();
select tests.eq('a PIC removed: their share goes with them', pg_temp.split(), 'Budi Wijaya=-');
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.logout();
