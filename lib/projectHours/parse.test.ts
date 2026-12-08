import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { parseWorkbook, planDates } from './parse';
import { buildWorkbook, d, DEFAULT_TYPES } from './testWorkbook';

const FILE = { name: 'Project_Hour_Tracker_test.xlsx', modifiedAt: new Date('2026-11-30T10:55:00Z'), size: 12345 };
const TODAY = '2026-12-01';
const ALPHA = { name: 'Alpha', alloc: [0, 40, 0, 80, 200, 200, 80, 104], remarks: [null, 'IO selesai', null, null, null, null, 'FAT di site'], note: 'Cek jam IO' };
const BETA = { name: 'Beta', alloc: [0, 40, 0, 80, 160, 160, 40, 56] };
const codes = (issues: { code: string }[]) => issues.map(i => i.code);
const issue = (issues: { code: string; rows?: number[]; message: string }[], code: string) => issues.find(i => i.code === code);

describe('parseWorkbook: Setup', () => {
  it('reads the settings, work types, PICs, all 20 project slots with allocations, remarks and management notes', async () => {
    const wb = await buildWorkbook({ projects: [ALPHA, BETA], pics: ['Dina', 'Bagas'] });
    const { payload, errors } = parseWorkbook(wb, FILE, TODAY);
    expect(errors).toEqual([]);
    expect(payload.settings).toEqual({
      hours_per_day: 8, warn_pct: 0.75, crit_pct: 0.9, manual_ref_date: null, workdays_per_week: 5,
      index_ok: 0.9, index_warn: 0.75, index_min_used: 0.1, overrun_pct: 0.1, progress_options: [0, 0.2, 0.5, 0.8, 1],
    });
    expect(payload.work_types).toEqual(DEFAULT_TYPES.map((name, i) => ({ slot: i + 1, name })));
    expect(payload.pics).toEqual([{ slot: 1, name: 'Dina' }, { slot: 2, name: 'Bagas' }]);
    expect(payload.projects).toHaveLength(20);
    expect(payload.projects[0]).toEqual({ slot: 1, name: 'Alpha', mgmt_note: 'Cek jam IO' });
    expect(payload.projects[2]).toEqual({ slot: 3, name: 'Project 3', mgmt_note: null });
    expect(payload.allocations).toHaveLength(160);
    expect(payload.allocations.find(a => a.project_slot === 1 && a.type_slot === 2)).toEqual({ project_slot: 1, type_slot: 2, hours: 40, remark: 'IO selesai' });
    expect(payload.allocations.find(a => a.project_slot === 1 && a.type_slot === 7)?.remark).toBe('FAT di site');
    expect(payload.allocations.find(a => a.project_slot === 1 && a.type_slot === 1)?.hours).toBe(0);
    expect(payload.check_ref_date).toBe('2026-11-30');
    expect(payload.file).toEqual({ name: FILE.name, modified_at: '2026-11-30T10:55:00.000Z', size: 12345 });
    expect(payload.version).toBe(1);
  });

  it('reads a manual reference date in C7', async () => {
    const wb = await buildWorkbook({ projects: [ALPHA], settings: { C7: d(2026, 11, 15) } });
    expect(parseWorkbook(wb, FILE, TODAY).payload.settings.manual_ref_date).toBe('2026-11-15');
  });

  it('refuses the file when a setting the maths needs is not a number', async () => {
    const wb = await buildWorkbook({ projects: [ALPHA], settings: { C4: 'delapan' } });
    const { errors } = parseWorkbook(wb, FILE, TODAY);
    expect(codes(errors)).toContain('bad_setting');
    expect(issue(errors, 'bad_setting')?.message).toContain('C4');
  });

  it('warns when two project slots have the same name', async () => {
    const wb = await buildWorkbook({ projects: [ALPHA, { ...BETA, name: 'alpha ' }] });
    expect(codes(parseWorkbook(wb, FILE, TODAY).warnings)).toContain('setup_dup');
  });
});

