-- TEST ONLY. v14: ph_dashboard_tv().updates — plan saves / undos / baselines and Weave hours, for the TV's slide 5.
-- Runs after ph-v13.sql: Alpha has one edit batch, its undo and a baseline taken by badge 2, all just now.
select set_config('tests.file', 'ph-v14', false);

create temp table v13 as select (select id from public.projects where project_code = '2250102') as pid;
grant select on v13 to authenticated, anon;
create temp table v14 as select (now() at time zone 'Asia/Jakarta')::date as today;
grant select on v14 to anon, authenticated;

-- Source upload: no Weave block, the plan changes still show.
select tests.anon();
create temp table tv1 as select public.ph_dashboard_tv() -> 'updates' as u;
select tests.logout();
select tests.eq('upload source: source upload, no weave block', (select (u ->> 'source') || '/' || coalesce(u ->> 'weave', 'null') from tv1), 'upload/null');
select tests.eq('plan changes: baseline, undo, edit — newest first',
  (select string_agg(e ->> 'kind', ' ' order by o) from tv1, jsonb_array_elements(u -> 'plan_changes') with ordinality x(e, o)), 'baseline undo edit');
select tests.eq('plan changes: the edit names project, sheet slot and who',
  (select format('%s %s %s', e ->> 'project', e ->> 'project_slot', e ->> 'by') from tv1, jsonb_array_elements(u -> 'plan_changes') e where e ->> 'kind' = 'edit'),
  (select format('Alpha 1 %s', split_part(full_name, ' ', 1)) from public.profiles where id = '00000000-0000-0000-0000-000000000002'));
select tests.eq('plan changes: the edit moved T2, dates before → after',
  (select string_agg(format('%s %s %s→%s %s', t ->> 'slot', t ->> 'name', t ->> 'old_start', t ->> 'new_start', t ->> 'new_finish'), ', ')
   from tv1, jsonb_array_elements(u -> 'plan_changes') e, jsonb_array_elements(e -> 'types') t where e ->> 'kind' = 'edit'),
  '2 T2 2026-12-21→2026-12-23 2027-01-05');
select tests.eq('plan changes: the edit touched 3 types (T2 dates, T5 hours and link, T4 link)',
  (select (e ->> 'n_types')::int from tv1, jsonb_array_elements(u -> 'plan_changes') e where e ->> 'kind' = 'edit'), 3);
select tests.eq('plan changes: fields of the edit', (select e -> 'fields' from tv1, jsonb_array_elements(u -> 'plan_changes') e where e ->> 'kind' = 'edit'),
  '["constraint", "dates", "hours", "link"]'::jsonb);
select tests.eq('plan changes: the undo moved T2 back', (select (e #>> '{types,0,new_start}') from tv1, jsonb_array_elements(u -> 'plan_changes') e where e ->> 'kind' = 'undo'), '2026-12-21');
select tests.ok('plan changes: the seed is not a change', not exists (select 1 from tv1, jsonb_array_elements(u -> 'plan_changes') e where e ->> 'kind' not in ('edit', 'undo', 'baseline')));
update public.ph_plan_changes set at = now() - interval '15 days' where reason = 'edit';
select tests.eq('plan changes: older than 14 days are left out', (select jsonb_array_length(public.ph_dashboard_tv() #> '{updates,plan_changes}')), 2);
update public.ph_plan_changes set at = now() where reason = 'edit';

-- Source Weave: today's and the week's hours, newest rows.
update public.ph_config set log_source = 'weave';
update public.work_logs set updated_at = now() - interval '30 days';   -- ph-v13's November lines are old news
insert into public.work_logs (user_id, log_date, project_id, hours, tasks, updated_at) values
  ('00000000-0000-0000-0000-0000000000a1', (select today from v14), (select pid from v13), 6, jsonb_build_array(jsonb_build_object('task_id', tests.task(6), 'hours', null)), now() - interval '5 minutes'),
  ('00000000-0000-0000-0000-0000000000b2', (select today from v14), (select pid from v13), 2, jsonb_build_array(jsonb_build_object('task_id', tests.task(6), 'hours', null)), now() - interval '9 minutes'),
  ('00000000-0000-0000-0000-0000000000a1', (select today - 2 from v14), (select pid from v13), 4, jsonb_build_array(jsonb_build_object('task_id', tests.task(7), 'hours', null)), now() - interval '2 days'),
  ('00000000-0000-0000-0000-0000000000a1', (select today - 9 from v14), (select pid from v13), 5, jsonb_build_array(jsonb_build_object('task_id', tests.task(7), 'hours', null)), now() - interval '9 days'),
  -- another division: not on the TV, and not the "last entry"
  ('00000000-0000-0000-0000-0000000000c1', (select today from v14), (select pid from v13), 3, jsonb_build_array(jsonb_build_object('task_id', tests.task(6), 'hours', null)), now());
select tests.anon();
create temp table tv2 as select public.ph_dashboard_tv() -> 'updates' as u;
select tests.logout();
select tests.eq('weave: hours today and last 7 days', (select format('%s / %s', u #>> '{weave,hours_today}', u #>> '{weave,hours_7d}') from tv2), '8.00 / 12.00');
select tests.eq('weave: per project, today and the week, today''s PICs',
  (select format('%s %s %s %s', p ->> 'name', p ->> 'today', p ->> 'week', p -> 'pics_today') from tv2, jsonb_array_elements(u #> '{weave,projects}') p),
  'Alpha 8.00 12.00 ["Ana", "Budi W."]');
select tests.eq('weave: 7 days of hours, oldest first', (select p -> 'days' from tv2, jsonb_array_elements(u #> '{weave,projects}') p), '[0, 0, 0, 0, 4.00, 0, 8.00]'::jsonb);
select tests.ok('weave: last entry = the newest Automation line (not another division)',
  (select (u #>> '{weave,last_entry_at}')::timestamptz between now() - interval '6 minutes' and now() - interval '4 minutes' from tv2));
select tests.eq('weave: latest rows, newest first', (select string_agg(format('%s %s %s', l ->> 'pic', l ->> 'work_type', l ->> 'hours'), ' | ' order by o)
  from tv2, jsonb_array_elements(u #> '{weave,latest}') with ordinality x(l, o) where o <= 3), 'Budi W. T6 2.00 | Ana T6 6.00 | Ana T7 4.00');
select tests.ok('tv: still only the publishable fields (no remarks, no log, no file name)',
  (select not (j ? 'log') and not (j -> 'upload' ? 'file_name') from (select public.ph_dashboard_tv() j) x));
delete from public.work_logs where log_date >= (select today - 9 from v14);
update public.ph_config set log_source = 'upload';
