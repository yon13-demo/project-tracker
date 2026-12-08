-- TEST ONLY. The calculation rules of PROJECT_HOURS_DASHBOARD.md §4 that workbook v23 does not exercise, on a small
-- made-up upload. Expected values are worked out by hand from the workbook's formulas (Project sheet C:AA, row 18,
-- Ringkasan D:AL, Log Harian I:O, MPP Mapping J:O). Reference date 30 Nov 2026 (Setup C7).
select set_config('tests.file', 'ph-rules', false);

create temp table rules_payload as select jsonb_build_object(
  'version', 1,
  'file', jsonb_build_object('name', 'rules.xlsx', 'modified_at', '2026-11-30T03:00:00Z', 'size', 2000),
  'check_ref_date', '2026-11-30',
  'settings', jsonb_build_object('hours_per_day', 8, 'warn_pct', 0.75, 'crit_pct', 0.9, 'manual_ref_date', '2026-11-30', 'workdays_per_week', 5,
    'index_ok', 0.9, 'index_warn', 0.75, 'index_min_used', 0.1, 'overrun_pct', 0.1, 'progress_options', jsonb_build_array(0, 0.2, 0.5, 0.8, 1)),
  'work_types', (select jsonb_agg(jsonb_build_object('slot', i, 'name', 'T' || i) order by i) from generate_series(1, 8) i),
  'pics', '[{"slot": 1, "name": "Ana"}, {"slot": 2, "name": "Budi"}, {"slot": 3, "name": "Citra"}]'::jsonb,
  'projects', (select jsonb_agg(jsonb_build_object('slot', i, 'name', coalesce((array['Kuota', 'Kritis', 'Quirk', 'Plan', 'Flags', 'Ontrack', 'Mulai', 'Over'])[i], 'Project ' || i), 'mgmt_note', null) order by i)
               from generate_series(1, 20) i),
  'allocations', (select jsonb_agg(jsonb_build_object('project_slot', p, 'type_slot', t, 'remark', null, 'hours', coalesce(case p
      when 1 then (array[100, 100, 100, 100, 0, 0, 40, 0])[t]
      when 2 then (array[100, 10, 0, 0, 0, 0, 0, 0])[t]
      when 3 then (array[100, 100, 0, 0, 0, 0, 0, 0])[t]
      when 4 then (array[40, 40, 40, 40, 40, 40, 0, 0])[t]
      when 5 then (array[40, 40, 0, 0, 0, 0, 0, 0])[t]
      when 6 then (array[40, 0, 0, 0, 0, 0, 0, 0])[t]
      when 7 then (array[40, 0, 0, 0, 0, 0, 0, 0])[t]
      when 8 then (array[10, 0, 0, 0, 0, 0, 0, 0])[t] end, 0)) order by p, t) from generate_series(1, 20) p, generate_series(1, 8) t),
  'log', (select jsonb_agg(jsonb_build_object('row_no', r, 'work_date', dt, 'project', pr, 'work_type', ty, 'pic', pic, 'hours', h, 'progress', pg, 'done', dn, 'note', null) order by r) from (values
      (6,  '2026-11-02', 'Kuota',  'T1', 'Ana',   80,   null, false),
      (7,  '2026-11-03', 'Kuota',  'T2', 'Budi',  95,   0.5,  false),
      (8,  '2026-11-04', 'Kuota',  'T3', 'Citra', 50,   0.5,  false),
      (9,  '2026-11-05', 'Kuota',  'T4', 'Ana',   5,    0.2,  false),
      (10, '2026-11-06', 'Kuota',  'T5', 'Budi',  8,    null, false),
      (11, '2026-11-07', 'Kuota',  'T7', 'Citra', 0,    0.2,  false),
      (12, '2026-11-10', 'Kritis', 'T1', 'Ana',   60,   0.5,  false),
      (13, '2026-11-11', 'Kritis', 'T2', 'Budi',  12,   1,    false),
      (14, '2026-11-12', 'Quirk',  'T1', 'Budi',  24,   null, false),
      (15, '2026-11-13', 'Quirk',  'T2', 'Budi',  0,    0.2,  false),
      (16, '2026-11-03', 'Plan',   'T1', 'Citra', 8,    1,    false),
      (17, '2026-11-01', 'Plan',   'T2', 'Citra', 4,    null, false),
      (18, '2026-11-01', 'Plan',   'T3', 'Ana',   4,    null, false),
      (20, '2026-11-20', 'Flags',  'T1', 'Ana',   4,    null, false),
      (21, '2026-11-20', 'Flags',  'T2', 'ana',   4,    null, false),
      (22, '2026-11-21', 'Flags',  'T1', null,    8,    null, false),
      (23, '2026-11-21', 'Flags',  'T1', 'Budi',  null, null, false),
      (24, '2026-11-21', 'Flags',  'T2', 'Budi',  2,    null, false),
      (25, '2026-11-22', null,     null, 'Citra', null, null, false),
      (26, '2026-11-24', 'Ontrack','T1', 'Citra', 8,    null, true),
      (27, '2026-11-25', 'KUOTA ', 't8', 'citra', 0,    null, false),
      (28, '2026-11-26', 'Over',   'T1', 'Ana',   6,    null, false),
      (29, '2026-11-27', 'Over',   'T1', 'Ana',   6,    null, false)
    ) as l(r, dt, pr, ty, pic, h, pg, dn)),
  'mpp', jsonb_build_object('export_date', '2026-11-28', 'tasks', '[
      {"row_no": 6,  "uid": 10, "wbs": "1.1", "name": "Desain panel", "start": "2026-11-01", "finish": "2026-11-10", "pct": 0.4, "dates_ok": true},
      {"row_no": 7,  "uid": 11, "wbs": "1.2", "name": "Lain",         "start": "2026-11-15", "finish": "2026-12-20", "pct": 0,   "dates_ok": true},
      {"row_no": 8,  "uid": 12, "wbs": "1.3", "name": "Programming",  "start": "2026-12-01", "finish": "2026-12-31", "pct": 0,   "dates_ok": true},
      {"row_no": 9,  "uid": 13, "wbs": "1.4", "name": "Rusak",        "start": null,         "finish": "2026-12-31", "pct": 0,   "dates_ok": false},
      {"row_no": 10, "uid": 10, "wbs": "1.5", "name": "Dobel",        "start": "2027-01-01", "finish": "2027-01-05", "pct": 1,   "dates_ok": true}
    ]'::jsonb),
  'mpp_map', (select jsonb_agg(jsonb_build_object('project_slot', p, 'type_slot', t,
      'rule', case when p = 4 then (array['Task', 'Paruh 1', 'Paruh 2', 'Rentang', 'Manual', 'Task', 'Task', 'Kosong'])[t] end,
      'uid1', case when p = 4 then (array[10, 10, 10, 10, null, 10, 13, null])[t] end,
      'uid2', case when p = 4 and t = 4 then 12 when p = 4 and t = 6 then 99 end,
      'uid3', null,
      'manual_start', case when p = 4 and t = 5 then '2026-12-05' end,
      'manual_finish', case when p = 4 and t = 5 then '2026-12-01' end) order by p, t) from generate_series(1, 20) p, generate_series(1, 8) t),
  'workbook_check', '[{"slot": 1, "name": "Kuota", "allocated": 440, "actual": 238, "progress": 0.29090909090909, "index": 0.85333333333333, "health": "WASPADA", "alarms": 6},
                      {"slot": 2, "name": "Kritis", "allocated": 999, "actual": 72, "progress": 0.54545454545454, "index": 0.83333333333333, "health": "KRITIS", "alarms": 4}]'::jsonb
) as p;
grant select on rules_payload to authenticated;

