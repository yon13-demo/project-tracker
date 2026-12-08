import { describe, expect, it } from 'vitest';
import { dropLoopLinks, findLoops, formatLink, parsePredecessors, type PhTypeLink } from './predecessors';

const p = (raw: string | null, self = 5, hpd = 8) => parsePredecessors(raw, self, hpd);

describe('parsePredecessors: MPP Mapping column P', () => {
  it('reads the MS Project forms with work type numbers; no letters = FS, no lag = 0', () => {
    expect(p('2').links).toEqual([{ from: 2, type: 'FS', lag_days: 0 }]);
    expect(p('2FS+3d').links).toEqual([{ from: 2, type: 'FS', lag_days: 3 }]);
    expect(p('3SS;4FF-1d').links).toEqual([{ from: 3, type: 'SS', lag_days: 0 }, { from: 4, type: 'FF', lag_days: -1 }]);
    expect(p(' 1 sf + 2 hari , 2ss ').links).toEqual([{ from: 1, type: 'SF', lag_days: 2 }, { from: 2, type: 'SS', lag_days: 0 }]);
    expect(p('4FS+3').links).toEqual([{ from: 4, type: 'FS', lag_days: 3 }]);
  });

  it('turns an hours lag into working days at hours/day, rounded up (also for a lead)', () => {
    expect(p('2FS+4h').links[0].lag_days).toBe(1);
    expect(p('2FS+16h', 5, 8).links[0].lag_days).toBe(2);
    expect(p('2FS+17jam').links[0].lag_days).toBe(3);
    expect(p('2FS-4h').links[0].lag_days).toBe(-1);
    expect(p('2FS+0d').links[0].lag_days).toBe(0);
    expect(Object.is(p('2FS-0d').links[0].lag_days, 0)).toBe(true);
  });

  it('empty is no links and no problems', () => {
    expect(p(null)).toEqual({ links: [], problems: [] });
    expect(p('  ')).toEqual({ links: [], problems: [] });
  });

  it('reports unreadable items, numbers outside 1–8, a link to itself, a repeated type and a huge lag, keeping the good items', () => {
    const r = p('2FS;x;9FS;5SS;2SS;3FS+400d;4FF', 5);
    expect(r.links).toEqual([{ from: 2, type: 'FS', lag_days: 0 }, { from: 4, type: 'FF', lag_days: 0 }]);
    expect(r.problems).toEqual(['"x" tidak terbaca', '"9FS": tipe 9 di luar 1–8', '"5SS": link ke dirinya sendiri',
      '"2SS": tipe 2 sudah disebut', '"3FS+400d": jeda lebih dari 365 hari']);
    expect(p('2FS+50%').problems).toEqual(['"2FS+50%" tidak terbaca']);
  });

  it('formats a link back in the same syntax', () => {
    expect(['2', '2FS+3d', '4FF-1d', '3SS'].map(t => formatLink(p(t).links[0]))).toEqual(['2FS', '2FS+3d', '4FF-1d', '3SS']);
  });
});

const L = (from: number, type: PhTypeLink['type'] = 'FS'): PhTypeLink => ({ from, type, lag_days: 0 });

describe('findLoops / dropLoopLinks', () => {
  it('finds no loop in a chain or a fork', () => {
    expect(findLoops([{ type: 2, links: [L(1)] }, { type: 3, links: [L(2)] }, { type: 4, links: [L(2), L(1)] }])).toEqual([]);
  });

  it('finds each loop once, as its work types', () => {
    const rows = [{ type: 1, links: [L(3)] }, { type: 2, links: [L(1)] }, { type: 3, links: [L(2)] },
      { type: 5, links: [L(6)] }, { type: 6, links: [L(5, 'SS')] }, { type: 7, links: [L(3)] }];
    expect(findLoops(rows)).toEqual([[1, 2, 3], [5, 6]]);
  });

  it('drops only the links inside a loop and keeps the rest', () => {
    const rows = [{ type: 1, links: [L(3)] }, { type: 2, links: [L(1)] }, { type: 3, links: [L(2)] }, { type: 7, links: [L(3)] }];
    const { rows: kept, loops } = dropLoopLinks(rows);
    expect(loops).toEqual([[1, 2, 3]]);
    expect(kept.map(r => [r.type, r.links.map(l => l.from)])).toEqual([[1, []], [2, []], [3, []], [7, [3]]]);
  });
});