describe('parseWorkbook: Log Harian', () => {
  it('reads every filled row from row 6, with dates as dates, serials or text, and Setup spellings for names', async () => {
    const wb = await buildWorkbook({
      projects: [ALPHA, BETA], pics: ['Dina', 'Bagas'],
      log: [
        [d(2026, 9, 14), 'Alpha', 'IO List & Load List', 'Dina'],
        [46279, 'alpha', 'io list & load list', 'bagas', 4, '50%', 'ya', 'catatan'],
        ['15/09/2026', ' Beta ', 'FAT', 'Dina', null, 1, 'Ya'],
        [null, null, null, null],
        [d(2026, 9, 16), 'Beta', 'FAT', 'Budi'],
      ],
    });
    const { payload, errors, warnings } = parseWorkbook(wb, FILE, TODAY);
    expect(errors).toEqual([]);
    expect(payload.log.map(r => r.row_no)).toEqual([6, 7, 8, 10]);
    expect(payload.log[0]).toEqual({ row_no: 6, work_date: '2026-09-14', project: 'Alpha', work_type: 'IO List & Load List', pic: 'Dina', hours: null, progress: null, done: false, note: null });
    expect(payload.log[1]).toEqual({ row_no: 7, work_date: '2026-09-14', project: 'Alpha', work_type: 'IO List & Load List', pic: 'Bagas', hours: 4, progress: 0.5, done: true, note: 'catatan' });
    expect(payload.log[2]).toMatchObject({ row_no: 8, work_date: '2026-09-15', project: 'Beta', work_type: 'FAT', progress: 1, done: true });
    expect(payload.log[3]).toMatchObject({ row_no: 10, pic: 'Budi' });
    expect(issue(warnings, 'name_case')?.rows).toEqual([7, 8]);
    expect(issue(warnings, 'name_case')?.message).toContain('bagas → Bagas');
    expect(issue(warnings, 'pic_unknown')?.rows).toEqual([10]);
    expect(issue(warnings, 'pic_unknown')?.message).toContain('Budi');
  });

  it('refuses the file when a log date cannot be read, naming the rows', async () => {
    const wb = await buildWorkbook({ projects: [ALPHA], log: [[d(2026, 9, 14), 'Alpha', 'FAT', 'Dina'], ['besok', 'Alpha', 'FAT', 'Dina']] });
    const { errors } = parseWorkbook(wb, FILE, TODAY);
    expect(issue(errors, 'log_date')?.rows).toEqual([7]);
  });

  it('refuses the file when a log project or work type is not in Setup', async () => {
    const wb = await buildWorkbook({ projects: [ALPHA], log: [[d(2026, 9, 14), 'Gamma', 'FAT', 'Dina'], [d(2026, 9, 14), 'Alpha', 'Desain', 'Dina']] });
    const { errors } = parseWorkbook(wb, FILE, TODAY);
    expect(issue(errors, 'log_project')?.rows).toEqual([6]);
    expect(issue(errors, 'log_project')?.message).toContain('Gamma');
    expect(issue(errors, 'log_type')?.rows).toEqual([7]);
  });

  it('keeps rows without project or type (Excel counts them as 0 h) and rows without a date, with a warning', async () => {
    const wb = await buildWorkbook({ projects: [ALPHA], pics: ['Dina'], log: [[d(2026, 9, 14), null, null, 'Dina'], [null, 'Alpha', 'FAT', 'Dina']] });
    const { payload, errors, warnings } = parseWorkbook(wb, FILE, TODAY);
    expect(errors).toEqual([]);
    expect(payload.log).toHaveLength(2);
    expect(issue(warnings, 'log_blank')?.rows).toEqual([6]);
    expect(issue(warnings, 'log_no_date')?.rows).toEqual([7]);
  });

  it('warns when the log is nearly full (more than 1,900 of its 2,000 rows)', async () => {
    const wb = await buildWorkbook({ projects: [ALPHA], logStartRow: 1910, log: [[d(2026, 9, 14), 'Alpha', 'FAT', 'Dina']] });
    expect(codes(parseWorkbook(wb, FILE, TODAY).warnings)).toContain('log_nearly_full');
  });

  it('refuses a file without Setup or Log Harian', async () => {
    expect(codes(parseWorkbook(await buildWorkbook({ omitSheets: ['Log Harian'] }), FILE, TODAY).errors)).toContain('no_log');
    expect(codes(parseWorkbook(await buildWorkbook({ omitSheets: ['Setup'] }), FILE, TODAY).errors)).toContain('no_setup');
  });
});

