-- TEST ONLY. v13: actual hours from Weave's worklog, the plan feeding the numbers, saving / undoing the plan.
select set_config('tests.file', 'ph-v13', false);

-- Start clean: Alpha (workbook) linked to 2250102, a fresh plan seeded from an upload with links 1→2 FS, 2→3 FS+2, 3→4 SS.
delete from public.ph_plan_projects;
delete from public.ph_calendar_holidays;
select tests.login('00000000-0000-0000-0000-000000000002');
create temp table v13up as select public.ph_upload(tests.with_map(tests.mini_payload(), tests.plan_rows())) as r;
select tests.logout();
create temp table v13 as select (select id from public.projects where project_code = '2250102') as pid;
create function tests.task(p_slot int) returns uuid language sql security definer as $$
  select task_id from public.ph_plan_tasks where project_id = (select pid from v13) and type_slot = p_slot
$$;
grant execute on function tests.task(int) to authenticated;
create function tests.version() returns int language sql security definer as $$ select version from public.ph_plan_projects where project_id = (select pid from v13) $$;
grant execute on function tests.version() to authenticated;
grant select on v13 to authenticated, anon;
select tests.ok('setup: Alpha planned, 3 links', (select count(*) from public.ph_plan_links) = 3 and (select count(*) from public.ph_plan_tasks) = 8);

-- ── Weave's worklog as Log Harian rows ──
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'ana@test.local'), ('00000000-0000-0000-0000-0000000000b1', 'budi.s@test.local'),
  ('00000000-0000-0000-0000-0000000000b2', 'budi.w@test.local'), ('00000000-0000-0000-0000-0000000000c1', 'citra@test.local');
insert into public.profiles (id, full_name, division) values
  ('00000000-0000-0000-0000-0000000000a1', 'Ana Putri', 'Automation'), ('00000000-0000-0000-0000-0000000000b1', 'Budi Santoso', 'automation '),
  ('00000000-0000-0000-0000-0000000000b2', 'Budi Wijaya', 'Automation'), ('00000000-0000-0000-0000-0000000000c1', 'Citra Dewi', 'Process');
insert into public.project_tasks (project_id, parent_id, discipline, name, sort_order)
  values ((select pid from v13), tests.task(5), 'electrical_automation', 'PLC sub-step', 1);
insert into public.work_logs (user_id, log_date, project_id, hours, description, tasks) values
  -- one task without hours: the whole line
  ('00000000-0000-0000-0000-0000000000a1', '2026-11-02', (select pid from v13), 8, 'wiring', jsonb_build_array(jsonb_build_object('task_id', tests.task(1), 'hours', null))),
  -- typed hours kept, the rest shared by the two without hours
  ('00000000-0000-0000-0000-0000000000a1', '2026-11-03', (select pid from v13), 7, null, jsonb_build_array(
    jsonb_build_object('task_id', tests.task(1), 'hours', 2), jsonb_build_object('task_id', tests.task(2), 'hours', null),
    jsonb_build_object('task_id', tests.task(3), 'hours', null))),
  -- every task typed: the leftover 4 h has no work type and is left out
  ('00000000-0000-0000-0000-0000000000b1', '2026-11-03', (select pid from v13), 7, null, jsonb_build_array(jsonb_build_object('task_id', tests.task(1), 'hours', 3))),
  -- a sub-task counts for its top-level type (PLC Programming = type 5)
  ('00000000-0000-0000-0000-0000000000b2', '2026-11-04', (select pid from v13), 6, null,
    jsonb_build_array(jsonb_build_object('task_id', (select id from public.project_tasks where name = 'PLC sub-step'), 'hours', null))),
  -- left out: no task, another division, a leave day, another category, a project not in the workbook
  ('00000000-0000-0000-0000-0000000000b1', '2026-11-05', (select pid from v13), 5, null, '[]'),
  ('00000000-0000-0000-0000-0000000000c1', '2026-11-05', (select pid from v13), 5, null, jsonb_build_array(jsonb_build_object('task_id', tests.task(1), 'hours', null))),
  ('00000000-0000-0000-0000-0000000000a1', '2026-11-06', null, null, null, '[]');
