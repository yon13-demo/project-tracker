-- TEST ONLY, local: workbook v23 is a client file and is never committed. scripts/test-ph-sql.sh copies two files
-- into the container: the upload payload the browser parser makes from v23, and Excel's own cached results
-- (Project 1–6 sheets, Ringkasan, Log Harian, Monitoring PIC, MPP Mapping) at reference date 30 Nov 2026.
select set_config('tests.file', 'ph-v23', false);

create temp table v23 as
  select pg_read_file('/tmp/ph-v23-payload.json')::jsonb as p, pg_read_file('/tmp/ph-v23-expected.json')::jsonb as e;
grant select on v23 to authenticated;

select tests.login('00000000-0000-0000-0000-000000000002');
create temp table up as select public.ph_upload((select p from v23)) as r;
select tests.logout();
create temp table u as select (r ->> 'upload_id')::bigint as id from up;

select tests.ok('v23: upload accepted', (select id is not null from u), (select r::text from up));
select tests.ok('v23: the check table is ✓ on every project', (select (r ->> 'check_ok')::boolean from up),
  (select jsonb_pretty(jsonb_path_query_array(r -> 'check', '$[*] ? (@.ok == false)')) from up));
select tests.eq('v23: counts', (select r -> 'counts' from up),
  '{"log_rows": 89, "projects": 20, "active_projects": 6, "pics": 7, "mpp_tasks": 487, "mapping_rows": 47, "mapping_ok": 47, "links": 0}'::jsonb);

select tests.rows_match('v23: every log row = Log Harian I:O',
  (select jsonb_agg(to_jsonb(l)) from private.ph_calc_log((select id from u)) l),
  (select e -> 'log' from v23), array['row_no']);

select tests.rows_match('v23: plan dates = MPP Mapping J:O',
  (select jsonb_agg(to_jsonb(x)) from private.ph_plan((select id from u)) x where x.project_slot <= 6),
  (select e -> 'plan' from v23), array['project_slot', 'type_slot']);

select tests.rows_match('v23: every project × work type = Project 1–6 sheets, rows 10–17',
  (select jsonb_agg(to_jsonb(t)) from private.ph_calc_types((select id from u), '2026-11-30') t where t.project_slot <= 6),
  (select e -> 'types' from v23), array['project_slot', 'type_slot'], array['pic_last']);
-- Excel's LOOKUP shows the last entry as typed ("bagas"); the database shows the Setup spelling ("Bagas").
select tests.rows_match('v23: last PIC per project × work type (ignoring case)',
  (select jsonb_agg(jsonb_build_object('project_slot', t.project_slot, 'type_slot', t.type_slot, 'pic_last', lower(t.pic_last)))
     from private.ph_calc_types((select id from u), '2026-11-30') t where t.project_slot <= 6),
  (select jsonb_agg(jsonb_build_object('project_slot', x -> 'project_slot', 'type_slot', x -> 'type_slot', 'pic_last', lower(x ->> 'pic_last')))
     from v23, jsonb_array_elements(e -> 'types') x),
  array['project_slot', 'type_slot']);

select tests.rows_match('v23: every project = Ringkasan Project rows 11–30 (incl. Poin Alarm text)',
  (select jsonb_agg(to_jsonb(x)) from private.ph_calc_projects((select id from u), '2026-11-30') x),
  (select e -> 'projects' from v23), array['slot']);

select tests.rows_match('v23: every PIC = Monitoring PIC rows 29–35',
  (select jsonb_agg(to_jsonb(x)) from private.ph_calc_pics((select id from u), '2026-11-30') x),
  (select e -> 'pics' from v23), array['slot'], array['jobs_without_fat', 'jobs_allocated_without_fat']);

-- Monitoring PIC counts "jobs where this PIC made the last entry" from Calc!D1413:D1552, which skips FAT (type 7).
-- The database counts all 8 types: its number = the workbook's + the FAT jobs.
select tests.rows_match('v23: PIC jobs = workbook jobs + FAT jobs (the workbook skips FAT)',
  (select jsonb_agg(jsonb_build_object('slot', x.slot, 'jobs', x.jobs, 'jobs_allocated', x.jobs_allocated)) from private.ph_calc_pics((select id from u), '2026-11-30') x),
  (select jsonb_agg(jsonb_build_object('slot', pic.v -> 'slot',
      'jobs', (pic.v ->> 'jobs_without_fat')::int + (select count(*) from jsonb_array_elements(v23.e -> 'types') t where (t ->> 'type_slot')::int = 7 and lower(t ->> 'pic_last') = lower(pic.v ->> 'name')),
      'jobs_allocated', (pic.v ->> 'jobs_allocated_without_fat')::numeric + coalesce((select sum((t ->> 'allocated')::numeric) from jsonb_array_elements(v23.e -> 'types') t where (t ->> 'type_slot')::int = 7 and lower(t ->> 'pic_last') = lower(pic.v ->> 'name')), 0)))
   from v23, jsonb_array_elements(v23.e -> 'pics') as pic(v)),   -- not "p": v23 has a column p (the payload)
  array['slot']);