describe('parseWorkbook: MS Project data and mapping', () => {
  const mpp = {
    exportDate: d(2026, 11, 30),
    tasks: [
      [1413, '1.1', 'Panel', d(2026, 5, 27, 8), d(2026, 6, 2, 17), 1],
      [1414, '1.2', 'IO List', 'Wed 03/06/26 08:00', '30/06/2026', 0.5],
      [1414, '1.3', 'IO dobel', d(2026, 7, 1), d(2026, 7, 7), 0],
      [1500, '1.4', 'Tanggal rusak', 'segera', d(2026, 7, 7), 0],
    ] as [number, string, string, Date | string, Date | string, number][],
  };
  const map = [
    { project: 1, type: 1, rule: 'Task', uids: [1413] },
    { project: 1, type: 2, rule: 'Paruh 1', uids: [1414] },
    { project: 1, type: 3, rule: 'Task', uids: [9999] },
    { project: 1, type: 4, rule: 'Task', uids: [1500] },
    { project: 1, type: 5, rule: 'Manual', manual: [d(2026, 8, 1), null] as [Date, null] },
    { project: 1, type: 6, rule: 'task', uids: [1413] },
  ];

  it('reads the tasks with their dates, flags unreadable dates, and reads the export date', async () => {
    const { payload } = parseWorkbook(await buildWorkbook({ projects: [ALPHA], mpp, map }), FILE, TODAY);
    expect(payload.mpp.export_date).toBe('2026-11-30');
    expect(payload.mpp.tasks).toHaveLength(4);
    expect(payload.mpp.tasks[0]).toEqual({ row_no: 6, uid: 1413, wbs: '1.1', name: 'Panel', start: '2026-05-27', finish: '2026-06-02', pct: 1, dates_ok: true });
    expect(payload.mpp.tasks[1]).toMatchObject({ uid: 1414, start: '2026-06-03', finish: '2026-06-30', dates_ok: true });
    expect(payload.mpp.tasks[3]).toMatchObject({ uid: 1500, start: null, finish: '2026-07-07', dates_ok: false });
  });

  it('reads the 160 mapping rows by position (row = 5 + (project-1)*8 + (type-1))', async () => {
    const { payload } = parseWorkbook(await buildWorkbook({ projects: [ALPHA], mpp, map }), FILE, TODAY);
    expect(payload.mpp_map).toHaveLength(160);
    expect(payload.mpp_map.find(m => m.project_slot === 1 && m.type_slot === 2)).toEqual({ project_slot: 1, type_slot: 2, rule: 'Paruh 1', uid1: 1414, uid2: null, uid3: null, manual_start: null, manual_finish: null, predecessors: null, links: [] });
    expect(payload.mpp_map.find(m => m.project_slot === 1 && m.type_slot === 5)).toMatchObject({ rule: 'Manual', manual_start: '2026-08-01', manual_finish: null });
  });

  it('warns about duplicated UIDs, unreadable task dates, UIDs the mapping cannot find and mapping rows left without dates', async () => {
    const { warnings, counts } = parseWorkbook(await buildWorkbook({ projects: [ALPHA], mpp, map }), FILE, TODAY);
    expect(issue(warnings, 'mpp_dup')?.rows).toEqual([7, 8]);
    expect(issue(warnings, 'mpp_date')?.rows).toEqual([9]);
    expect(issue(warnings, 'mpp_uid_missing')?.message).toContain('9999');
    const noDates = issue(warnings, 'map_no_dates')!;
    expect(noDates.message).toContain('Alpha · Item List & Automation Configuration (UID tidak ada di MPP Data)');
    expect(noDates.message).toContain('Alpha · Function Analysis (Tanggal MPP tidak terbaca)');
    expect(noDates.message).toContain('Alpha · PLC Programming (Manual — tanggal belum lengkap)');
    expect(counts).toMatchObject({ mpp_tasks: 4, mpp_export_date: '2026-11-30', mapping_rows: 6, mapping_ok: 3 });
  });

  it('warns when the MS Project export is older than 14 days, or has no date', async () => {
    const old = await buildWorkbook({ projects: [ALPHA], mpp: { ...mpp, exportDate: d(2026, 11, 1) } });
    expect(issue(parseWorkbook(old, FILE, TODAY).warnings, 'mpp_old')?.message).toContain('30 hari');
    const none = await buildWorkbook({ projects: [ALPHA], mpp: { ...mpp, exportDate: null } });
    expect(codes(parseWorkbook(none, FILE, TODAY).warnings)).toContain('mpp_no_date');
  });
});

