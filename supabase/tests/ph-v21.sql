-- TEST ONLY. v21: Weave's holidays in the Project Hours calendar, health signals, the S-curve (REWORK-PLAN I2).
-- Runs after ph-v20.sql (uses its project 2260801 and planner badge 2; viewer = badge 77).
select set_config('tests.file', 'ph-v21', false);
-- ph-v20's temp table is gone in this new session: tests.hk_task() reads it.
create temp table hk as select (select id from public.projects where project_code = '2260801') as pid;
grant select on hk to authenticated, anon;

-- ── the calendar ──
delete from public.ph_calendar_holidays;
insert into public.holidays (day, name, cuti_bersama) values ('2026-12-24', 'Cuti Bersama Natal', true), ('2026-12-25', 'Hari Raya Natal', false);
insert into public.ph_calendar_holidays (day, name) values ('2026-12-31', 'Tutup buku');
select tests.eq('workdays: Weave holidays are days off, cuti bersama too by default', private.ph_workdays('2026-12-21', '2026-12-27', 5), 3);
select tests.eq('workdays: Project Hours'' own holiday table still counts', private.ph_workdays('2026-12-28', '2027-01-01', 5), 4);
update public.admin_settings set value = 'true' where key = 'cuti_bersama_workday';
select tests.eq('workdays: cuti bersama as workdays when the admin says so', private.ph_workdays('2026-12-21', '2026-12-27', 5), 4);
update public.admin_settings set value = 'false' where key = 'cuti_bersama_workday';

select tests.login('00000000-0000-0000-0000-000000000077');
select tests.eq('calendar: both sources, by day', (select string_agg(e ->> 'day', ',' order by e ->> 'day')
  from jsonb_array_elements(public.ph_calendar('2026-12-01', '2026-12-31') -> 'holidays') e), '2026-12-24,2026-12-25,2026-12-31');
select tests.eq('calendar: cuti bersama flagged', (select e ->> 'cuti_bersama' from jsonb_array_elements(public.ph_calendar('2026-12-01', '2026-12-31') -> 'holidays') e
  where e ->> 'day' = '2026-12-24'), 'true');
select tests.logout();
update public.admin_settings set value = 'true' where key = 'cuti_bersama_workday';
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.eq('calendar: cuti bersama left out when they are workdays', (select string_agg(e ->> 'day', ',' order by e ->> 'day')
  from jsonb_array_elements(public.ph_calendar('2026-12-01', '2026-12-31') -> 'holidays') e), '2026-12-25,2026-12-31');
select tests.logout();
update public.admin_settings set value = 'false' where key = 'cuti_bersama_workday';
select tests.anon();
select tests.throws('anon: calendar refused', $$select public.ph_calendar('2026-12-01', '2026-12-31')$$, '42501');
select tests.logout();
delete from public.ph_calendar_holidays;
delete from public.holidays;

-- ── health signals ──
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.throws('viewer: no signals', format($$select public.ph_plan_signal_set(%L, 'blocker', 'x')$$, tests.hk_task(4)), '42501');
select tests.logout();
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('unknown kind', format($$select public.ph_plan_signal_set(%L, 'cuaca', '')$$, tests.hk_task(4)), '22023');
select tests.throws('a task without a plan', $$select public.ph_plan_signal_set(gen_random_uuid(), 'blocker', '')$$, 'P0002');
create temp table sg1 as select public.ph_plan_signal_set(tests.hk_task(4), 'blocker', '  Panel belum datang  ') as j;
create temp table sg2 as select public.ph_plan_signal_set(tests.hk_task(4), 'blocker', 'Panel datang Senin') as j;
create temp table sg3 as select public.ph_plan_signal_set(tests.hk_task(4), 'menunggu_klien', '') as j;
select tests.logout();
select tests.eq('set: returned with the plan, note trimmed', (select s ->> 'note' from sg1, jsonb_array_elements(j -> 'signals') s), 'Panel belum datang');
select tests.eq('set again: still one open blocker, note re-worded', (select string_agg(format('%s:%s', s ->> 'kind', s ->> 'note'), ', ' order by s ->> 'kind')
  from sg3, jsonb_array_elements(j -> 'signals') s), 'blocker:Panel datang Senin, menunggu_klien:');
select tests.eq('set: who set it', (select s ->> 'set_by' from sg2, jsonb_array_elements(j -> 'signals') s), 'Uploader Dua');
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.eq('project page: the open kinds', (select e -> 'signals' from jsonb_array_elements(public.ph_project('2260801') -> 'tasks') e
  where (e ->> 'id')::uuid = tests.hk_task(4)), '["blocker", "menunggu_klien"]'::jsonb);
