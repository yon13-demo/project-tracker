-- TEST ONLY. v25: the demo project (a copy of a project's plan, listed by ph_explorer, never by the TV). Runs after
-- ph-v24-person-alias.sql. The migration's own demo needs project 2260504, which the test data does not have.
select set_config('tests.file', 'ph-v25-demo-project', false);
select tests.eq('no demo made without 2260504', (select count(*)::text from public.ph_demo_projects), '0');

create temp table dm as select (select lk.project_id from private.ph_link('Alpha') lk) as src;
grant select on dm to authenticated, anon;
select tests.eq('Alpha has a plan to copy', (select count(*)::text from public.ph_plan_projects where project_id = (select src from dm)), '1');
insert into public.projects (project_code, name, company, is_active) values ('DEMO-T', 'Demo test', 'Uji coba', false);
create temp table dd as select id from public.projects where project_code = 'DEMO-T';
grant select on dd to authenticated, anon;
insert into public.ph_demo_projects (project_id, source_project, mirror_sheet, label)
  select (select id from dd), (select src from dm), 'Alpha', 'DEMO Alpha';
select private.ph_demo_clone((select id from dd), (select src from dm));

select tests.eq('copied: the 8 types with the same dates and hours',
  (select count(*)::text from public.ph_plan_tasks d join public.ph_plan_tasks s on s.type_slot = d.type_slot and s.project_id = (select src from dm)
   where d.project_id = (select id from dd) and s.start_date is not distinct from d.start_date and s.finish_date is not distinct from d.finish_date
     and s.allocated_hours = d.allocated_hours), '8');
select tests.eq('copied: the PICs and links, on the demo''s own tasks',
  (select format('%s %s', (select count(*) from public.ph_plan_people pp join public.ph_plan_tasks t on t.task_id = pp.task_id where t.project_id = (select id from dd)),
                          (select count(*) from public.ph_plan_links where project_id = (select id from dd)))),
  (select format('%s %s', (select count(*) from public.ph_plan_people pp join public.ph_plan_tasks t on t.task_id = pp.task_id where t.project_id = (select src from dm)),
                          (select count(*) from public.ph_plan_links where project_id = (select src from dm)))));
select tests.eq('the source is untouched by the copy', (select count(*)::text from public.ph_plan_tasks where project_id = (select src from dm)), '8');

select tests.login('00000000-0000-0000-0000-000000000077');
create temp table ex as select public.ph_explorer() as j;
select tests.eq('explorer: the demo after the workbook projects, as many as Alpha rows, nothing logged, its own code',
  (select format('%s %s', count(*) filter (where e ->> 'name' = 'DEMO Alpha' and (e ->> 'demo')::boolean and e ->> 'code' = 'DEMO-T' and (e ->> 'actual')::numeric = 0 and (e ->> 'slot')::int > 900),
                          count(*) filter (where e ->> 'name' = 'Alpha')) from ex, jsonb_array_elements(j -> 'projects') e),
  (select format('%s %s', count(*) filter (where e ->> 'name' = 'Alpha'), count(*) filter (where e ->> 'name' = 'Alpha')) from ex, jsonb_array_elements(j -> 'projects') e));
select tests.eq('explorer: the demo types say "not started" in words, as real rows do (v29; Laporan reads them as text)',
  (select string_agg(distinct format('%s|%s|%s|%s', t ->> 'status_start', t ->> 'status_finish', t ->> 'quota_alert', t ->> 'prog_vs_hours'), ',')
   from ex, jsonb_array_elements(j -> 'projects') e, jsonb_array_elements(e -> 'types') t where e ->> 'name' = 'DEMO Alpha'),
  'Belum jatuh tempo|Belum jatuh tempo|Aman|Belum mulai');
select tests.throws('viewer: cannot reset the demo', $$select public.ph_demo_reset((select id from dd))$$, '42501');
select tests.logout();

select tests.anon();
select tests.eq('TV: no demo', (select count(*)::text from jsonb_array_elements(public.ph_dashboard_tv() -> 'projects') e where e ->> 'name' = 'DEMO Alpha'), '0');
select tests.logout();

-- a change to the demo, then a reset brings the copy back
select set_config('ph.plan_write', 'on', false);
update public.ph_plan_tasks set allocated_hours = allocated_hours + 99 where project_id = (select id from dd) and type_slot = 1;
select set_config('ph.plan_write', '', false);
select tests.login('00000000-0000-0000-0000-000000000002');
select tests.throws('not a demo: refused', $$select public.ph_demo_reset((select src from dm))$$, '22023');
select public.ph_demo_reset((select id from dd));
select tests.logout();
select tests.eq('reset: the demo is a copy again',
  (select (d.allocated_hours = s.allocated_hours)::text from public.ph_plan_tasks d join public.ph_plan_tasks s on s.type_slot = d.type_slot
   where d.project_id = (select id from dd) and s.project_id = (select src from dm) and d.type_slot = 1), 'true');

delete from public.projects where id = (select id from dd);