describe('parseWorkbook: MPP Mapping column P "Predecessors" (v24)', () => {
  const map = [
    { project: 1, type: 2, predecessors: '1' },
    { project: 1, type: 3, predecessors: '2FS+3d' },
    { project: 1, type: 4, predecessors: '3SS;9FS;x' },
    { project: 1, type: 6, predecessors: '7' },
    { project: 1, type: 7, predecessors: '6FF' },
    { project: 2, type: 2, predecessors: 'nonsense' },   // project 2 is an empty slot: no warning
  ];

  it('reads the links of each row and counts them for active projects', async () => {
    const { payload, counts } = parseWorkbook(await buildWorkbook({ projects: [ALPHA], map, v24: true }), FILE, TODAY);
    const row = (t: number) => payload.mpp_map.find(m => m.project_slot === 1 && m.type_slot === t)!;
    expect(row(2)).toMatchObject({ predecessors: '1', links: [{ from: 1, type: 'FS', lag_days: 0 }] });
    expect(row(3).links).toEqual([{ from: 2, type: 'FS', lag_days: 3 }]);
    expect(row(4)).toMatchObject({ predecessors: '3SS;9FS;x', links: [{ from: 3, type: 'SS', lag_days: 0 }] });
    expect(row(1)).toMatchObject({ predecessors: null, links: [] });
    expect(counts.links).toBe(3);
  });

  it('warns about bad items and loops (their links are left out) without blocking the upload', async () => {
    const { payload, errors, warnings } = parseWorkbook(await buildWorkbook({ projects: [ALPHA], map, v24: true }), FILE, TODAY);
    expect(errors).toEqual([]);
    const w = issue(warnings, 'map_links')!.message;
    expect(w).toContain('Alpha · Function Analysis (P8): "9FS": tipe 9 di luar 1–8');
    expect(w).toContain('Alpha · Function Analysis (P8): "x" tidak terbaca');
    expect(w).toContain('Alpha: link berputar antara tipe 6 → 7 → 6');
    expect(w).not.toContain('nonsense');
    expect(payload.mpp_map.find(m => m.project_slot === 1 && m.type_slot === 6)?.links).toEqual([]);
  });

  it('ignores column P when P4 is not "Predecessors" (workbook v23)', async () => {
    const { payload, warnings, counts } = parseWorkbook(await buildWorkbook({ projects: [ALPHA], map }), FILE, TODAY);
    expect(payload.mpp_map.every(m => m.predecessors === null && m.links.length === 0)).toBe(true);
    expect(codes(warnings)).not.toContain('map_links');
    expect(counts.links).toBe(0);
  });
});

