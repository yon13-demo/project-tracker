import { describe, expect, it } from 'vitest';
import {
  periodOf, periodRange,
  earnedByWeek, filterData, filtersFromParams, filtersToParams, fmtH, fmtNum, fmtPctF, hoursGapNote, initials,
  mondayOf, picDays, planFinish, sortProjects, stage, urgencyRank, weeklyHours, type PhData, type PhProject, type PhTypeRow,
} from './explorer';

const type = (slot: number, patch: Partial<PhTypeRow> = {}): PhTypeRow => ({
  slot, name: `T${slot}`, allocated: 40, actual: 0, remaining: 40, pct_used: 0, status: 'Belum Mulai', quota_alert: 'Aman',
  progress: 0, earned: 0, idx: null, eac: null, projection: null, prog_vs_hours: 'Belum mulai', pic_last: null, n_pics: 0,
  man_days: 0, first_log: null, last_log: null, plan_start: null, plan_finish: null, plan_status: 'Kosong', mpp_task: null,
  mpp_pct: null, actual_start: null, actual_finish: null, status_start: '-', status_finish: '-', ...patch,
});
const project = (slot: number, patch: Partial<PhProject> = {}): PhProject => ({
  slot, name: `P${slot}`, code: null, client: null, health: 'ON TRACK', alarms: 0, n_kritis_alarms: 0, n_waspada_alarms: 0,
  alarm_list: [], allocated: 320, actual: 0, pct_used: 0, progress: 0, earned: 0, idx: null, eac: null, projection: null,
  n_done: 0, n_over: 0, n_kritis: 0, late: 0, bentrok: 0, prog_vs_hours: 'Belum mulai', plan_start: null, plan_finish: null,
  pics: [], types: Array.from({ length: 8 }, (_, i) => type(i + 1)), ...patch,
});

describe('formatting (Indonesian, like the rest of Weave)', () => {
  it('writes hours with a dot for thousands and percentages with a comma', () => {
    expect(fmtNum(3888)).toBe('3.888');
    expect(fmtH(3888)).toBe('3.888 h');
    expect(fmtH(9.5)).toBe('9,5 h');
    expect(fmtPctF(0.09259)).toBe('9,3%');
    expect(fmtPctF(0.2386)).toBe('24%');
    expect(fmtPctF(0)).toBe('0%');
    expect(fmtPctF(null)).toBe('–');
  });
  it('makes initials for avatars', () => {
    expect(initials('Dina')).toBe('DI');
    expect(initials('Andi Wijaya')).toBe('AW');
    expect(initials('')).toBe('?');
  });
});

describe('stage: the 8 work types as dots, and the current one', () => {
  it('marks done, running and not started, skipping types with no hours and no allocation', () => {
    const p = project(1, { types: [
      type(1, { allocated: 0 }), type(2, { status: 'Selesai' }), type(3, { status: 'Berjalan', actual: 8 }), type(4), type(5), type(6), type(7), type(8),
    ] });
    const s = stage(p);
    expect(s.dots).toEqual(['none', 'done', 'run', 'todo', 'todo', 'todo', 'todo', 'todo']);
    expect(s.current?.slot).toBe(3);
    expect(s.label).toBe('Tahap 3 dari 8');
  });
  it('takes the first type not started when nothing is running, and says so when all are done', () => {
    expect(stage(project(1, { types: [type(1, { status: 'Selesai' }), type(2), ...[3, 4, 5, 6, 7, 8].map(i => type(i))] })).current?.slot).toBe(2);
    const done = stage(project(1, { types: Array.from({ length: 8 }, (_, i) => type(i + 1, { status: 'Selesai' })) }));
    expect(done.current).toBeNull();
    expect(done.label).toBe('Semua tahap selesai');
  });
});

describe('hoursGapNote: hours used against progress', () => {
  it('says how far progress is behind the hours, in points', () => {
    expect(hoursGapNote(project(1, { pct_used: 0.2386, progress: 0.0568 }))).toEqual({ behind: true, text: '18% di belakang progress' });
  });
  it('says "di depan" when progress is ahead of the hours', () => {
    expect(hoursGapNote(project(1, { pct_used: 0.2330, progress: 0.4545 }))).toEqual({ behind: false, text: '22% di depan progress' });
  });
  it('is quiet before any hours', () => {
    expect(hoursGapNote(project(1, { pct_used: 0, progress: 0 }))).toEqual({ behind: false, text: 'Belum ada jam' });
  });
});