update public.work_logs set is_leave = true where log_date = '2026-11-06';
insert into public.work_logs (user_id, log_date, project_id, hours, category, tasks) values
  ('00000000-0000-0000-0000-0000000000a1', '2026-11-07', (select pid from v13), 3, 'training', jsonb_build_array(jsonb_build_object('task_id', tests.task(1), 'hours', null))),
  ('00000000-0000-0000-0000-0000000000a1', '2026-11-07', (select id from public.projects where project_code = '2250101'), 3, 'project', '[]');
insert into public.task_progress_updates (task_id, user_id, log_date, to_progress, status) values
  (tests.task(2), '00000000-0000-0000-0000-0000000000a1', '2026-11-03', 1, 'approved'),
  (tests.task(3), '00000000-0000-0000-0000-0000000000a1', '2026-11-03', 0.5, 'pending'),
  (tests.task(4), '00000000-0000-0000-0000-0000000000b1', '2026-11-09', 0.2, 'approved');   -- no line that day: a 0-hour row

create temp table wl as select * from private.ph_weave_log((select (r ->> 'upload_id')::bigint from v13up));
select tests.eq('weave log: rows as the Log Harian export makes them',
  (select string_agg(format('%s %s %s %s %s %s', work_date, project, work_type, pic, hours_entered, coalesce(progress::text, '-') || case when done then ' Ya' else '' end), ' | ' order by row_no) from wl),
  '2026-11-02 Alpha T1 Ana 8.00 - | 2026-11-03 Alpha T1 Ana 2.00 - | 2026-11-03 Alpha T2 Ana 2.50 1.00 Ya | 2026-11-03 Alpha T3 Ana 2.50 - | '
  || '2026-11-03 Alpha T1 Budi S. 3.00 - | 2026-11-04 Alpha T5 Budi W. 6.00 - | 2026-11-09 Alpha T4 Budi S. 0 0.20');
select tests.eq('weave log: row numbers start at 6, like the sheet', (select min(row_no) from wl), 6);