describe('planDates: the MPP Mapping rules, as the workbook computes Plan Start / Plan Finish', () => {
  const tasks = new Map([
    [1, { start: '2026-06-01', finish: '2026-06-10', dates_ok: true }],
    [2, { start: '2026-05-20', finish: '2026-06-05', dates_ok: true }],
    [3, { start: '2026-06-08', finish: '2026-06-30', dates_ok: true }],
    [4, { start: null, finish: '2026-06-30', dates_ok: false }],
  ]);
  const row = (rule: string, uids: (number | null)[] = [], manual: [string | null, string | null] = [null, null]) =>
    ({ project_slot: 1, type_slot: 1, rule, uid1: uids[0] ?? null, uid2: uids[1] ?? null, uid3: uids[2] ?? null, manual_start: manual[0], manual_finish: manual[1] });

  it('Task takes the task as it is; Paruh 1 / Paruh 2 split it at ceil(days/2)', () => {
    expect(planDates(row('Task', [1]), tasks)).toEqual({ start: '2026-06-01', finish: '2026-06-10', status: 'OK' });
    expect(planDates(row('Paruh 1', [1]), tasks)).toEqual({ start: '2026-06-01', finish: '2026-06-05', status: 'OK' });
    expect(planDates(row('Paruh 2', [1]), tasks)).toEqual({ start: '2026-06-06', finish: '2026-06-10', status: 'OK' });
    expect(planDates(row('Paruh 1', [3]), tasks)).toEqual({ start: '2026-06-08', finish: '2026-06-19', status: 'OK' }); // 23 days → 12 + 11
  });

  it('Rentang spans the earliest start to the latest finish of up to three tasks', () => {
    expect(planDates(row('Rentang', [1, 2, 3]), tasks)).toEqual({ start: '2026-05-20', finish: '2026-06-30', status: 'OK' });
    expect(planDates(row('Rentang', [1]), tasks)).toEqual({ start: '2026-06-01', finish: '2026-06-10', status: 'OK' });
  });

  it('Manual uses the typed dates; Kosong and unknown rules give no dates', () => {
    expect(planDates(row('Manual', [], ['2026-07-01', '2026-07-03']), tasks)).toEqual({ start: '2026-07-01', finish: '2026-07-03', status: 'OK (manual)' });
    expect(planDates(row('Manual', [], ['2026-07-01', null]), tasks)).toEqual({ start: '2026-07-01', finish: null, status: 'Manual — tanggal belum lengkap' });
    expect(planDates(row('Manual', [], ['2026-07-05', '2026-07-01']), tasks).status).toBe('Finish < Start');
    expect(planDates(row('Kosong', [1]), tasks)).toEqual({ start: null, finish: null, status: 'Kosong' });
    expect(planDates(row('', [1]), tasks)).toEqual({ start: null, finish: null, status: 'Kosong' });
  });

  it('gives no dates when UID 1 is empty, any UID is missing, or any task date is unreadable — like the workbook', () => {
    expect(planDates(row('Task', []), tasks)).toEqual({ start: null, finish: null, status: 'UID 1 belum diisi' });
    expect(planDates(row('Task', [1, 99]), tasks)).toEqual({ start: null, finish: null, status: 'UID tidak ada di MPP Data' });
    expect(planDates(row('Task', [4]), tasks)).toEqual({ start: null, finish: null, status: 'Tanggal MPP tidak terbaca' });
    expect(planDates(row('Rentang', [1, 4]), tasks).status).toBe('Tanggal MPP tidak terbaca');
  });
});

describe('parseWorkbook: the workbook\'s own Ringkasan results (for the check table)', () => {
  it('reads D:R of the 20 project rows, with "1 / 8" as 1 and text results kept', async () => {
    const wb = await buildWorkbook({
      projects: [ALPHA, BETA],
      ringkasan: { 1: { D: 704, E: 168, F: 0.2386, G: 0.0568, H: 40, I: 0.5, J: '-', K: '-', L: '1 / 8', M: 1, N: 6, O: 5, P: 'Tidak sebanding', Q: 'KRITIS', R: 6 } },
    });
    const { payload } = parseWorkbook(wb, FILE, TODAY);
    expect(payload.workbook_check).toHaveLength(20);
    expect(payload.workbook_check[0]).toEqual({
      slot: 1, name: 'Alpha', allocated: 704, actual: 168, pct_used: 0.2386, progress: 0.0568, earned: 40, index: 0.5,
      eac: '-', projection: '-', done: 1, over_kritis: 1, late: 6, bentrok: 5, prog_vs_hours: 'Tidak sebanding', health: 'KRITIS', alarms: 6,
    });
    expect(payload.workbook_check[1]).toMatchObject({ slot: 2, name: 'Beta', allocated: null, health: null });
  });

  it('reads a cached result of 0 as 0 (exceljs leaves `result` out of the value when it is 0)', async () => {
    const wb = await buildWorkbook({ projects: [ALPHA], ringkasan: { 1: { D: 704, E: 0, M: 0, O: 0, G: 0 } } });
    expect(parseWorkbook(wb, FILE, TODAY).payload.workbook_check[0]).toMatchObject({ allocated: 704, actual: 0, over_kritis: 0, bentrok: 0, progress: 0 });
  });

  it('counts log rows, projects, active projects (allocated or logged) and PICs', async () => {
    const wb = await buildWorkbook({ projects: [ALPHA, BETA, { name: 'Gamma' }], pics: ['Dina', 'Bagas', 'Tito'], log: [[d(2026, 9, 14), 'Gamma', 'FAT', 'Dina']] });
    expect(parseWorkbook(wb, FILE, TODAY).counts).toMatchObject({ log_rows: 1, projects: 20, active_projects: 3, pics: 3 });
  });
});

