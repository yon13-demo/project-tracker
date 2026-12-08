import { describe, expect, it } from 'vitest';
import { cutAt, moveTo, pausesOf, removePause, resizeTo, shiftWorkday, toSegs, workDaysOf } from './rencanaSplit';

const none = new Set<string>();

describe('working days and parts', () => {
  it('shift by working days, both ways, over weekends and holidays', () => {
    expect(shiftWorkday('2026-12-11', 1, 5, none)).toBe('2026-12-14');
    expect(shiftWorkday('2026-12-14', -1, 5, none)).toBe('2026-12-11');
    expect(shiftWorkday('2026-12-23', 1, 5, new Set(['2026-12-24', '2026-12-25']))).toBe('2026-12-28');
    expect(shiftWorkday('2026-12-12', 0, 5, none)).toBe('2026-12-14');   // a Saturday snaps to Monday
  });
  it('days across a weekend are one part; a gap of working days makes two; one part is no split', () => {
    expect(toSegs(['2026-12-10', '2026-12-11', '2026-12-14'], 5, none)).toEqual([]);
    expect(toSegs(['2026-12-10', '2026-12-11', '2026-12-16', '2026-12-17'], 5, none))
      .toEqual([{ start: '2026-12-10', finish: '2026-12-11' }, { start: '2026-12-16', finish: '2026-12-17' }]);
  });
});

describe('cut, move, resize, unpause', () => {
  // 7–18 Dec: 10 working days
  it('a cut on 10 Dec with a 5-day pause: 7–9 Dec, then 17–30 Dec … the finish moves 5 working days', () => {
    const r = cutAt('2026-12-07', '2026-12-18', undefined, '2026-12-10', 5, 5, none)!;
    expect(r.segs).toEqual([{ start: '2026-12-07', finish: '2026-12-09' }, { start: '2026-12-17', finish: '2026-12-25' }]);
    expect(r.finish).toBe('2026-12-25');
    expect(workDaysOf(r.start, r.finish, r.segs, 5, none).length).toBe(10);   // the work stays 10 days
    expect(pausesOf(r.segs)).toEqual([{ start: '2026-12-10', finish: '2026-12-16' }]);
  });
  it('a cut outside the bar, or on its first day, does nothing', () => {
    expect(cutAt('2026-12-07', '2026-12-18', undefined, '2026-12-07', 5, 5, none)).toBeNull();
    expect(cutAt('2026-12-07', '2026-12-18', undefined, '2026-12-21', 5, 5, none)).toBeNull();
  });
  const split = [{ start: '2026-12-07', finish: '2026-12-09' }, { start: '2026-12-17', finish: '2026-12-25' }];
  it('a move keeps the pattern: every worked day shifts by the same working days', () => {
    const r = moveTo('2026-12-07', '2026-12-25', split, '2026-12-14', 5, none);
    expect(r.segs).toEqual([{ start: '2026-12-14', finish: '2026-12-16' }, { start: '2026-12-24', finish: '2027-01-01' }]);
  });
  it('a resize trims or extends the last part', () => {
    expect(resizeTo('2026-12-07', '2026-12-25', split, '2026-12-21', 5, none).segs).toEqual([{ start: '2026-12-07', finish: '2026-12-09' }, { start: '2026-12-17', finish: '2026-12-21' }]);
    expect(resizeTo('2026-12-07', '2026-12-25', split, '2026-12-29', 5, none).finish).toBe('2026-12-29');
    expect(resizeTo('2026-12-07', '2026-12-25', split, '2026-12-08', 5, none).segs).toEqual([]);   // only the first part's days left: one bar
  });
  it('taking a pause out pulls the rest back', () => {
    const r = removePause(split, 0, 5, none)!;
    expect(r.segs).toEqual([]);
    expect([r.start, r.finish]).toEqual(['2026-12-07', '2026-12-18']);
  });
});

describe('withTotalDays: effort-driven on split and plain bars', () => {
  it('a plain 10-day bar to 5 days ends earlier; to 12 it runs on', async () => {
    const { withTotalDays } = await import('./rencanaSplit');
    expect(withTotalDays('2026-12-07', '2026-12-18', undefined, 5, 5, new Set()).finish).toBe('2026-12-11');
    expect(withTotalDays('2026-12-07', '2026-12-18', undefined, 12, 5, new Set()).finish).toBe('2026-12-22');
  });
  it('a split bar keeps its pause and shortens its last part', async () => {
    const { withTotalDays } = await import('./rencanaSplit');
    const split = [{ start: '2026-12-07', finish: '2026-12-09' }, { start: '2026-12-17', finish: '2026-12-25' }];   // 3 + 7 days
    expect(withTotalDays('2026-12-07', '2026-12-25', split, 5, 5, new Set()).segs)
      .toEqual([{ start: '2026-12-07', finish: '2026-12-09' }, { start: '2026-12-17', finish: '2026-12-18' }]);
  });
});
