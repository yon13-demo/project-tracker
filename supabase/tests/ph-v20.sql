-- TEST ONLY. v20: MS Project XML into a project's plan — ph_mpp_import, ph_mpp_latest, ph_mpp_sync (REWORK-PLAN C2 + H4).
-- Runs after ph-v19.sql. Planner = badge 2 (can_plan since v12), viewer = badge 77. Automation: Ana (a1), Budi S. (b1),
-- Budi W. (b2); Citra (c1) is Process. 2260801 is a new Weave project without a plan.
select set_config('tests.file', 'ph-v20', false);
insert into public.projects (project_code, name, company) values ('2260801', 'Henkel_ Ims ts ap small mixer', 'PT. Henkel Indonesia');
create temp table hk as select (select id from public.projects where project_code = '2260801') as pid;
grant select on hk to authenticated, anon;
create function tests.hk_task(p_slot int) returns uuid language sql security definer as $$
  select task_id from public.ph_plan_tasks where project_id = (select pid from hk) and type_slot = p_slot $$;
create function tests.hk_version() returns int language sql security definer as $$
  select version from public.ph_plan_projects where project_id = (select pid from hk) $$;
grant execute on function tests.hk_task(int), tests.hk_version() to authenticated;

create temp table r0 as select jsonb_build_object('file_name', 'Automation Master Schedule_R0.xml', 'revision', 'R0', 'root_name', '2260801_Henkel_ Ims ts ap small mixer',
  'types', jsonb_build_array(
    jsonb_build_object('slot', 1, 'start', '2026-09-01', 'finish', '2026-09-23', 'hours', 40, 'people', jsonb_build_array('00000000-0000-0000-0000-0000000000a1'), 'tasks', jsonb_build_array(jsonb_build_object('uid', 10, 'name', 'Panel'))),
    jsonb_build_object('slot', 2, 'start', '2026-09-24', 'finish', '2026-10-14', 'hours', 40, 'people', '[]'::jsonb, 'tasks', jsonb_build_array(jsonb_build_object('uid', 11, 'name', 'IO'))),
    jsonb_build_object('slot', 4, 'start', '2026-10-15', 'finish', '2026-12-11', 'hours', 80, 'people', jsonb_build_array('00000000-0000-0000-0000-0000000000b1'), 'tasks', jsonb_build_array(jsonb_build_object('uid', 12, 'name', 'FA')))),
  'links', jsonb_build_array(jsonb_build_object('from', 1, 'to', 2, 'type', 'FS', 'lag', 0), jsonb_build_object('from', 2, 'to', 4, 'type', 'SS', 'lag', 2)),
  'baseline', jsonb_build_array(jsonb_build_object('slot', 1, 'start', '2026-09-01', 'finish', '2026-09-20', 'hours', 40))) as p;
grant select on r0 to authenticated, anon;

-- ── who may import ──
select tests.anon();
select tests.throws('anon: import refused', $$select public.ph_mpp_import((select pid from hk), (select p from r0))$$, '42501');
select tests.logout();
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.throws('viewer: import refused', $$select public.ph_mpp_import((select pid from hk), (select p from r0))$$, '42501');
select tests.logout();

-- ── what is refused ──
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('a Process person as PIC', $$select public.ph_mpp_import((select pid from hk), jsonb_set((select p from r0), '{types,0,people}', '["00000000-0000-0000-0000-0000000000c1"]'))$$, '22023');
select tests.throws('a type twice', $$select public.ph_mpp_import((select pid from hk), jsonb_set((select p from r0), '{types,1,slot}', '1'))$$, '22023');
select tests.throws('finish before start', $$select public.ph_mpp_import((select pid from hk), jsonb_set((select p from r0), '{types,0,finish}', '"2026-08-01"'))$$, '22023');
select tests.throws('links in a loop', $$select public.ph_mpp_import((select pid from hk), jsonb_set((select p from r0), '{links}', '[{"from":1,"to":2},{"from":2,"to":1}]'))$$, '22023');
select tests.logout();
select tests.eq('nothing written by the refused imports', (select count(*) from public.ph_mpp_imports), 0::bigint);

-- ── the first import creates the plan ──
select tests.login('00000000-0000-0000-0000-000000000002');
create temp table i1 as select public.ph_mpp_import((select pid from hk), (select p from r0)) as j;
select tests.logout();
select tests.eq('first import: seeded', (select j ->> 'outcome' from i1), 'seeded');
select tests.eq('plan: the 8 types', (select count(*) from public.ph_plan_tasks where project_id = (select pid from hk)), 8::bigint);
select tests.eq('plan: type 1 from the file', (select format('%s %s %s', start_date, finish_date, allocated_hours) from public.ph_plan_tasks where task_id = tests.hk_task(1)), '2026-09-01 2026-09-23 40.0');
select tests.eq('plan: a type not in the file has no dates and 0 h', (select format('%s %s', coalesce(start_date::text, '-'), allocated_hours) from public.ph_plan_tasks where task_id = tests.hk_task(5)), '- 0.0');
select tests.eq('plan: PICs from the file', (select string_agg(format('%s:%s', t.type_slot, pr.full_name), ', ' order by t.type_slot) from public.ph_plan_people pe join public.ph_plan_tasks t on t.task_id = pe.task_id join public.profiles pr on pr.id = pe.profile_id where t.project_id = (select pid from hk)),
  '1:Ana Putri, 4:Budi Santoso');