select tests.login('00000000-0000-0000-0000-000000000002');
create temp table rules_up as select public.ph_upload((select p from rules_payload)) as r;
select tests.logout();
create temp table ru as select (r ->> 'upload_id')::bigint as id from rules_up;
select tests.ok('rules: upload accepted', (select id is not null from ru), (select r::text from rules_up));

-- The check table compares Excel's results with the database's and shows every mismatch; it never blocks the upload.
select tests.ok('rules: check ✓ where the workbook agrees (Kuota)',
  (select (c ->> 'ok')::boolean from rules_up, jsonb_array_elements(r -> 'check') c where (c ->> 'slot')::int = 1), (select (r -> 'check')::text from rules_up));
select tests.ok('rules: check ✗ on a disagreeing number, with both values (Kritis allocated 999 vs 110)',
  (select not (c ->> 'ok')::boolean and c -> 'workbook' ->> 'allocated' = '999' and (c -> 'database' ->> 'allocated')::numeric = 110
   from rules_up, jsonb_array_elements(r -> 'check') c where (c ->> 'slot')::int = 2), (select (r -> 'check')::text from rules_up));
select tests.ok('rules: check_ok is false when any row is ✗', (select not (r ->> 'check_ok')::boolean from rules_up));

-- Log Harian I:O. Flags: BENTROK when the PIC's day total > hours/day; Multi-task when the PIC has another
-- project × type that day; Tanpa PIC. PICs are grouped ignoring case ("ana" = "Ana"). Row 25 has no project and no
-- type: it counts 0 h, and COUNTIFS with an empty criteria cell matches nothing, so the row is "Multi-task" — as Excel does.
select tests.rows_match('rules: log flags',
  (select jsonb_agg(to_jsonb(l)) from private.ph_calc_log((select id from ru)) l),
  '[{"row_no": 6,  "hours_eff": 80, "pic_day_total": 80, "other_tasks": 0, "flag": "BENTROK (overload)", "first_of_day": 1, "bentrok_day": 1, "multi_day": 0},
    {"row_no": 10, "hours_eff": 8,  "pic_day_total": 8,  "other_tasks": 0, "flag": "OK",                 "first_of_day": 1, "bentrok_day": 0, "multi_day": 0},
    {"row_no": 20, "hours_eff": 4,  "pic_day_total": 8,  "other_tasks": 1, "flag": "Multi-task",         "first_of_day": 1, "bentrok_day": 0, "multi_day": 1},
    {"row_no": 21, "hours_eff": 4,  "pic_day_total": 8,  "other_tasks": 1, "flag": "Multi-task",         "first_of_day": 0, "bentrok_day": 0, "multi_day": 0},
    {"row_no": 22, "hours_eff": 8,  "pic_day_total": null, "other_tasks": null, "flag": "Tanpa PIC",     "first_of_day": 0, "bentrok_day": 0, "multi_day": 0},
    {"row_no": 23, "hours_eff": 8,  "pic_day_total": 10, "other_tasks": 1, "flag": "BENTROK (overload)", "first_of_day": 1, "bentrok_day": 1, "multi_day": 0},
    {"row_no": 24, "hours_eff": 2,  "pic_day_total": 10, "other_tasks": 1, "flag": "BENTROK (overload)", "first_of_day": 0, "bentrok_day": 0, "multi_day": 0},
    {"row_no": 25, "hours_eff": 0,  "pic_day_total": 0,  "other_tasks": 1, "flag": "Multi-task",         "first_of_day": 1, "bentrok_day": 0, "multi_day": 1},
    {"row_no": 27, "hours_eff": 0,  "pic_day_total": 0,  "other_tasks": 0, "flag": "OK",                 "first_of_day": 1, "bentrok_day": 0, "multi_day": 0}]'::jsonb,
  array['row_no']);