select tests.rows_match('v23: portfolio = Ringkasan row 31 and the KPI row',
  (select jsonb_build_array(private.ph_calc_portfolio((select id from u), '2026-11-30') || '{"k": 1}')),
  (select jsonb_build_array((e -> 'portfolio') - 'kritis_waspada' - 'most_attention' || '{"k": 1}') from v23), array['k']);
select tests.eq('v23: KRITIS / WASPADA projects (Ringkasan P5)',
  (select format('%s  /  %s', d ->> 'n_kritis', d ->> 'n_waspada') from (select private.ph_calc_portfolio((select id from u), '2026-11-30') d) x),
  (select e -> 'portfolio' ->> 'kritis_waspada' from v23));
select tests.eq('v23: most attention (Ringkasan T5)',
  (select private.ph_calc_portfolio((select id from u), '2026-11-30') ->> 'most_attention'), (select e -> 'portfolio' ->> 'most_attention' from v23));

-- The table in PROJECT_HOURS_DASHBOARD.md §8, as written there.
create temp table spec (name text, alloc numeric, actual numeric, used text, progress text, earned numeric, idx text, eac text, proj text,
  done text, over_kritis int, late int, bentrok int, pvh text, health text, alarms int);
insert into spec values
  ('Paragon',     704, 168, '23.9%', '5.7%',  40,  '0.50', '-',   '-',    '1/8', 1, 6,  5, 'Tidak sebanding',      'KRITIS',  6),
  ('IFF',         704, 164, '23.3%', '45.5%', 320, '1.95', '548', '−156', '3/8', 1, 14, 5, 'Sebanding',            'KRITIS',  4),
  ('Henkel',      536, 228, '42.5%', '0%',    0,   '-',    '-',   '-',    '0/8', 2, 6,  7, 'Progress belum diisi', 'KRITIS',  4),
  ('Egypt',       536, 144, '26.9%', '0%',    0,   '-',    '-',   '-',    '0/8', 2, 12, 4, 'Progress belum diisi', 'KRITIS',  5),
  ('Montreal #1', 704, 0,   '0%',    '0%',    0,   '-',    '-',   '-',    '0/8', 0, 11, 0, 'Belum mulai',          'WASPADA', 1),
  ('Montreal #2', 704, 0,   '0%',    '0%',    0,   '-',    '-',   '-',    '0/8', 0, 11, 0, 'Belum mulai',          'WASPADA', 1);
create temp table got as
  select x.name, x.allocated as alloc, x.actual,
    case when round(x.pct_used * 100, 1) = 0 then '0%' else to_char(round(x.pct_used * 100, 1), 'FM990.0') || '%' end as used,
    case when round(x.progress * 100, 1) = 0 then '0%' else to_char(round(x.progress * 100, 1), 'FM990.0') || '%' end as progress,
    x.earned, coalesce(to_char(round(x.idx, 2), 'FM990.00'), '-') as idx,
    coalesce(to_char(round(x.eac), 'FM99990'), '-') as eac, coalesce(replace(to_char(round(x.projection), 'FM99990'), '-', '−'), '-') as proj,
    x.n_done || '/8' as done, x.over_kritis, x.late, x.bentrok, x.prog_vs_hours as pvh, x.health, x.alarms
  from private.ph_calc_projects((select id from u), '2026-11-30') x where x.slot <= 6;
select tests.ok('v23: §8 acceptance table, row ' || s.name, g is not distinct from s,
  format('got %s, expected %s', (select row(g.*)::text from got g where g.name = s.name), row(s.*)::text))
  from spec s left join got g on g.name = s.name;
select tests.eq('v23: §8 totals', (select format('%s h allocated, %s h actual, %s KRITIS / %s WASPADA', d ->> 'allocated', d ->> 'actual', d ->> 'n_kritis', d ->> 'n_waspada')
  from (select private.ph_calc_portfolio((select id from u), '2026-11-30') d) x), '3888 h allocated, 704 h actual, 4 KRITIS / 2 WASPADA');

-- Readers: the TV and the Explorer show the same numbers.
select tests.anon();
create temp table tv23 as select public.ph_dashboard_tv() as d;
select tests.logout();
select tests.eq('v23: TV shows the 6 active projects', (select jsonb_array_length(d -> 'projects') from tv23), 6);
select tests.eq('v23: TV portfolio allocated / actual', (select (d -> 'portfolio' ->> 'allocated') || ' / ' || (d -> 'portfolio' ->> 'actual') from tv23), '3888 / 704');