select tests.eq('plan: the file''s links', (select string_agg(format('%s>%s %s%s', f.type_slot, t.type_slot, l.link_type, l.lag_days), ', ' order by t.type_slot) from public.ph_plan_links l join public.ph_plan_tasks f on f.task_id = l.from_task join public.ph_plan_tasks t on t.task_id = l.to_task where l.project_id = (select pid from hk)),
  '1>2 FS0, 2>4 SS2');
select tests.eq('baseline R0: Baseline 0 where the file has it, else the plan', (select string_agg(format('%s:%s', e ->> 'type_slot', e ->> 'finish'), ', ' order by (e ->> 'type_slot')::int)
  from public.ph_plan_baselines b, jsonb_array_elements(b.tasks) e where b.project_id = (select pid from hk) and b.is_current and (e ->> 'type_slot')::int in (1, 2)), '1:2026-09-20, 2:2026-10-14');
select tests.eq('mirror: project_tasks carry the plan', (select planned_end from public.project_tasks where id = tests.hk_task(4)), date '2026-12-11');
select tests.eq('changes: 8 seed rows from the file', (select count(*) from public.ph_plan_changes where project_id = (select pid from hk) and reason = 'seed' and new ->> 'source' = 'mpp'), 8::bigint);

-- ── a later file is only a proposal ──
create temp table r1 as select jsonb_set(jsonb_set(jsonb_set((select p from r0), '{file_name}', '"Automation Master Schedule_R1.xml"'), '{revision}', '"R1"'),
  '{types,1}', jsonb_build_object('slot', 2, 'start', '2026-10-01', 'finish', '2026-10-28', 'hours', 56, 'people', jsonb_build_array('00000000-0000-0000-0000-0000000000b2'), 'tasks', jsonb_build_array(jsonb_build_object('uid', 11, 'name', 'IO')))) as p;
grant select on r1 to authenticated;
select tests.login('00000000-0000-0000-0000-000000000002');
create temp table i2 as select public.ph_mpp_import((select pid from hk), (select p from r1)) as j;
select tests.logout();
select tests.eq('second import: a proposal', (select j ->> 'outcome' from i2), 'proposal');
select tests.eq('proposal: the plan is untouched', (select format('%s %s', finish_date, allocated_hours) from public.ph_plan_tasks where task_id = tests.hk_task(2)), '2026-10-14 40.0');

select tests.login('00000000-0000-0000-0000-000000000077');
select tests.eq('latest: the proposal, for viewers', (select public.ph_mpp_latest('2260801') ->> 'revision'), 'R1');
select tests.logout();
select tests.anon();
select tests.throws('anon: latest refused', $$select public.ph_mpp_latest('2260801')$$, '42501');
select tests.logout();

-- ── taking rows over ──
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('sync: an old plan version', format($$select public.ph_mpp_sync((select pid from hk), %s, %s, array[2])$$, tests.hk_version() - 1, (select j ->> 'import_id' from i2)), '40001');
select tests.throws('sync: an older import', format($$select public.ph_mpp_sync((select pid from hk), %s, %s, array[2])$$, tests.hk_version(), (select j ->> 'import_id' from i1)), '40001');
select tests.throws('sync: a type the file does not have', format($$select public.ph_mpp_sync((select pid from hk), %s, %s, array[6])$$, tests.hk_version(), (select j ->> 'import_id' from i2)), '22023');
create temp table v_before as select tests.hk_version() as v;
create temp table s1 as select public.ph_mpp_sync((select pid from hk), tests.hk_version(), (select (j ->> 'import_id')::bigint from i2), array[2]) as j;
select tests.logout();
select tests.eq('sync: type 2 taken over', (select format('%s %s %s', start_date, finish_date, allocated_hours) from public.ph_plan_tasks where task_id = tests.hk_task(2)), '2026-10-01 2026-10-28 56.0');
select tests.eq('sync: its PIC too', (select string_agg(pr.full_name, ',') from public.ph_plan_people pe join public.profiles pr on pr.id = pe.profile_id where pe.task_id = tests.hk_task(2)), 'Budi Wijaya');
select tests.eq('sync: type 1 left alone', (select finish_date from public.ph_plan_tasks where task_id = tests.hk_task(1)), date '2026-09-23');
select tests.ok('sync: changes with reason mpp_sync, one batch', (select count(*) > 0 and count(distinct batch_id) = 1 from public.ph_plan_changes where project_id = (select pid from hk) and reason = 'mpp_sync'));
select tests.ok('sync: version bumped', (select tests.hk_version() > v from v_before));
select tests.eq('sync: a new current baseline with the new dates', (select e ->> 'finish' from public.ph_plan_baselines b, jsonb_array_elements(b.tasks) e
  where b.project_id = (select pid from hk) and b.is_current and (e ->> 'type_slot')::int = 2), '2026-10-28');
select tests.eq('sync: one current baseline only', (select count(*) from public.ph_plan_baselines where project_id = (select pid from hk) and is_current), 1::bigint);
select tests.eq('sync: recorded on the import', (select jsonb_array_length(synced) from public.ph_mpp_imports where id = (select (j ->> 'import_id')::bigint from i2)), 1);

select tests.login('00000000-0000-0000-0000-000000000077');
select tests.ok('page: the synced plan shows, with its mpp_sync change', (select (select e ->> 'plan_finish' from jsonb_array_elements(j -> 'tasks') e where e ->> 'type_slot' = '2') = '2026-10-28'
  and exists (select 1 from jsonb_array_elements(j -> 'changes') c where c ->> 'reason' = 'mpp_sync') from (select public.ph_project('2260801') j) x));
select tests.logout();