-- MPP Mapping: Task, Paruh 1, Paruh 2, Rentang (with "+1 UID"), Manual (Finish < Start keeps the dates), a missing
-- UID 2 voids the whole row, unreadable dates, Kosong. UID 10 appears twice: the first row wins.
select tests.rows_match('rules: plan rules',
  (select jsonb_agg(to_jsonb(x)) from private.ph_plan((select id from ru)) x where x.project_slot = 4),
  '[{"project_slot": 4, "type_slot": 1, "plan_start": "2026-11-01", "plan_finish": "2026-11-10", "plan_days": 10, "mpp_task": "Desain panel", "mpp_pct": 0.4, "plan_status": "OK"},
    {"project_slot": 4, "type_slot": 2, "plan_start": "2026-11-01", "plan_finish": "2026-11-05", "plan_days": 5,  "mpp_task": "Desain panel", "mpp_pct": 0.4, "plan_status": "OK"},
    {"project_slot": 4, "type_slot": 3, "plan_start": "2026-11-06", "plan_finish": "2026-11-10", "plan_days": 5,  "mpp_task": "Desain panel", "mpp_pct": 0.4, "plan_status": "OK"},
    {"project_slot": 4, "type_slot": 4, "plan_start": "2026-11-01", "plan_finish": "2026-12-31", "plan_days": 61, "mpp_task": "Desain panel (+1 UID)", "mpp_pct": 0.4, "plan_status": "OK"},
    {"project_slot": 4, "type_slot": 5, "plan_start": "2026-12-05", "plan_finish": "2026-12-01", "plan_days": -3, "mpp_task": null, "mpp_pct": null, "plan_status": "Finish < Start"},
    {"project_slot": 4, "type_slot": 6, "plan_start": null, "plan_finish": null, "plan_days": null, "mpp_task": "Desain panel", "mpp_pct": 0.4, "plan_status": "UID tidak ada di MPP Data"},
    {"project_slot": 4, "type_slot": 7, "plan_start": null, "plan_finish": null, "plan_days": null, "mpp_task": "Rusak", "mpp_pct": 0, "plan_status": "Tanggal MPP tidak terbaca"},
    {"project_slot": 4, "type_slot": 8, "plan_start": null, "plan_finish": null, "plan_days": null, "mpp_task": null, "mpp_pct": null, "plan_status": "Kosong"}]'::jsonb,
  array['project_slot', 'type_slot']);

