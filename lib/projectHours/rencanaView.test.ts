import { describe, expect, it } from 'vitest';
import { deadlineStatus, FIT_LEVELS, fitLevel, hoursCells, offDayReason, progressDate, shownIds } from './rencanaView';

const row = (o: Partial<{ id: string; parent: string | 0; type: 'project' | 'task'; text: string; project: string; pic: string; assigned: string[] }>) =>
  ({ id: 'x', parent: 0 as string | 0, type: 'task' as const, text: '', project: '', pic: '', assigned: [] as string[], ...o });
const rows = [
  row({ id: 'p1', type: 'project', text: 'IFF', project: 'IFF' }),
  row({ id: 'p1t4', parent: 'p1', text: '4. Function Analysis', project: 'IFF', assigned: ['bagas'] }),
  row({ id: 'p1t5', parent: 'p1', text: '5. PLC Programming', project: 'IFF', pic: 'Kinan' }),
  row({ id: 'p2', type: 'project', text: 'Henkel', project: 'Henkel' }),
  row({ id: 'p2t4', parent: 'p2', text: '4. Function Analysis', project: 'Henkel', assigned: ['kinan'] }),
];
const names = new Map([['bagas', 'Bagas'], ['kinan', 'Kinan']]);

describe('shownIds: search and PIC filter', () => {
  it('nothing asked: everything shows (null)', () => {
    expect(shownIds(rows, '', '', names)).toBeNull();
  });
  it('search matches the work type, the project or a PIC, and keeps the project row of a match', () => {
    expect([...shownIds(rows, 'plc', '', names)!].sort()).toEqual(['p1', 'p1t5']);
    expect([...shownIds(rows, 'henkel', '', names)!].sort()).toEqual(['p2', 'p2t4']);
    expect([...shownIds(rows, 'bagas', '', names)!].sort()).toEqual(['p1', 'p1t4']);
  });
  it('a project row matching the search shows with all its types', () => {
    expect([...shownIds(rows, 'IFF', '', names)!].sort()).toEqual(['p1', 'p1t4', 'p1t5']);
  });
  it('PIC filter: the planned person; "none" = nobody planned (a log name does not count as planned)', () => {
    expect([...shownIds(rows, '', 'kinan', names)!].sort()).toEqual(['p2', 'p2t4']);
    expect([...shownIds(rows, '', 'none', names)!].sort()).toEqual(['p1', 'p1t5']);
  });
  it('search and PIC together', () => {
    expect([...shownIds(rows, 'function', 'kinan', names)!].sort()).toEqual(['p2', 'p2t4']);
  });
  it('supports selecting multiple PICs (including unassigned "none")', () => {
    expect(shownIds(rows, '', [], names)).toBeNull();
    expect([...shownIds(rows, '', ['bagas', 'kinan'], names)!].sort()).toEqual(['p1', 'p1t4', 'p2', 'p2t4']);
    expect([...shownIds(rows, '', ['bagas', 'none'], names)!].sort()).toEqual(['p1', 'p1t4', 'p1t5']);
  });
});

describe('fitLevel: the finest zoom where the span fits the width', () => {
  it('two weeks on 1000 px: Hari; three weeks: Minggu; a year: Kuartal; four years: Tahun', () => {
    expect(fitLevel('2026-12-01', '2026-12-14', 1000)).toBe('hari');
    expect(fitLevel('2026-12-01', '2026-12-21', 1000)).toBe('minggu');
    expect(fitLevel('2026-01-01', '2026-12-31', 1200)).toBe('kuartal');
    expect(fitLevel('2025-01-01', '2028-12-31', 1200)).toBe('tahun');
  });
  it('the levels run from fine to coarse', () => {
    expect(FIT_LEVELS.map(l => l.name)).toEqual(['hari', 'minggu', 'bulan', 'kuartal', 'tahun']);
  });
});

