-- TEST ONLY. v22: split work types (segments) and availability (REWORK-PLAN I3).
-- Runs after ph-v21.sql. Project 2260801 (ph-v20), planner = badge 2, viewer = badge 77, Automation: Ana (a1), Budi S. (b1),
-- Budi W. (b2); Citra (c1) is Process.
select set_config('tests.file', 'ph-v22', false);
create temp table hk as select (select id from public.projects where project_code = '2260801') as pid;
grant select on hk to authenticated, anon;
create function tests.apply22(p jsonb) returns jsonb language plpgsql as $$
begin return public.ph_plan_apply((select pid from hk), tests.hk_version(), p); end $$;
grant execute on function tests.apply22(jsonb) to authenticated;
create function tests.seg_count() returns bigint language sql security definer as $$
  select count(*) from public.ph_plan_segments where task_id = tests.hk_task(4) $$;
grant execute on function tests.seg_count() to authenticated;

-- ── split ──
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('parts overlapping', format($$select tests.apply22(jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', %L,
  'segments', '[{"start":"2026-10-15","finish":"2026-10-30"},{"start":"2026-10-28","finish":"2026-12-11"}]'::jsonb))))$$, tests.hk_task(4)), '22023');
select tests.throws('a part finishing before it starts', format($$select tests.apply22(jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', %L,
  'segments', '[{"start":"2026-10-15","finish":"2026-10-10"},{"start":"2026-11-16","finish":"2026-12-11"}]'::jsonb))))$$, tests.hk_task(4)), '22023');
create temp table s1 as select tests.apply22(jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', tests.hk_task(4),
  'segments', '[{"start":"2026-11-16","finish":"2026-12-11"},{"start":"2026-10-15","finish":"2026-10-30"}]'::jsonb)))) as j;
select tests.logout();
select tests.eq('split: two parts, in date order', (select string_agg(format('%s..%s', start_date, finish_date), ' ' order by seq) from public.ph_plan_segments where task_id = tests.hk_task(4)),
  '2026-10-15..2026-10-30 2026-11-16..2026-12-11');
-- 15–30 Oct = 12 working days, 16 Nov – 11 Dec = 20
select tests.eq('split: envelope = first start .. last finish; duration = the parts'' working days only',
  (select format('%s %s %s', start_date, finish_date, duration_days) from public.ph_plan_tasks where task_id = tests.hk_task(4)), '2026-10-15 2026-12-11 32');
select tests.ok('split: one change "segments" in the batch', (select count(*) = 1 from public.ph_plan_changes where task_id = tests.hk_task(4) and field = 'segments' and reason = 'edit'));
select tests.eq('plan_get: the parts per type', (select jsonb_array_length(e -> 'segments') from s1, jsonb_array_elements(j -> 'tasks') e where (e ->> 'task_id')::uuid = tests.hk_task(4)), 2);

-- ── undo puts it back as one bar ──
select tests.login('00000000-0000-0000-0000-000000000002');
create temp table u1 as select public.ph_plan_undo((select pid from hk), tests.hk_version()) as j;
select tests.logout();
select tests.eq('undo: no parts', tests.seg_count(), 0::bigint);
select tests.eq('undo: the old envelope and duration', (select format('%s %s', start_date, finish_date) from public.ph_plan_tasks where task_id = tests.hk_task(4)), '2026-10-15 2026-12-11');

-- ── split again, then undo a move of the split type: the parts come back ──
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.apply22(jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', tests.hk_task(4),
  'segments', '[{"start":"2026-10-15","finish":"2026-10-30"},{"start":"2026-11-16","finish":"2026-12-11"}]'::jsonb))));
select tests.apply22(jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', tests.hk_task(4), 'start', '2026-10-22', 'finish', '2026-12-18',
  'segments', '[{"start":"2026-10-22","finish":"2026-11-06"},{"start":"2026-11-23","finish":"2026-12-18"}]'::jsonb))));
select public.ph_plan_undo((select pid from hk), tests.hk_version());
select tests.logout();
select tests.eq('undo of a moved split type: the parts where they were', (select string_agg(format('%s..%s', start_date, finish_date), ' ' order by seq) from public.ph_plan_segments where task_id = tests.hk_task(4)),
  '2026-10-15..2026-10-30 2026-11-16..2026-12-11');