// Workbook v23 is a client file: it is never committed. This runs when the file is on this PC.
const V23 = [process.env.PH_WORKBOOK, 'ms-projects/Project_Hour_Tracker_Dashboard_Automation_v23.xlsx', '../dashBoc/Project_Hour_Tracker_Dashboard_Automation_v23.xlsx']
  .filter((p): p is string => Boolean(p)).map(p => path.resolve(p)).find(p => existsSync(p));

describe.skipIf(!V23)('parseWorkbook: workbook v23 (local file)', () => {
  it('reads v23 without errors and with the expected counts and cached results', async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(readFileSync(V23!) as unknown as ArrayBuffer);
    const result = parseWorkbook(wb, { name: path.basename(V23!), modifiedAt: null, size: 3173389 }, '2026-12-01');
    if (process.env.PH_PAYLOAD_OUT) writeFileSync(process.env.PH_PAYLOAD_OUT, JSON.stringify(result.payload));
    expect(result.errors).toEqual([]);
    expect(result.counts).toMatchObject({ log_rows: 89, projects: 20, active_projects: 6, pics: 7, mpp_tasks: 487, mpp_export_date: '2026-11-30', mapping_rows: 47, mapping_ok: 47 });
    expect(result.payload.check_ref_date).toBe('2026-11-30');
    expect(issue(result.warnings, 'name_case')?.message).toContain('bagas → Bagas');
    const check = result.payload.workbook_check.slice(0, 6).map(c => [c.name, c.allocated, c.actual, c.done, c.over_kritis, c.late, c.bentrok, c.prog_vs_hours, c.health, c.alarms]);
    expect(check).toEqual([
      ['Paragon', 704, 168, 1, 1, 6, 5, 'Tidak sebanding', 'KRITIS', 6],
      ['IFF', 704, 164, 3, 1, 14, 5, 'Sebanding', 'KRITIS', 4],
      ['Henkel', 536, 228, 0, 2, 6, 7, 'Progress belum diisi', 'KRITIS', 4],
      ['Egypt', 536, 144, 0, 2, 12, 4, 'Progress belum diisi', 'KRITIS', 5],
      ['Montreal #1', 704, 0, 0, 0, 11, 0, 'Belum mulai', 'WASPADA', 1],
      ['Montreal #2', 704, 0, 0, 0, 11, 0, 'Belum mulai', 'WASPADA', 1],
    ]);
  }, 60_000);
});

// Workbook v24 = v23 + MPP Mapping column P (empty). It must read exactly like v23.
const V24 = ['ms-projects/Project_Hour_Tracker_Dashboard_Automation_v24.xlsx', '../dashBoc/Project_Hour_Tracker_Dashboard_Automation_v24.xlsx']
  .map(p => path.resolve(p)).find(p => existsSync(p));

describe.skipIf(!V23 || !V24)('parseWorkbook: workbook v24 (local file)', () => {
  // v24 is the working copy now (its Log Harian was cleared on 2 Dec), so only the structure is compared with v23.
  it('reads v24 like v23: column P is recognised, and the sheets read the same way', async () => {
    const read = async (file: string) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(readFileSync(file) as unknown as ArrayBuffer);
      return parseWorkbook(wb, { name: 'x.xlsx', modifiedAt: null, size: 1 }, '2026-12-01');
    };
    const [a, b] = await Promise.all([read(V23!), read(V24!)]);
    expect(b.errors).toEqual([]);
    const pa = a.payload as unknown as Record<string, unknown[]>, pb = b.payload as unknown as Record<string, unknown[]>;
    expect(Object.keys(pb).sort()).toEqual(Object.keys(pa).sort());
    const rows = (x: unknown[]) => (x as { project_slot: number; type_slot: number }[]).map(r => `${r.project_slot}/${r.type_slot}`);
    expect(rows(pb.mpp_map)).toEqual(rows(pa.mpp_map));
    expect(typeof b.counts.links).toBe('number');
  }, 60_000);
});
