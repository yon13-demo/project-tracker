-- TEST ONLY. Phase 6a: the planner right, MPP Mapping column P, plan seeding (PROJECT_HOURS_DASHBOARD.md §13).
select set_config('tests.file', 'ph-plan', false);

-- Start clean: ph-security linked Alpha to 2250101 (which seeded a plan). Forget both.
delete from public.ph_project_links;
delete from public.ph_plan_projects;

-- mini_payload with project 1's mapping rows replaced (matched by type_slot).
create function tests.with_map(p jsonb, p_rows jsonb) returns jsonb language sql as $$
  select jsonb_set(p, '{mpp_map}', (
    select jsonb_agg(case when q.r is not null then m || q.r else m end order by (m ->> 'project_slot')::int, (m ->> 'type_slot')::int)
    from jsonb_array_elements(p -> 'mpp_map') m
    left join lateral (select x as r from jsonb_array_elements(p_rows) x
                       where (m ->> 'project_slot')::int = 1 and (x ->> 'type_slot')::int = (m ->> 'type_slot')::int) q on true));
$$;
grant execute on function tests.with_map(jsonb, jsonb) to authenticated;
-- Manual dates for the 8 types: type t runs 2 weeks from Monday 7 Dec 2026 + 14·(t−1) days; links 1→2 FS, 2→3 FS+2, 3→4 SS.
create function tests.plan_rows(p_extra jsonb default '[]') returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('type_slot', t, 'rule', 'Manual',
      'manual_start', (date '2026-12-07' + 14 * (t - 1))::text, 'manual_finish', (date '2026-12-07' + 14 * (t - 1) + 11)::text,
      'predecessors', case t when 2 then '1' when 3 then '2FS+2d' when 4 then '3SS' end,
      'links', case t when 2 then '[{"from":1,"type":"FS","lag_days":0}]'::jsonb
                      when 3 then '[{"from":2,"type":"FS","lag_days":2}]'::jsonb
                      when 4 then '[{"from":3,"type":"SS","lag_days":0}]'::jsonb else '[]'::jsonb end)
    || coalesce((select x from jsonb_array_elements(p_extra) x where (x ->> 'type_slot')::int = t), '{}'::jsonb) order by t)
  from generate_series(1, 8) t;
$$;
grant execute on function tests.plan_rows(jsonb) to authenticated;

-- ── Access ──
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.ok('badge 77 (viewer): no planner right', (public.ph_my_access() ->> 'can_plan')::boolean = false);
select tests.logout();
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.ok('badge 2 (uploader): planner right from the v12 migration', (public.ph_my_access() ->> 'can_plan')::boolean);

-- ── Upload with column P, project not linked yet: snapshot only, no plan ──
create temp table up1 as select public.ph_upload(tests.with_map(tests.mini_payload(), tests.plan_rows())) as r;
select tests.logout();
select tests.eq('upload 1: column P text kept per row', (select predecessors from public.ph_mpp_map
  where upload_id = (select (r ->> 'upload_id')::bigint from up1) and project_slot = 1 and type_slot = 3), '2FS+2d');
select tests.eq('upload 1: 3 links in the snapshot', (select count(*)::int from public.ph_mpp_links
  where upload_id = (select (r ->> 'upload_id')::bigint from up1)), 3);