describe('planFinish: the T&C plan finish shown on a card', () => {
  it('uses Test and Commissioning (type 8), or "Terlambat N hr" when it is late', () => {
    expect(planFinish(project(1, { types: [...[1, 2, 3, 4, 5, 6, 7].map(i => type(i)), type(8, { plan_finish: '2027-01-30' })] })))
      .toEqual({ late: false, text: '30 Jan 27', date: '2027-01-30' });
    expect(planFinish(project(1, { types: [...[1, 2, 3, 4, 5, 6, 7].map(i => type(i)), type(8, { plan_finish: '2026-11-24', status_finish: 'Terlambat 6 hr (belum selesai)' })] })))
      .toEqual({ late: true, text: 'Terlambat 6 hr', date: '2026-11-24' });
  });
  it('falls back to the latest plan finish of any type, or a dash', () => {
    expect(planFinish(project(1, { plan_finish: '2026-12-31' })).text).toBe('31 Des 26');
    expect(planFinish(project(1)).text).toBe('–');
  });
});

describe('ordering projects', () => {
  const list = [
    project(1, { name: 'Montreal', health: 'WASPADA', alarms: 1, allocated: 704, progress: 0 }),
    project(2, { name: 'Paragon', health: 'KRITIS', alarms: 6, allocated: 704, progress: 0.057, pct_used: 0.24 }),
    project(3, { name: 'IFF', health: 'KRITIS', alarms: 4, allocated: 704, progress: 0.45, pct_used: 0.23 }),
    project(4, { name: 'Henkel', health: 'ON TRACK', alarms: 0, allocated: 536, progress: 0.2, plan_finish: '2026-12-29' }),
  ];
  it('puts the most urgent first: KRITIS, then WASPADA, then more alarms', () => {
    expect([...list].sort((a, b) => urgencyRank(a) - urgencyRank(b)).map(p => p.name)).toEqual(['Paragon', 'IFF', 'Montreal', 'Henkel']);
  });
  it('sorts by alarms, progress, allocated or nearest finish', () => {
    expect(sortProjects(list, 'alarms').map(p => p.name)).toEqual(['Paragon', 'IFF', 'Montreal', 'Henkel']);
    expect(sortProjects(list, 'progress').map(p => p.name)).toEqual(['IFF', 'Henkel', 'Paragon', 'Montreal']);
    expect(sortProjects(list, 'allocated').map(p => p.name)).toEqual(['Montreal', 'Paragon', 'IFF', 'Henkel']);
    expect(sortProjects(list, 'finish').map(p => p.name)[0]).toBe('Henkel');
  });
});

describe('filters kept in the URL', () => {
  it('round-trips through URL parameters, leaving empty ones out', () => {
    const f = { q: 'para', project: [1, 3], type: [5], pic: ['Dina'], health: ['KRITIS'], from: '2026-11-01', to: '', asOf: '2026-11-30' };
    const params = filtersToParams(f);
    expect(params.toString()).toBe('q=para&project=1%2C3&type=5&pic=Dina&health=KRITIS&from=2026-11-01&asof=2026-11-30');
    expect(filtersFromParams(params)).toEqual({ ...f, to: '' });
    expect(filtersFromParams(new URLSearchParams(''))).toEqual({ q: '', project: [], type: [], pic: [], health: [], from: '', to: '', asOf: '' });
  });

  it('filters projects, their types, the log and the PICs together', () => {
    const data = {
      projects: [project(1, { name: 'Paragon', health: 'KRITIS' }), project(2, { name: 'IFF', health: 'WASPADA' })],
      log: [
        { row_no: 6, date: '2026-11-02', project: 'Paragon', work_type: 'T2', pic: 'Dina', hours: 8, hours_entered: null, progress: null, done: false, note: null, flag: 'OK' },
        { row_no: 7, date: '2026-11-20', project: 'IFF', work_type: 'T5', pic: 'Bagas', hours: 8, hours_entered: null, progress: null, done: false, note: null, flag: 'OK' },
        { row_no: 8, date: '2026-11-21', project: 'Paragon', work_type: 'T5', pic: 'Bagas', hours: 4, hours_entered: 4, progress: null, done: false, note: null, flag: 'OK' },
      ],
      pics: [{ name: 'Dina' }, { name: 'Bagas' }],
      work_types: Array.from({ length: 8 }, (_, i) => ({ slot: i + 1, name: `T${i + 1}` })),
    } as unknown as PhData;
    const none = { q: '', project: [], type: [], pic: [], health: [], from: '', to: '', asOf: '' };
    expect(filterData(data, { ...none, health: ['KRITIS'] }).projects.map(p => p.name)).toEqual(['Paragon']);
    expect(filterData(data, { ...none, health: ['KRITIS'] }).log.map(l => l.row_no)).toEqual([6, 8]);
    expect(filterData(data, { ...none, q: 'iff' }).projects.map(p => p.name)).toEqual(['IFF']);
    const byType = filterData(data, { ...none, type: [5] });
    expect(byType.log.map(l => l.row_no)).toEqual([7, 8]);
    expect(byType.projects[0].types.map(t => t.slot)).toEqual([5]);
    expect(filterData(data, { ...none, pic: ['Bagas'] }).log.map(l => l.row_no)).toEqual([7, 8]);
    expect(filterData(data, { ...none, pic: ['Bagas'] }).pics.map(p => p.name)).toEqual(['Bagas']);
    expect(filterData(data, { ...none, from: '2026-11-10', to: '2026-11-20' }).log.map(l => l.row_no)).toEqual([7]);
  });
});