select tests.logout();
select tests.login('00000000-0000-0000-0000-000000000002');
create temp table sc1 as select public.ph_plan_signal_clear((select (s ->> 'id')::bigint from sg3, jsonb_array_elements(j -> 'signals') s where s ->> 'kind' = 'blocker')) as j;
select tests.throws('clear twice', format($$select public.ph_plan_signal_clear(%s)$$, (select (s ->> 'id')::bigint from sg3, jsonb_array_elements(j -> 'signals') s where s ->> 'kind' = 'blocker')), 'P0002');
select tests.logout();
select tests.eq('clear: only the other one stays open', (select string_agg(s ->> 'kind', ',') from sc1, jsonb_array_elements(j -> 'signals') s), 'menunggu_klien');
select tests.ok('clear: kept with who and when', (select cleared_by is not null and cleared_at is not null from public.ph_plan_signals where kind = 'blocker' and task_id = tests.hk_task(4)));

-- ── the S-curve ──
insert into public.projects (project_code, name, company) values ('2260901', 'Curve test', 'PT. Test');
create temp table cv as select (select id from public.projects where project_code = '2260901') as pid;
grant select on cv to authenticated, anon;
insert into public.project_tasks (project_id, discipline, name, sort_order, budget_hours, planned_start) values
  ((select pid from cv), 'electrical_automation', 'Panel', 1, 40, null),
  ((select pid from cv), 'electrical_automation', 'PLC', 5, 60, '2026-10-05'),
  ((select pid from cv), 'process', 'P&ID', 1, 30, '2026-09-01');
insert into public.project_tasks (project_id, parent_id, discipline, name, sort_order)
  values ((select pid from cv), (select id from public.project_tasks where name = 'Panel' and project_id = (select pid from cv)), 'electrical_automation', 'Panel sub', 1);
create function tests.cv_task(p_name text) returns uuid language sql security definer as $$
  select id from public.project_tasks where project_id = (select pid from cv) and name = p_name $$;
insert into public.work_logs (user_id, log_date, project_id, hours, tasks) values
  -- a sub-task counts for its type
  ('00000000-0000-0000-0000-0000000000a1', '2026-10-06', (select pid from cv), 8, jsonb_build_array(jsonb_build_object('task_id', tests.cv_task('Panel sub'), 'hours', null))),
  -- the typed hours of another discipline's task are not Automation hours
  ('00000000-0000-0000-0000-0000000000a1', '2026-10-13', (select pid from cv), 8, jsonb_build_array(
    jsonb_build_object('task_id', tests.cv_task('PLC'), 'hours', 6), jsonb_build_object('task_id', tests.cv_task('P&ID'), 'hours', 2))),
  -- someone outside Automation
  ('00000000-0000-0000-0000-0000000000c1', '2026-10-13', (select pid from cv), 5, jsonb_build_array(jsonb_build_object('task_id', tests.cv_task('PLC'), 'hours', null)));
insert into public.task_progress_updates (task_id, user_id, log_date, to_progress, status) values
  (tests.cv_task('Panel'), '00000000-0000-0000-0000-0000000000a1', '2026-10-07', 0.5, 'approved'),
  (tests.cv_task('Panel'), '00000000-0000-0000-0000-0000000000a1', '2026-10-20', 1, 'approved'),
  (tests.cv_task('PLC'), '00000000-0000-0000-0000-0000000000a1', '2026-10-14', 0.5, 'pending');
select tests.login('00000000-0000-0000-0000-000000000077');
create temp table cr as select public.ph_curve((select pid from cv)) as j;
select tests.logout();
select tests.eq('curve: allocated = the Automation types', (select (j ->> 'alloc')::numeric from cr), 100::numeric);
select tests.eq('curve: weeks from the earliest plan start or log, cumulative', (select string_agg(format('%s %s/%s', w ->> 'week', w ->> 'logged', w ->> 'earned'), ', ' order by w ->> 'week')
  from cr, jsonb_array_elements(j -> 'weeks') w where (w ->> 'week')::date < '2026-10-26'),
  '2026-10-05 8.0/20.0, 2026-10-12 14.0/20.0, 2026-10-19 14.0/40.0');
select tests.eq('curve: runs to this week', (select (max((w ->> 'week')::date) + 6 >= (now() at time zone 'Asia/Jakarta')::date) from cr, jsonb_array_elements(j -> 'weeks') w), true);
select tests.eq('curve: last week = all logged, all earned', (select format('%s/%s', w ->> 'logged', w ->> 'earned') from cr, jsonb_array_elements(j -> 'weeks') w
  order by w ->> 'week' desc limit 1), '14.0/40.0');
insert into public.projects (project_code, name, company) values ('2260902', 'Empty', 'PT. Test');
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.eq('curve: a project with nothing has no weeks', (select jsonb_array_length(public.ph_curve((select id from public.projects where project_code = '2260902')) -> 'weeks')), 0);
select tests.logout();
select tests.anon();
select tests.throws('anon: curve refused', format($$select public.ph_curve(%L)$$, (select pid from cv)), '42501');
select tests.logout();