-- The numbers: source 'upload' (the helpers' setting) reads the workbook's 2 log rows; 'weave' reads Weave.
select tests.eq('source upload: T1 actual from the workbook log (8 + 4)', (select actual from private.ph_calc_types((select (r ->> 'upload_id')::bigint from v13up), '2026-11-30') where project_slot = 1 and type_slot = 1), 12::numeric);
update public.ph_config set log_source = 'weave';
create temp table ty as select * from private.ph_calc_types((select (r ->> 'upload_id')::bigint from v13up), '2026-11-30') where project_slot = 1;
select tests.eq('source weave: actual per type', (select string_agg(type_slot || '=' || actual, ' ' order by type_slot) from ty where actual > 0),
  '1=13.00 2=2.50 3=2.50 5=6.00');
select tests.eq('source weave: T2 Selesai from the approved step, T4 progress 20% without hours',
  (select string_agg(type_slot || ' ' || status || ' ' || progress, ' | ' order by type_slot) from ty where type_slot in (2, 4)),
  '2 Selesai 1 | 4 Belum Mulai 0.20');
select tests.eq('source weave: project actual = the Weave hours', (select actual from private.ph_calc_projects((select (r ->> 'upload_id')::bigint from v13up), '2026-11-30') where slot = 1), 24.00::numeric);
select set_config('ph.workbook_only', 'on', false);
select tests.eq('workbook only: actual from the workbook log again', (select actual from private.ph_calc_projects((select (r ->> 'upload_id')::bigint from v13up), '2026-11-30') where slot = 1), 12::numeric);
select set_config('ph.workbook_only', '', false);

-- Who may switch it
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.ok('viewer: ph_log_source_get', (select j ->> 'source' = 'weave' and (j #>> '{weave,rows}')::int = 7 and (j #>> '{upload,rows}')::int = 2
  from (select public.ph_log_source_get() j) x));
select tests.throws('viewer: ph_log_source_set refused', $$select public.ph_log_source_set('upload')$$, '42501');
select tests.logout();
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.eq('uploader: switch to upload and back', (select public.ph_log_source_set('upload') ->> 'source') || '/' || (select public.ph_log_source_set('weave') ->> 'source'), 'upload/weave');
select tests.throws('uploader: unknown source', $$select public.ph_log_source_set('excel')$$, '22023');
select tests.logout();
select tests.anon();
select tests.throws('anon: ph_log_source_get', $$select public.ph_log_source_get()$$, '42501');
select tests.ok('anon: the TV numbers follow the source too (Weave hours)', (public.ph_dashboard_tv()::text ~ 'Alpha'));
select tests.logout();

-- ── Saving the plan ──
select tests.login('00000000-0000-0000-0000-000000000002');
create temp table s1 as select public.ph_plan_apply((select pid from v13), 1, jsonb_build_object(
  'tasks', jsonb_build_array(
    jsonb_build_object('task_id', tests.task(2), 'start', '2026-12-23', 'finish', '2027-01-05', 'constraint_type', 'snet', 'constraint_date', '2026-12-23'),
    jsonb_build_object('task_id', tests.task(5), 'allocated_hours', 50)),
  'links', jsonb_build_array(
    jsonb_build_object('from_task', tests.task(4), 'to_task', tests.task(5), 'type', 'FS', 'lag_days', 1),
    jsonb_build_object('from_task', tests.task(3), 'to_task', tests.task(4), 'remove', true)))) as j;
select tests.logout();
select tests.eq('apply: version 2', (select (j #>> '{plan,version}')::int from s1), 2);
select tests.eq('apply: dates, working-day duration (holiday-free Dec 23 – Jan 5 = 10), constraint',
  (select format('%s %s %s %s %s', start_date, finish_date, duration_days, constraint_type, constraint_date) from public.ph_plan_tasks where task_id = tests.task(2)),
  '2026-12-23 2027-01-05 10 snet 2026-12-23');
select tests.eq('apply: links', (select string_agg(format('%s>%s %s%s', f.type_slot, t.type_slot, l.link_type, l.lag_days), ' ' order by t.type_slot)
  from public.ph_plan_links l join public.ph_plan_tasks f on f.task_id = l.from_task join public.ph_plan_tasks t on t.task_id = l.to_task), '1>2 FS0 2>3 FS2 4>5 FS1');
select tests.eq('apply: one batch, 5 changes', (select format('%s/%s', count(distinct batch_id), count(*)) from public.ph_plan_changes where reason = 'edit'), '1/5');
select tests.eq('apply: project_tasks mirrors the plan', (select (planned_start, planned_end, budget_hours)::text from public.project_tasks where id = tests.task(5)),
  (select (start_date, finish_date, allocated_hours)::text from public.ph_plan_tasks where task_id = tests.task(5)));
select tests.eq('plan feeds the numbers: allocated hours and dates of the plan', (select format('%s %s %s', allocated, plan_start, plan_status)
  from private.ph_calc_types((select (r ->> 'upload_id')::bigint from v13up), '2026-11-30') where project_slot = 1 and type_slot = 2), '40.0 2026-12-23 Plan Weave');
select tests.eq('plan feeds the numbers: T5 allocated 50', (select allocated from private.ph_calc_types((select (r ->> 'upload_id')::bigint from v13up), '2026-11-30') where project_slot = 1 and type_slot = 5), 50.0::numeric);

select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('apply: stale version refused', $$select public.ph_plan_apply((select pid from v13), 1, '{"tasks":[]}')$$, '40001');
select tests.throws('apply: a loop is refused', format($$select public.ph_plan_apply((select pid from v13), 2, '{"links":[{"from_task":"%s","to_task":"%s","type":"FS"}]}')$$, tests.task(5), tests.task(4)), '22023');
select tests.throws('apply: finish before start refused', format($$select public.ph_plan_apply((select pid from v13), 2, '{"tasks":[{"task_id":"%s","start":"2027-02-01","finish":"2027-01-01"}]}')$$, tests.task(6)), '22023');
select tests.throws('apply: a task of another project refused', $$select public.ph_plan_apply((select pid from v13), 2, '{"tasks":[{"task_id":"00000000-0000-0000-0000-000000000000","start":"2027-02-01","finish":"2027-03-01"}]}')$$, '22023');
select tests.throws('apply: SNET without a date refused', format($$select public.ph_plan_apply((select pid from v13), 2, '{"tasks":[{"task_id":"%s","constraint_type":"snet","constraint_date":null}]}')$$, tests.task(6)), '22023');
select tests.eq('apply: nothing changed by the refused calls', tests.version(), 2);
select tests.eq('apply: an empty change keeps the version', (select (public.ph_plan_apply((select pid from v13), 2, '{"tasks":[]}') #>> '{plan,version}')::int), 2);
select tests.logout();
select tests.login('00000000-0000-0000-0000-0000000000aa');
select tests.throws('no badge: apply refused', $$select public.ph_plan_apply((select pid from v13), 2, '{}')$$, '42501');
select tests.logout();
update public.ph_access set can_plan = false where badge_number = '77';
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.throws('viewer: apply refused', $$select public.ph_plan_apply((select pid from v13), 2, '{}')$$, '42501');
select tests.throws('viewer: undo refused', $$select public.ph_plan_undo((select pid from v13), 2)$$, '42501');
select tests.logout();

-- ── Undo and baseline ──
select tests.login('00000000-0000-0000-0000-000000000002');
create temp table u1 as select public.ph_plan_undo((select pid from v13), 2) as j;
select tests.logout();
select tests.eq('undo: version 3', (select (j #>> '{plan,version}')::int from u1), 3);
select tests.eq('undo: dates and constraint back', (select format('%s %s %s %s', start_date, finish_date, duration_days, constraint_type) from public.ph_plan_tasks where task_id = tests.task(2)),
  '2026-12-21 2027-01-01 10 asap');
select tests.eq('undo: hours back', (select allocated_hours from public.ph_plan_tasks where task_id = tests.task(5)), 40.0::numeric);
select tests.eq('undo: links back', (select string_agg(format('%s>%s %s%s', f.type_slot, t.type_slot, l.link_type, l.lag_days), ' ' order by t.type_slot)
  from public.ph_plan_links l join public.ph_plan_tasks f on f.task_id = l.from_task join public.ph_plan_tasks t on t.task_id = l.to_task), '1>2 FS0 2>3 FS2 3>4 SS0');
select tests.eq('undo: the reverse batch names the batch it undid', (select count(distinct undo_of) from public.ph_plan_changes where reason = 'undo'), 1::bigint);
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('undo: nothing left to undo', $$select public.ph_plan_undo((select pid from v13), 3)$$, 'P0002');
create temp table b1 as select public.ph_plan_baseline_take((select pid from v13), 3) as j;
select tests.logout();
select tests.ok('baseline: a second baseline, current, 8 tasks', (select (j #>> '{baseline,count}')::int = 2 and jsonb_array_length(j #> '{baseline,tasks}') = 8 from b1));
select tests.eq('baseline: one current', (select count(*)::int from public.ph_plan_baselines where is_current), 1);

-- ── Calendar ──
insert into public.ph_calendar_holidays values ('2026-12-25', 'Natal'), ('2027-01-01', 'Tahun Baru');
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.eq('calendar: holidays in the window', (select jsonb_array_length(public.ph_calendar('2026-12-01', '2026-12-31') -> 'holidays')), 1);
select tests.logout();
select tests.anon();
select tests.throws('anon: ph_calendar', $$select public.ph_calendar('2026-12-01', '2026-12-31')$$, '42501');
select tests.throws('anon: ph_plan_apply', $$select public.ph_plan_apply('00000000-0000-0000-0000-000000000000', 1, '{}')$$, '42501');
select tests.logout();
update public.ph_config set log_source = 'upload';