select tests.eq('upload 1: counts.links', (select (r #>> '{counts,links}')::int from up1), 3);
select tests.eq('upload 1: Alpha not linked, nothing seeded', (select r #> '{plans,seeded}' from up1), '[]'::jsonb);
select tests.eq('upload 1: no plan', (select count(*)::int from public.ph_plan_projects), 0);

-- ── Linking the project seeds its plan from the current upload ──
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.runs('link Alpha → 2250102', $$select public.ph_link_project('Alpha', (select id from public.projects where project_code = '2250102'))$$);
create temp table g1 as select public.ph_plan_get((select id from public.projects where project_code = '2250102')) as j;
select tests.logout();
select tests.ok('seed: plan exists, version 1', (select (j #>> '{plan,version}')::int = 1 from g1));
select tests.eq('seed: the 8 Automation tasks were created by seed_automation_tasks', (select count(*)::int from public.project_tasks
  where project_id = (select id from public.projects where project_code = '2250102')), 8);
select tests.eq('seed: 8 plan rows on the 8 tasks, by position (workbook names T1..T8 differ)',
  (select jsonb_agg(jsonb_build_array(t ->> 'type_slot', t ->> 'name') order by (t ->> 'type_slot')::int) from g1, jsonb_array_elements(j -> 'tasks') t),
  (select jsonb_agg(jsonb_build_array(i::text, n) order by i) from unnest(public.automation_task_names()) with ordinality x(n, i)));
select tests.eq('seed: type 1 dates from MPP Mapping (Manual)', (select (t ->> 'start') || ' / ' || (t ->> 'finish') from g1, jsonb_array_elements(j -> 'tasks') t where t ->> 'type_slot' = '1'), '2026-12-07 / 2026-12-18');
select tests.eq('seed: duration in working days (Mon 7 – Fri 18 Dec = 10)', (select (t ->> 'duration_days')::int from g1, jsonb_array_elements(j -> 'tasks') t where t ->> 'type_slot' = '1'), 10);
select tests.eq('seed: allocated hours from Setup', (select (t ->> 'allocated_hours')::numeric from g1, jsonb_array_elements(j -> 'tasks') t where t ->> 'type_slot' = '5'), 40::numeric);
select tests.eq('seed: links from column P, with type and lag', (select jsonb_agg(jsonb_build_array(l -> 'from_slot', l -> 'to_slot', l -> 'type', l -> 'lag_days') order by (l ->> 'to_slot')::int) from g1, jsonb_array_elements(j -> 'links') l),
  '[[1, 2, "FS", 0], [2, 3, "FS", 2], [3, 4, "SS", 0]]'::jsonb);
select tests.ok('seed: first baseline, current', (select (j #>> '{baseline,count}')::int = 1 and jsonb_array_length(j #> '{baseline,tasks}') = 8 from g1));
select tests.eq('seed: history = one batch of 8 "seed" rows', (select jsonb_build_array(count(*), count(distinct c ->> 'batch_id'), min(c ->> 'reason'), min(c ->> 'by')) from g1, jsonb_array_elements(j -> 'changes') c),
  '[8, 1, "seed", "Uploader Dua"]'::jsonb);
select tests.eq('seed: project_tasks mirrors the plan', (select (pt.planned_start, pt.planned_end, pt.budget_hours)::text from public.project_tasks pt
  where pt.project_id = (select id from public.projects where project_code = '2250102') and pt.sort_order = 2), '(2026-12-21,2027-01-01,40.0)');
select tests.ok('seed: all 8 types got their MPP dates', not exists (select 1 from public.ph_plan_tasks where start_date is null));

-- ── A later upload changes nothing in the plan; it becomes the proposal ──
select tests.login('00000000-0000-0000-0000-000000000002');
create temp table up2 as select public.ph_upload(tests.with_map(tests.mini_payload(),
  tests.plan_rows('[{"type_slot": 1, "manual_start": "2027-01-04", "manual_finish": "2027-01-15", "predecessors": null, "links": []}]'))) as r;
select tests.logout();
select tests.ok('upload 2: Alpha reported as proposed, not seeded', (select r #> '{plans,seeded}' = '[]'::jsonb and r #>> '{plans,proposed,0,name}' = 'Alpha' from up2));
select tests.eq('upload 2: plan dates unchanged (Weave wins)', (select start_date::text from public.ph_plan_tasks where type_slot = 1), '2026-12-07');
select tests.eq('upload 2: proposal = upload 2', (select proposal_upload from public.ph_plan_projects), (select (r ->> 'upload_id')::bigint from up2));
select tests.eq('upload 2: still one baseline and one batch', (select (select count(*) from public.ph_plan_baselines) + 10 * (select count(distinct batch_id) from public.ph_plan_changes)), 11::bigint);

-- ── The mirror guard ──
select tests.login('00000000-0000-0000-0000-0000000000ad');
select tests.throws('admin: changing planned_start of a planned type is refused',
  $$update public.project_tasks set planned_start = date '2027-03-01' where project_id = (select id from public.projects where project_code = '2250102') and sort_order = 1$$, '42501');
select tests.runs('admin: renaming a planned type is fine',
  $$update public.project_tasks set name = name || '' where project_id = (select id from public.projects where project_code = '2250102') and sort_order = 1$$);
insert into public.project_tasks (project_id, discipline, name, sort_order) values ((select id from public.projects where project_code = '2250101'), 'process', 'Unplanned', 1);
select tests.runs('admin: planned_start of an unplanned task can still be changed',
  $$update public.project_tasks set planned_start = date '2027-03-01' where name = 'Unplanned'$$);
select tests.logout();

-- ── Bad links from the browser are left out; a loop seeds no links ──
delete from public.ph_plan_projects;   -- Alpha stays linked to 2250102: the next upload seeds it again
select tests.login('00000000-0000-0000-0000-000000000002');
create temp table up3 as select public.ph_upload(tests.with_map(tests.mini_payload(), tests.plan_rows($$[
  {"type_slot": 5, "links": [{"from": 9, "type": "FS", "lag_days": 0}, {"from": 5, "type": "FS"}, {"from": 4, "type": "XX"},
                             {"from": 4, "type": "FS", "lag_days": 999}, {"from": "1; drop table x", "type": "FS"}]},
  {"type_slot": 6, "links": [{"from": 7, "type": "FS", "lag_days": 0}]},
  {"type_slot": 7, "links": [{"from": 6, "type": "ff", "lag_days": -1}]}]$$))) as r;
select tests.logout();
select tests.eq('bad links dropped, valid ones kept (incl. lower-case type)', (select string_agg(format('%s<-%s %s %s', type_slot, from_slot, link_type, lag_days), ', ' order by type_slot, from_slot)
  from public.ph_mpp_links where upload_id = (select (r ->> 'upload_id')::bigint from up3)), '2<-1 FS 0, 3<-2 FS 2, 4<-3 SS 0, 6<-7 FS 0, 7<-6 FF -1');
select tests.ok('a loop (6 ↔ 7) in the snapshot: plan seeded without links, reported', (select (r #>> '{plans,seeded,0,links_loop}')::boolean and (r #>> '{plans,seeded,0,links}')::int = 0 from up3));
select tests.eq('a loop: no plan links', (select count(*)::int from public.ph_plan_links), 0);

-- ── Working days ──
select tests.eq('workdays: Mon–Fri, two weeks', private.ph_workdays('2026-12-07', '2026-12-18', 5), 10);
select tests.eq('workdays: 6-day week (Mon 7 – Sat 19 Dec)', private.ph_workdays('2026-12-07', '2026-12-19', 6), 12);
insert into public.ph_calendar_holidays (day, name) values ('2026-12-25', 'Natal');
select tests.eq('workdays: a holiday is skipped', private.ph_workdays('2026-12-21', '2027-01-01', 5), 9);
select tests.ok('loop check', private.ph_links_loop('[{"from":1,"to":2},{"from":2,"to":3},{"from":3,"to":1}]')
  and not private.ph_links_loop('[{"from":1,"to":2},{"from":2,"to":3},{"from":1,"to":3}]'));

-- ── Who may read the plan ──
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.ok('viewer: ph_plan_get works, can_plan false', (select (j ->> 'can_plan')::boolean = false and jsonb_array_length(j -> 'tasks') = 8
  from (select public.ph_plan_get((select id from public.projects where project_code = '2250102')) j) x));
select tests.throws('viewer: reads ph_plan_tasks directly', 'select * from public.ph_plan_tasks', '42501');
select tests.logout();
select tests.login('00000000-0000-0000-0000-0000000000aa');
select tests.throws('no badge: ph_plan_get', $$select public.ph_plan_get((select id from public.projects limit 1))$$, '42501');
select tests.logout();
select tests.anon();
select tests.throws('anon: ph_plan_get', $$select public.ph_plan_get('00000000-0000-0000-0000-000000000000')$$, '42501');
select tests.ok('anon: TV has no plan internals (ids, versions, signals)', not (public.ph_dashboard_tv()::text ~ '(signals|ph_plan|task_id|project_id|"version"|by_id)'));
select tests.logout();
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('ph_plan_get: unknown project', $$select public.ph_plan_get('00000000-0000-0000-0000-000000000000')$$, 'P0002');
select tests.logout();

-- ── The access list ──
create temp table acc (step text, can_plan boolean);
grant all on acc to authenticated;
create function tests.acc(p_step text) returns void language sql security definer as $$
  insert into acc select p_step, can_plan from public.ph_access where badge_number = '77';
$$;
grant execute on function tests.acc(text) to authenticated;
select tests.login('00000000-0000-0000-0000-0000000000ad');
select public.ph_access_set('77', false, true, 'viewer'); select tests.acc('a');
select public.ph_access_set('77', false, true, 'viewer', true); select tests.acc('b');
select public.ph_access_set('77', false, true, 'viewer'); select tests.acc('c');
select tests.ok('ph_access_list shows can_plan', (select bool_and(a ? 'can_plan') from jsonb_array_elements(public.ph_access_list()) a));
select tests.logout();
select tests.eq('ph_access_set: without p_can_plan it is left alone; true sets it; a later call without it keeps it',
  (select string_agg(step || '=' || can_plan, ' ' order by step) from acc), 'a=false b=true c=true');
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.ok('badge 77 with can_plan: ph_my_access says so', (public.ph_my_access() ->> 'can_plan')::boolean);
select tests.logout();