describe('progressDate: where a bar\'s progress reaches (the progress line bends to it)', () => {
  const d = (s: string) => new Date(`${s}T00:00:00`);
  it('half of a 10-day bar', () => {
    expect(progressDate(d('2026-12-01'), d('2026-12-11'), 0.5, d('2026-12-08'))?.toISOString().slice(0, 10)).toBe(new Date(d('2026-12-06')).toISOString().slice(0, 10));
  });
  it('not started yet, done, or undated: no bend (the line stays on today)', () => {
    expect(progressDate(d('2026-12-20'), d('2026-12-30'), 0, d('2026-12-08'))).toBeNull();
    expect(progressDate(d('2026-11-01'), d('2026-11-10'), 1, d('2026-12-08'))).toBeNull();
    expect(progressDate(null, null, 0.5, d('2026-12-08'))).toBeNull();
  });
});

describe('hoursCells: the pinned hours panel', () => {
  it('allocated, logged, left and the share used', () => {
    expect(hoursCells(80, 26)).toEqual({ alloc: 80, actual: 26, left: 54, pct: 26 / 80, over: false });
    expect(hoursCells(40, 52)).toEqual({ alloc: 40, actual: 52, left: 0, pct: 1.3, over: true });
    expect(hoursCells(0, 5)).toEqual({ alloc: 0, actual: 5, left: 0, pct: null, over: false });
    expect(hoursCells(undefined, undefined)).toBeNull();
  });
});

describe('deadlineStatus: aman / mepet / lewat (spec §13.4)', () => {
  const base = { wpw: 5, holidays: new Set<string>(), today: '2026-12-08', done: false };
  it('a plan that already ends after its baseline finish has slipped by those working days', () => {
    expect(deadlineStatus({ ...base, start: '2026-12-01', finish: '2026-12-18', deadline: '2026-12-15', progress: 0.5 })).toMatchObject({ status: 'lewat', days: 3 });
  });
  it('the pace of a started type: half done after 6 working days → 12 days → forecast 16 Dec', () => {
    // 1–8 Dec = 6 working days; 12 from 1 Dec ends 16 Dec
    expect(deadlineStatus({ ...base, start: '2026-12-01', finish: '2026-12-31', deadline: null, progress: 0.5 })).toMatchObject({ status: 'aman', forecast: '2026-12-16', days: 11 });
    expect(deadlineStatus({ ...base, start: '2026-12-01', finish: '2026-12-15', deadline: null, progress: 0.5 })).toMatchObject({ status: 'lewat', days: 1 });
    expect(deadlineStatus({ ...base, start: '2026-12-01', finish: '2026-12-17', deadline: null, progress: 0.5 })).toMatchObject({ status: 'mepet', days: 1 });
  });
  it('not started and within its baseline: no badge; done: selesai', () => {
    expect(deadlineStatus({ ...base, start: '2026-12-20', finish: '2026-12-31', deadline: '2026-12-31', progress: 0 }).status).toBeNull();
    expect(deadlineStatus({ ...base, start: '2026-11-01', finish: '2026-11-20', deadline: null, progress: 1 }).status).toBe('selesai');
  });
  it('started without progress past its plan finish: late from today', () => {
    expect(deadlineStatus({ ...base, start: '2026-11-02', finish: '2026-12-04', deadline: '2026-12-04', progress: 0 })).toMatchObject({ status: 'lewat', days: 2 });
  });
});

describe('offDayReason: a plan date on a day Weave does not work', () => {
  const hol = new Set(['2026-05-27', '2026-05-28']);
  const names = { '2026-05-27': 'Hari Raya Idul Adha' };
  it('a holiday by its name (else "hari libur"), a weekend by its day, a working day as null', () => {
    expect(offDayReason('2026-05-27', 5, hol, names)).toBe('Hari Raya Idul Adha');
    expect(offDayReason('2026-05-28', 5, hol, names)).toBe('hari libur');
    expect(offDayReason('2026-10-17', 5, hol)).toBe('Sabtu');
    expect(offDayReason('2026-10-17', 6, hol)).toBeNull();      // Saturday is a working day with 6 days a week
    expect(offDayReason('2026-10-18', 6, hol)).toBe('Minggu');
    expect(offDayReason('2026-05-29', 5, hol, names)).toBeNull();
    expect(offDayReason(null, 5, hol)).toBeNull();
  });
});
