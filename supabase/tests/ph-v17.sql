-- TEST ONLY. v17: ph_dashboard_tv().load — every Automation person's Weave hours (all categories), per week.
select set_config('tests.file', 'ph-v17', false);

insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000d1', 'dedi@test.local');
insert into public.profiles (id, full_name, division) values ('00000000-0000-0000-0000-0000000000d1', 'Dedi Kurnia', 'Automation');
insert into public.work_logs (user_id, log_date, project_id, hours, category, description, is_leave) values
  ('00000000-0000-0000-0000-0000000000d1', '2026-11-23', null, 5, 'quotation', null, false),
  ('00000000-0000-0000-0000-0000000000d1', '2026-11-30', (select id from public.projects limit 1), 9, 'project', null, false),
  ('00000000-0000-0000-0000-0000000000d1', '2026-12-01', null, 3, 'other', 'rapat', false),
  ('00000000-0000-0000-0000-0000000000d1', '2026-12-02', null, null, 'project', null, true),
  ('00000000-0000-0000-0000-0000000000d1', '2026-09-01', null, 4, 'training', null, false);   -- before the 8 weeks

create temp table v17 as select private.ph_tv_load(private.ph_current(), date '2026-12-03') as l;
create temp table v17d as select e from v17, jsonb_array_elements(l) e where e ->> 'name' = 'Dedi';

select tests.eq('load: Automation people only, by Log Harian name',
  (select string_agg(e ->> 'name', ',' order by e ->> 'name') from v17, jsonb_array_elements(l) e), 'Ana,Budi S.,Budi W.,Dedi');
select tests.eq('load: 8 weeks, Monday 12 Oct .. 30 Nov',
  (select format('%s %s..%s', jsonb_array_length(e -> 'weeks'), e -> 'weeks' -> 0 ->> 'start', e -> 'weeks' -> 7 ->> 'start') from v17d),
  '8 2026-10-12..2026-11-30');
select tests.eq('load: all categories count, leave and bentrok per week',
  (select string_agg(format('%s:%s/%s/%s', w ->> 'start', w ->> 'hours', w ->> 'bentrok_days', w ->> 'leave_days'), ' ' order by w ->> 'start')
   from v17d, jsonb_array_elements(e -> 'weeks') w where (w ->> 'hours')::numeric > 0 or (w ->> 'leave_days')::int > 0),
  '2026-11-23:5.0/0/0 2026-11-30:12.0/1/1');
select tests.eq('load: this month', (select format('%s/%s', e ->> 'hours_month', e ->> 'bentrok_days_month') from v17d), '3.0/0');

select tests.anon();
create temp table v17tv as select public.ph_dashboard_tv() as d;
select tests.logout();
select tests.ok('tv: has load next to team', (select jsonb_typeof(d -> 'load') = 'array' and jsonb_array_length(d -> 'load') = 4 from v17tv));
select tests.ok('tv: load holds names only (no ids)', (select not ((d -> 'load')::text ~ '[0-9a-f]{8}-[0-9a-f]{4}-') from v17tv));
