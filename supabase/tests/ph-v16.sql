-- TEST ONLY. v16: ph_dashboard_tv().team — Automation people by Log Harian name, with their planned work types.
-- Runs after ph-v15.sql: Alpha (sheet slot 1) T5 = Ana + Budi W., T6 = Budi S.
select set_config('tests.file', 'ph-v16', false);
select tests.anon();
create temp table tv as select public.ph_dashboard_tv() -> 'team' as t;
select tests.logout();
select tests.eq('team: Automation people (not Citra, Process), with their planned types',
  (select string_agg(format('%s=%s', e ->> 'name', (select string_agg(format('%s.%s/%s', a ->> 'project_slot', a ->> 'type_slot', a ->> 'shared'), ' ') from jsonb_array_elements(e -> 'assigned') a)), ' | ' order by e ->> 'name')
   from tv, jsonb_array_elements(t) e where e ->> 'name' in ('Ana', 'Budi S.', 'Budi W.', 'Citra')),
  'Ana=1.5/2 | Budi S.=1.6/1 | Budi W.=1.5/2');
select tests.ok('team: names only (no ids)', (select not (t::text ~ '[0-9a-f]{8}-[0-9a-f]{4}-') from tv));
