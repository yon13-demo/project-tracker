import { describe, expect, it } from 'vitest';
import { bottlenecks, capacity, cellLoad, peak, personLoads, shareOf, workdayList, type LoadItem } from './rencanaLoad';

const none = new Set<string>();
const item = (o: Partial<LoadItem>): LoadItem => ({ id: 'x', project: 'IFF', text: 'PLC', start: '2026-12-07', finish: '2026-12-11', alloc: 40, people: [], ...o });

describe('shares and working days', () => {
  it('null shares split what the explicit ones leave', () => {
    expect(Object.fromEntries(shareOf([{ id: 'a', share: null }, { id: 'b', share: null }]))).toEqual({ a: 0.5, b: 0.5 });
    expect(Object.fromEntries(shareOf([{ id: 'a', share: 0.6 }, { id: 'b', share: null }, { id: 'c', share: null }]))).toEqual({ a: 0.6, b: 0.2, c: 0.2 });
  });
  it('weekends and holidays are not working days', () => {
    expect(workdayList('2026-12-21', '2026-12-27', 5, new Set(['2026-12-24', '2026-12-25']))).toEqual(['2026-12-21', '2026-12-22', '2026-12-23']);
    expect(capacity('2026-12-21', '2026-12-28', 5, new Set(['2026-12-25']), 8)).toBe(32);
  });
});

describe('personLoads: hours spread over the working days, split by share', () => {
  it('40 h on one person over a 5-day week = 8 h a day', () => {
    const l = personLoads([item({ people: [{ id: 'bagas', share: null }] })], 5, none);
    expect(l.get('bagas')!.get('2026-12-09')!.hours).toBe(8);
    expect(cellLoad(l, 'bagas', '2026-12-07', '2026-12-14').hours).toBe(40);
  });
  it('two people share it; a holiday moves the hours onto the other days', () => {
    const l = personLoads([item({ people: [{ id: 'a', share: null }, { id: 'b', share: null }] })], 5, new Set(['2026-12-11']));
    expect(l.get('a')!.get('2026-12-07')!.hours).toBe(5);
    expect(l.get('a')!.has('2026-12-11')).toBe(false);
  });
  it('no PIC, no hours or no dates: no load', () => {
    expect(personLoads([item({}), item({ alloc: 0, people: [{ id: 'a', share: null }] }), item({ start: '', people: [{ id: 'a', share: null }] })], 5, none).size).toBe(0);
  });
});

describe('bottlenecks: runs of days over hours/day', () => {
  const items = [
    item({ id: 'plc', people: [{ id: 'bagas', share: null }] }),                                                          // 8 h/day 7–11 Dec
    item({ id: 'hmi', text: 'HMI', start: '2026-12-10', finish: '2026-12-16', alloc: 15, people: [{ id: 'bagas', share: null }] }),   // 3 h/day 10–16 Dec
  ];
  const l = personLoads(items, 5, none);
  it('Bagas is over 8 h on 10 and 11 Dec, with both types behind it', () => {
    expect(bottlenecks(l, 8, '2026-12-01', 5, none)).toEqual([{ person: 'bagas', start: '2026-12-10', end: '2026-12-11', days: 2, peak: 11, items: ['plc', 'hmi'] }]);
    expect(peak(l, 'bagas')).toBe(11);
  });
  it('a weekend inside does not split a run; only days from `from` on count', () => {
    const l2 = personLoads([item({ id: 'a', start: '2026-12-10', finish: '2026-12-15', alloc: 60, people: [{ id: 'p', share: null }] })], 5, none);   // 15 h/day
    expect(bottlenecks(l2, 8, '2026-12-01', 5, none).map(b => [b.start, b.end, b.days])).toEqual([['2026-12-10', '2026-12-15', 4]]);
    expect(bottlenecks(l2, 8, '2026-12-14', 5, none).map(b => [b.start, b.days])).toEqual([['2026-12-14', 2]]);
  });
  it('the work behind a cell, biggest first', () => {
    expect(cellLoad(l, 'bagas', '2026-12-10', '2026-12-12').items).toEqual([{ id: 'plc', hours: 16 }, { id: 'hmi', hours: 6 }]);
  });
});

describe('effort-driven: the work stays, more PICs make it shorter', () => {
  it('two people instead of one halve it, one instead of two doubles it; more hours make it longer', async () => {
    const { effortDays } = await import('./rencanaLoad');
    expect(effortDays(20, 1, 2, 160, 160)).toBe(10);
    expect(effortDays(10, 2, 1, 160, 160)).toBe(20);
    expect(effortDays(15, 1, 2, 160, 160)).toBe(8);      // rounded up: the work must fit
    expect(effortDays(10, 1, 1, 80, 120)).toBe(15);
    expect(effortDays(10, 0, 1, 80, 80)).toBe(10);       // the first PIC takes the plan's pace
  });
  it('the last of n working days, skipping weekends and holidays', async () => {
    const { addWorkdays } = await import('./rencanaLoad');
    expect(addWorkdays('2026-12-21', 3, 5, new Set(['2026-12-22']))).toBe('2026-12-24');
    expect(addWorkdays('2026-12-19', 1, 5, new Set())).toBe('2026-12-21');   // a Saturday start moves to Monday
    expect(addWorkdays('2026-12-18', 2, 5, new Set())).toBe('2026-12-21');
  });
});

describe('S-curve: the planned line', () => {
  it('weeks run Monday to Sunday', async () => {
    const { weekOf, weeksBetween } = await import('./rencanaLoad');
    expect(weekOf('2026-12-10')).toBe('2026-12-07');
    expect(weekOf('2026-12-13')).toBe('2026-12-07');
    expect(weeksBetween('2026-12-09', '2026-12-21')).toEqual(['2026-12-07', '2026-12-14', '2026-12-21']);
  });
  it('the running total of allocated hours at each week end', async () => {
    const { plannedCurve } = await import('./rencanaLoad');
    // 40 h over 7–18 Dec (10 working days) = 4 h a day; 20 h in the week of 14 Dec only
    const items = [{ start: '2026-12-07', finish: '2026-12-18', alloc: 40 }, { start: '2026-12-14', finish: '2026-12-18', alloc: 20 }];
    expect(plannedCurve(items, ['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21'], 5, new Set())).toEqual([0, 20, 60, 60]);
  });
});

describe('split types: hours only on the parts', () => {
  it('a 40 h type in two parts of 3 and 2 working days: 8 h on each worked day, nothing in the pause', () => {
    const l = personLoads([item({ start: '2026-12-07', finish: '2026-12-15', people: [{ id: 'p', share: null }],
      segments: [{ start: '2026-12-07', finish: '2026-12-09' }, { start: '2026-12-14', finish: '2026-12-15' }] })], 5, none);
    expect(l.get('p')!.get('2026-12-07')!.hours).toBe(8);
    expect(l.get('p')!.has('2026-12-10')).toBe(false);
    expect(cellLoad(l, 'p', '2026-12-07', '2026-12-16').hours).toBe(40);
  });
});