describe('weekly series (Laporan, Ringkasan)', () => {
  const log = [
    { row_no: 6, date: '2026-11-02', project: 'A', work_type: 'T1', pic: 'Dina', hours: 8, hours_entered: null, progress: 0.5, done: false, note: null, flag: 'OK' },
    { row_no: 7, date: '2026-11-04', project: 'A', work_type: 'T1', pic: 'Dina', hours: 8, hours_entered: null, progress: null, done: false, note: null, flag: 'OK' },
    { row_no: 8, date: '2026-11-10', project: 'A', work_type: 'T1', pic: 'Bagas', hours: 4, hours_entered: 4, progress: null, done: true, note: null, flag: 'OK' },
  ] as PhData['log'];
  it('finds the Monday of a date', () => {
    expect(mondayOf('2026-11-30')).toBe('2026-11-30');
    expect(mondayOf('2026-12-06')).toBe('2026-11-30');
    expect(mondayOf('2026-11-04')).toBe('2026-11-02');
  });
  it('sums logged hours per week', () => {
    expect(weeklyHours(log, ['2026-10-26', '2026-11-02', '2026-11-09'])).toEqual([0, 16, 4]);
  });
  it('earned hours per week: allocated × the highest progress reached by the end of that week (Selesai = 100%)', () => {
    const projects = [project(1, { name: 'A', types: [type(1, { allocated: 100 }), ...[2, 3, 4, 5, 6, 7, 8].map(i => type(i))] })];
    expect(earnedByWeek(projects, log, ['2026-10-26', '2026-11-02', '2026-11-09'])).toEqual([0, 50, 100]);
  });
  it('lays out a PIC\'s week as days with project × type blocks', () => {
    const days = picDays(log, 'Dina', '2026-11-02', 5);
    expect(days.map(d => d.date)).toEqual(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06']);
    expect(days[0].blocks).toEqual([{ project: 'A', work_type: 'T1', hours: 8, flag: 'OK' }]);
    expect(days[1].blocks).toEqual([]);
    expect(days[0].hours).toBe(8);
  });
});

describe('periodRange / periodOf: the period presets of the filter bar', () => {
  const today = '2026-12-08';
  it('month, last month, quarter, next quarter, year, next year', () => {
    expect(periodRange('bulan-ini', today)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodRange('bulan-lalu', today)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(periodRange('kuartal-ini', today)).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(periodRange('kuartal-depan', today)).toEqual({ from: '2027-01-01', to: '2027-03-31' });
    expect(periodRange('tahun-ini', today)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(periodRange('tahun-depan', today)).toEqual({ from: '2027-01-01', to: '2027-12-31' });
  });
  it('January: last month is December of the year before; a leap February', () => {
    expect(periodRange('bulan-lalu', '2027-01-15')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(periodRange('bulan-ini', '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
  it('names the preset the dates match, else none', () => {
    expect(periodOf('2026-10-01', '2026-12-31', today)).toBe('kuartal-ini');
    expect(periodOf('2026-10-01', '2026-12-30', today)).toBe('');
    expect(periodOf('', '', today)).toBe('');
  });
});

describe('mppOf / projectMpp: the weekly meeting next to Log Harian (v28)', () => {
  it('only a dated status counts; a project weighs its types by allocated hours', async () => {
    const { mppOf, projectMpp } = await import('./explorer');
    expect(mppOf({ mpp_pct: 0.4, mpp_pct_date: null, mpp_pct_prev: null })).toBeNull();          // the workbook's old MPP %
    expect(mppOf({ mpp_pct: 0.8, mpp_pct_date: '2026-12-09', mpp_pct_prev: 0.5 })).toEqual({ pct: 0.8, date: '2026-12-09', prev: 0.5 });
    expect(projectMpp([
      { mpp_pct: 1, mpp_pct_date: '2026-12-09', mpp_pct_prev: 0.8, allocated: 30 },
      { mpp_pct: 0.5, mpp_pct_date: '2026-12-09', mpp_pct_prev: 0.5, allocated: 10 },
      { mpp_pct: 0.2, mpp_pct_date: null, mpp_pct_prev: null, allocated: 100 },
    ])).toEqual({ pct: 0.875, date: '2026-12-09', prev: 0.725 });
    expect(projectMpp([{ mpp_pct: null, mpp_pct_date: null, mpp_pct_prev: null, allocated: 5 }])).toBeNull();
  });
});

describe('allLogPics & summarizeLog: Log Jam presentation helpers', () => {
  it('appends Weave PICs found in log when absent from workbook Setup pics', async () => {
    const { allLogPics } = await import('./explorer');
    const pics = allLogPics({
      pics: [{ slot: 1, name: 'Dina', total_hours: 8, share: 0.5, work_days: 1, bentrok_days: 0, multi_days: 0, jobs: 1, jobs_allocated: 80, alert: 'Normal', hours_week: 8, hours_month: 8, bentrok_days_month: 0, weeks: [] }],
      log: [
        { row_no: 6, date: '2026-12-08', project: 'Paragon', work_type: 'PLC', pic: 'Dina', hours: 8, hours_entered: 8, progress: 0.5, done: false, note: null, flag: 'OK' },
        { row_no: 7, date: '2026-12-08', project: 'IFF', work_type: 'HMI', pic: 'Ijlaluddin', hours: 6, hours_entered: 6, progress: null, done: false, note: 'screen', flag: 'BENTROK (overload)' },
        { row_no: 8, date: '2026-12-08', project: 'IFF', work_type: 'PLC', pic: 'Ijlaluddin', hours: 4, hours_entered: 4, progress: null, done: false, note: null, flag: 'BENTROK (overload)' },
      ],
      settings: { hours_per_day: 8, warn_pct: 0.75, crit_pct: 0.9, workdays_per_week: 5, index_ok: 0.9, index_warn: 0.75, index_min_used: 0.1, overrun_pct: 0.1, manual_ref_date: null },
      weeks: ['2026-12-07'],
    });
    expect(pics.map(p => p.name)).toEqual(['Dina', 'Ijlaluddin']);
    expect(pics[1].total_hours).toBe(10);
    expect(pics[1].work_days).toBe(1);
    expect(pics[1].bentrok_days).toBe(1);
    expect(pics[1].jobs).toBe(2);
    expect(pics[1].alert).toBe('BENTROK');
  });

  it('summarizes log entries by date, project, PIC, and work type', async () => {
    const { summarizeLog } = await import('./explorer');
    const sum = summarizeLog([
      { row_no: 6, date: '2026-12-07', project: 'Paragon', work_type: 'PLC', pic: 'Dina', hours: 4, hours_entered: 4, progress: 0.5, done: false, note: null, flag: 'Multi-task' },
      { row_no: 7, date: '2026-12-07', project: 'Paragon', work_type: 'FA', pic: 'Dina', hours: 4, hours_entered: 4, progress: 0.8, done: false, note: null, flag: 'Multi-task' },
      { row_no: 8, date: '2026-12-08', project: 'IFF', work_type: 'FA', pic: 'Bagas', hours: 9.5, hours_entered: 9.5, progress: null, done: false, note: 'debug', flag: 'BENTROK (overload)' },
    ], 8);
    expect(sum.totalHours).toBe(17.5);
    expect(sum.entries).toBe(3);
    expect(sum.workDays).toBe(2);
    expect(sum.picCount).toBe(2);
    expect(sum.projectCount).toBe(2);
    expect(sum.bentrokCount).toBe(1);
    expect(sum.multiCount).toBe(2);
    expect(sum.firstDate).toBe('2026-12-07');
    expect(sum.lastDate).toBe('2026-12-08');
    expect(sum.byDate.map(d => d.date)).toEqual(['2026-12-08', '2026-12-07']);
    expect(sum.byDate[0].bentrok).toBe(true);
    expect(sum.byDate[1].bentrok).toBe(false);
    expect(sum.byProject[0].name).toBe('IFF');
    expect(sum.byPic[0]).toMatchObject({ name: 'Bagas', hours: 9.5, bentrokDays: 1 });
    expect(sum.byType[0]).toMatchObject({ name: 'FA', hours: 13.5 });
  });
});
