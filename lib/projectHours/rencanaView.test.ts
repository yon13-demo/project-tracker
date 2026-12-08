import { describe, expect, it } from 'vitest';
import { FIT_LEVELS, fitLevel, hoursCells, progressDate, shownIds } from './rencanaView';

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