select tests.rows_match('rules: per project × work type',
  (select jsonb_agg(to_jsonb(t)) from private.ph_calc_types((select id from ru), '2026-11-30') t),
  '[{"project_slot": 1, "type_slot": 1, "actual": 80, "pct_used": 0.8,  "quota_alert": "Waspada", "status": "Berjalan", "progress": 0, "progress_entered": 0, "idx": null, "eac": null, "projection": null, "prog_vs_hours": "Progress belum diisi", "pic_last": "Ana", "n_pics": 1},
    {"project_slot": 1, "type_slot": 2, "actual": 95, "pct_used": 0.95, "quota_alert": "Kritis",  "status": "Berjalan", "progress": 0.5, "earned": 50, "idx": 0.526315789473684, "eac": 190, "projection": 90, "prog_vs_hours": "Tidak sebanding"},
    {"project_slot": 1, "type_slot": 3, "actual": 50, "pct_used": 0.5,  "quota_alert": "Aman",    "progress": 0.5, "earned": 50, "idx": 1, "eac": 100, "projection": 0, "prog_vs_hours": "Sebanding"},
    {"project_slot": 1, "type_slot": 4, "actual": 5,  "pct_used": 0.05, "quota_alert": "Aman",    "progress": 0.2, "earned": 20, "idx": 4, "eac": 25, "projection": -75, "prog_vs_hours": "Belum dinilai (jam < 10%)"},
    {"project_slot": 1, "type_slot": 5, "allocated": 0, "actual": 8, "pct_used": 0, "quota_alert": "-", "status": "Berjalan", "prog_vs_hours": "Jam tanpa allocated"},
    {"project_slot": 1, "type_slot": 6, "allocated": 0, "actual": 0, "quota_alert": "-", "status": "Belum Mulai", "prog_vs_hours": "-"},
    {"project_slot": 1, "type_slot": 7, "allocated": 40, "actual": 0, "pct_used": 0, "quota_alert": "Aman", "status": "Belum Mulai", "progress": 0.2, "earned": 8, "progress_entered": 1, "idx": null, "eac": 0, "projection": -40, "prog_vs_hours": "Progress tanpa jam (cek log)"},
    {"project_slot": 1, "type_slot": 8, "allocated": 0, "actual": 0, "status": "Belum Mulai", "first_log": "2026-11-25", "actual_start": "2026-11-25", "pic_last": "Citra", "n_pics": 1, "prog_vs_hours": "-"},
    {"project_slot": 2, "type_slot": 1, "actual": 60, "pct_used": 0.6, "quota_alert": "Aman", "progress": 0.5, "idx": 0.833333333333333, "eac": 120, "projection": 20, "prog_vs_hours": "Waspada"},
    {"project_slot": 2, "type_slot": 2, "actual": 12, "pct_used": 1.2, "quota_alert": "OVER QUOTA", "status": "Selesai", "progress": 1, "earned": 10, "actual_finish": "2026-11-11", "eac": 12, "projection": 2, "prog_vs_hours": "Waspada"},
    {"project_slot": 4, "type_slot": 1, "actual_start": "2026-11-03", "actual_finish": "2026-11-03", "status_start": "Terlambat 2 hr", "status_finish": "Tepat waktu", "status": "Selesai", "idx": 5, "prog_vs_hours": "Sebanding"},
    {"project_slot": 4, "type_slot": 2, "status_start": "Tepat waktu", "status_finish": "Terlambat 25 hr (belum selesai)", "prog_vs_hours": "Progress belum diisi"},
    {"project_slot": 4, "type_slot": 3, "status_start": "Tepat waktu", "status_finish": "Terlambat 20 hr (belum selesai)"},
    {"project_slot": 4, "type_slot": 4, "actual_start": null, "status_start": "Terlambat 29 hr (belum mulai)", "status_finish": "Belum jatuh tempo", "status": "Belum Mulai", "prog_vs_hours": "Belum mulai"},
    {"project_slot": 4, "type_slot": 5, "status_start": "Belum jatuh tempo", "status_finish": "Belum jatuh tempo"},
    {"project_slot": 4, "type_slot": 6, "status_start": "-", "status_finish": "-"},
    {"project_slot": 5, "type_slot": 1, "actual": 20, "pic_last": "Budi", "n_pics": 2},
    {"project_slot": 5, "type_slot": 2, "actual": 6, "pic_last": "Budi", "n_pics": 2},
    {"project_slot": 6, "type_slot": 1, "status": "Selesai", "progress": 1, "earned": 40, "progress_entered": 1, "actual_finish": "2026-11-24", "idx": 5, "eac": 8, "projection": -32, "prog_vs_hours": "Sebanding"}]'::jsonb,
  array['project_slot', 'type_slot']);

