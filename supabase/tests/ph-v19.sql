-- TEST ONLY. v19: ph_project(code), the project page (REWORK-PLAN step H2). Runs after ph-v17.sql:
-- 2250102 (Beta Tank) is planned and linked to the workbook's Alpha, with Weave hours on its tasks; 2250101 is a Weave
-- project the plan does not know.
select set_config('tests.file', 'ph-v19', false);
create temp table v13 as select (select id from public.projects where project_code = '2250102') as pid;
grant select on v13 to authenticated, anon;

-- ── who may call it ──
select tests.anon();
select tests.throws('anon: refused', $$select public.ph_project('2250102')$$, '42501');
select tests.logout();
select tests.login('00000000-0000-0000-0000-000000000099');
select tests.throws('badge without Project Hours access: refused', $$select public.ph_project('2250102')$$, '42501');
select tests.logout();
select tests.login('00000000-0000-0000-0000-0000000000aa');
select tests.throws('no badge, not admin: refused', $$select public.ph_project('2250102')$$, '42501');
select tests.logout();
select tests.login('00000000-0000-0000-0000-000000000077');
select tests.runs('viewer: allowed', $$select public.ph_project('2250102')$$);
select tests.throws('unknown project number: not found', $$select public.ph_project('9999999')$$, 'P0002');
select tests.logout();
select tests.login('00000000-0000-0000-0000-0000000000ad');
select tests.runs('Weave admin without a badge: allowed', $$select public.ph_project('2250102')$$);
create temp table pj as select public.ph_project(' 2250102 ') as j;   -- the number is trimmed
create temp table pu as select public.ph_project('2250101') as j;
select tests.logout();

-- ── the planned project ──
select tests.eq('project: number, name, client, active', (select format('%s %s %s %s', j #>> '{project,code}', j #>> '{project,name}', j #>> '{project,client}', j #>> '{project,active}') from pj),
  '2250102 Beta Tank PT Beta true');
select tests.ok('plan: version and baseline present', (select (j #>> '{plan,version}')::int >= 1 and j #> '{plan,baseline_at}' is not null from pj));
select tests.eq('tasks: the 8 work types carry their type slot', (select string_agg(e ->> 'type_slot', ',' order by (e ->> 'type_slot')::int)
  from pj, jsonb_array_elements(j -> 'tasks') e where e ->> 'type_slot' is not null), '1,2,3,4,5,6,7,8');
select tests.eq('tasks: plan dates and hours are the plan''s', (select count(*) from pj, jsonb_array_elements(j -> 'tasks') e
  join public.ph_plan_tasks t on t.task_id = (e ->> 'id')::uuid
  where (e ->> 'plan_start')::date is not distinct from t.start_date and (e ->> 'plan_finish')::date is not distinct from t.finish_date
    and (e ->> 'allocated')::numeric is not distinct from t.allocated_hours), 8::bigint);
select tests.ok('tasks: the sub-task is there under its parent', (select bool_or(e ->> 'name' = 'PLC sub-step' and (e ->> 'parent_id')::uuid = tests.task(5)) from pj, jsonb_array_elements(j -> 'tasks') e));
select tests.eq('tasks: a pending proposal shows', (select (e ->> 'pending')::numeric from pj, jsonb_array_elements(j -> 'tasks') e where (e ->> 'id')::uuid = tests.task(3)), 0.50);

-- Hours: for Automation people, per work type (a sub-task counts for its parent), the same as Project Hours' Weave log.
select tests.eq('hours: Automation hours per work type = ph_weave_log',
  (select string_agg(format('T%s %s', type_slot, h), ' | ' order by type_slot) from (
     select coalesce(par.type_slot, t.type_slot) as type_slot, sum(x.hours) as h
     from private.ph_task_hours((select pid from v13)) x
     join public.profiles pr on pr.id = x.user_id and lower(btrim(coalesce(pr.division, ''))) = 'automation'
     join public.project_tasks pt on pt.id = x.task_id
     left join public.ph_plan_tasks t on t.task_id = pt.id
     left join public.ph_plan_tasks par on par.task_id = pt.parent_id
     group by 1 having sum(x.hours) > 0) a),
  (select string_agg(format('%s %s', work_type, h), ' | ' order by work_type) from (
     select work_type, sum(hours_entered) as h from private.ph_weave_log(private.ph_current()) where project = 'Alpha'
     group by 1 having sum(hours_entered) > 0) b));
select tests.ok('hours: every person counts on the page (Citra, Process, logged on T1)', (select (e ->> 'hours')::numeric > (
  select coalesce(sum(hours_entered), 0) from private.ph_weave_log(private.ph_current()) where project = 'Alpha' and work_type = 'T1')
  from pj, jsonb_array_elements(j -> 'tasks') e where (e ->> 'id')::uuid = tests.task(1)));
select tests.ok('people: hours per person, with weeks', (select bool_and((e ->> 'hours')::numeric > 0 and jsonb_typeof(e -> 'weeks') = 'array') and count(*) >= 3
  from pj, jsonb_array_elements(j -> 'people') e));
select tests.eq('links: the plan''s 3 links', (select jsonb_array_length(j -> 'links') from pj), 3);

-- One progress formula (H3): Σ(approved progress × allocated) / Σ allocated over the 8 types = the TV's figure, when the
-- TV reads Weave's hours and approvals (ph-v14 leaves the switch on the workbook's log; put it back after).
update public.ph_config set log_source = 'weave';
select tests.eq('progress: page formula = ph_dashboard_tv', (
  select round(coalesce(sum((case when (e ->> 'progress')::numeric >= 1 then 1 else (e ->> 'progress')::numeric end) * (e ->> 'allocated')::numeric)
             / nullif(sum((e ->> 'allocated')::numeric), 0), 0), 9)
  from pj, jsonb_array_elements(j -> 'tasks') e where e ->> 'type_slot' is not null),
  (select round(coalesce((select (tp ->> 'progress')::numeric from jsonb_array_elements(public.ph_dashboard_tv() -> 'projects') tp where tp ->> 'name' = 'Alpha'), 0), 9)));
select tests.ok('progress: a real share, not 0 (T2 done, T4 at 20 %)', (select sum((e ->> 'progress')::numeric) = 1.2
  from pj, jsonb_array_elements(j -> 'tasks') e where e ->> 'type_slot' is not null));

update public.ph_config set log_source = 'upload';

-- ── a project the plan and the workbook do not know ──
select tests.ok('unplanned: works, no plan, no links', (select j #>> '{project,code}' = '2250101' and j -> 'plan' = 'null'::jsonb and jsonb_array_length(j -> 'links') = 0 from pu));
select tests.ok('unplanned: hours on a line without a task show as untasked', (select (j ->> 'untasked_hours')::numeric >= 3 from pu));