-- ── one part = not split; dates without parts = one bar again ──
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.apply22(jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', tests.hk_task(4), 'start', '2026-10-15', 'finish', '2026-12-14'))));
select tests.logout();
select tests.eq('dates without the parts (as an MS Project sync sends them): one bar again', tests.seg_count(), 0::bigint);
select tests.eq('… with the duration of the whole bar', (select duration_days from public.ph_plan_tasks where task_id = tests.hk_task(4)), 43);
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.apply22(jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', tests.hk_task(4),
  'segments', '[{"start":"2026-10-15","finish":"2026-12-14"}]'::jsonb))));
select tests.logout();
select tests.eq('a single part is not a split', tests.seg_count(), 0::bigint);
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.throws('viewer: cannot split', format($$select public.ph_plan_apply(%L, %s, jsonb_build_object('tasks', jsonb_build_array(jsonb_build_object('task_id', %L,
  'segments', '[{"start":"2026-10-15","finish":"2026-10-30"},{"start":"2026-11-16","finish":"2026-12-11"}]'::jsonb))))$$, (select pid from hk), tests.hk_version(), tests.hk_task(4)), '42501');
select tests.logout();

-- ── availability ──
insert into public.work_logs (user_id, log_date, project_id, hours, is_leave) values
  ('00000000-0000-0000-0000-0000000000a1', '2026-12-21', null, null, true),
  ('00000000-0000-0000-0000-0000000000a1', '2026-12-22', null, null, true),
  ('00000000-0000-0000-0000-0000000000c1', '2026-12-21', null, null, true);   -- Process: not on the team
insert into public.attendance_days (user_id, work_date, leave_type) values
  ('00000000-0000-0000-0000-0000000000b1', '2026-12-21', 'Sakit'),
  ('00000000-0000-0000-0000-0000000000a1', '2026-12-22', 'Cuti tahunan');   -- same day as Ana's Log Harian leave: one day
insert into public.ph_leave (profile_id, day, leave_type, half_day) values ('00000000-0000-0000-0000-0000000000b2', '2026-12-23', 'Cuti', true);

select tests.login('00000000-0000-0000-0000-000000000002');
create temp table av1 as select public.ph_availability('2026-12-15', '2026-12-31') as j;
select tests.logout();
select tests.eq('planner: names level', (select j ->> 'level' from av1), 'names');
select tests.eq('planner: who and which days, each day once, half days from ph_leave',
  (select string_agg(format('%s:%s', pr.full_name, (select string_agg(format('%s%s', d ->> 'day', case when (d ->> 'half')::boolean then '½' else '' end), ',') from jsonb_array_elements(p -> 'days') d)), ' | ' order by pr.full_name)
   from av1, jsonb_array_elements(j -> 'people') p join public.profiles pr on pr.id = (p ->> 'id')::uuid),
  'Ana Putri:2026-12-21,2026-12-22 | Budi Santoso:2026-12-21 | Budi Wijaya:2026-12-23½');
select tests.ok('planner: never the kind of leave', (select position('Sakit' in j::text) = 0 and position('Cuti' in j::text) = 0 from av1));
select tests.login('00000000-0000-0000-0000-000000000077');
create temp table av2 as select public.ph_availability('2026-12-15', '2026-12-31') as j;
select tests.logout();
select tests.eq('viewer: counts per day only, no names or ids', (select format('%s %s', j ->> 'level', j -> 'counts') from av2),
  'counts [{"n": 2, "day": "2026-12-21"}, {"n": 1, "day": "2026-12-22"}, {"n": 1, "day": "2026-12-23"}]');
select tests.ok('viewer: no person in the answer', (select not (j ? 'people') and position('0000000000a1' in j::text) = 0 from av2));
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.throws('a range over 400 days', $$select public.ph_availability('2026-01-01', '2027-12-31')$$, '22023');
select tests.logout();
select tests.anon();
select tests.throws('anon: availability refused', $$select public.ph_availability('2026-12-01', '2026-12-31')$$, '42501');
select tests.logout();