select tests.rows_match('rules: per project (HEALTH, alarms and their words)',
  (select jsonb_agg(to_jsonb(x)) from private.ph_calc_projects((select id from ru), '2026-11-30') x),
  ('[{"slot": 1, "allocated": 440, "actual": 238, "pct_used": 0.540909090909091, "progress": 0.290909090909091, "earned": 128, "idx": 0.853333333333333, "eac": null, "projection": null,
      "prog_vs_hours": "Waspada", "n_done": 0, "over_kritis": 1, "late": 0, "bentrok": 3, "health": "WASPADA", "alarms": 6,
      "alarm_text": "WASPADA — 1 tipe pekerjaan quota kritis\nWASPADA — Progress perlu dicek (indeks 0.85)\nWASPADA — 1 tipe progress tidak sebanding\nWASPADA — 3 entri log saat PIC bentrok\nWASPADA — 1 tipe sudah ada jam, progress belum diisi\nWASPADA — 1 tipe ada jam tanpa allocated"},
     {"slot": 2, "allocated": 110, "actual": 72, "progress": 0.545454545454545, "idx": 0.833333333333333, "eac": 132, "projection": 22, "prog_vs_hours": "Waspada", "n_done": 1, "bentrok": 2, "health": "KRITIS", "alarms": 4,
      "alarm_text": "KRITIS — 1 tipe pekerjaan OVER QUOTA\nKRITIS — Proyeksi overrun +22 h\nWASPADA — Progress perlu dicek (indeks 0.83)\nWASPADA — 2 entri log saat PIC bentrok"},
     {"slot": 3, "allocated": 200, "actual": 24, "progress": 0.1, "earned": 20, "idx": null, "eac": 100, "projection": -100, "prog_vs_hours": "Sebanding", "health": "WASPADA", "alarms": 2,
      "alarm_text": "WASPADA — 1 entri log saat PIC bentrok\nWASPADA — 1 tipe sudah ada jam, progress belum diisi"},
     {"slot": 4, "allocated": 240, "actual": 16, "progress": 0.166666666666667, "idx": 5, "eac": null, "prog_vs_hours": "Belum dinilai (jam < 10%)", "n_done": 1, "late": 4, "health": "WASPADA", "alarms": 2,
      "alarm_text": "WASPADA — 4 jadwal start/finish terlambat\nWASPADA — 2 tipe sudah ada jam, progress belum diisi"},
     {"slot": 5, "allocated": 80, "actual": 26, "bentrok": 2, "health": "WASPADA", "alarms": 2},
     {"slot": 6, "allocated": 40, "actual": 8, "progress": 1, "idx": 5, "eac": 8, "projection": -32, "prog_vs_hours": "Sebanding", "n_done": 1, "health": "ON TRACK", "alarms": 0, "alarm_text": "Tidak ada alarm"},
     {"slot": 7, "allocated": 40, "actual": 0, "idx": null, "eac": null, "prog_vs_hours": "Belum mulai", "health": "Belum mulai", "alarms": 0, "alarm_text": "Tidak ada alarm"},
     {"slot": 8, "allocated": 10, "actual": 12, "pct_used": 1.2, "prog_vs_hours": "Progress belum diisi", "health": "KRITIS", "alarms": 3,
      "alarm_text": "KRITIS — Over quota total (120% dari allocated)\nKRITIS — 1 tipe pekerjaan OVER QUOTA\nWASPADA — 1 tipe sudah ada jam, progress belum diisi"},
     {"slot": 9, "name": "Project 9", "allocated": 0, "actual": 0, "prog_vs_hours": "-", "health": "Tidak aktif", "alarms": 0, "alarm_text": "-", "active": false}]')::jsonb,
  array['slot']);

-- Excel's TEXT() formats used in the alarm words.
select tests.eq('TEXT(x,"#,##0")', private.ph_xl_int(1400.4), '1,400');
select tests.eq('TEXT(x,"#,##0") negative', private.ph_xl_int(-156), '-156');
select tests.eq('TEXT(x,"0%")', private.ph_xl_pct(1.2), '120%');
select tests.eq('TEXT(x,"0.00") rounds half away from zero', private.ph_xl_dec2(0.125), '0.13');

-- Reference date: Setup C7 when filled, otherwise today in Asia/Jakarta.
select tests.eq('ref date = Setup C7', private.ph_ref_date((select id from ru)), date '2026-11-30');
select tests.login('00000000-0000-0000-0000-000000000002');
create temp table rules_up2 as select public.ph_upload(jsonb_set((select p from rules_payload), '{settings,manual_ref_date}', 'null')) as r;
select tests.logout();
select tests.eq('ref date = today in Asia/Jakarta when C7 is empty',
  private.ph_ref_date((select (r ->> 'upload_id')::bigint from rules_up2)), (now() at time zone 'Asia/Jakarta')::date);
