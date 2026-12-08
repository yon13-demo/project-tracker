import { describe, expect, it } from 'vitest';
import { cpm } from './rencanaPert';

describe('cpm: the critical path in working days', () => {
  // 1 (5) → 2 (10) → 4 (5); 1 → 3 (3) → 4: the path through 2 is longer
  const nodes = [{ id: '1', dur: 5 }, { id: '2', dur: 10 }, { id: '3', dur: 3 }, { id: '4', dur: 5 }];
  const fs = (from: string, to: string, lag = 0) => ({ from, to, type: 'FS' as const, lag });
  it('finish 20; 1, 2, 4 critical; 3 has 7 days of slack; columns by links', () => {
    const r = cpm(nodes, [fs('1', '2'), fs('2', '4'), fs('1', '3'), fs('3', '4')]);
    expect(r.finish).toBe(20);
    expect([...r.critical].sort()).toEqual(['1', '2', '4']);
    expect(r.slack.get('3')).toBe(7);
    expect([r.rank.get('1'), r.rank.get('2'), r.rank.get('3'), r.rank.get('4')]).toEqual([0, 1, 1, 2]);
  });
  it('lag and start-to-start', () => {
    const r = cpm(nodes, [fs('1', '2', 2), { from: '1', to: '3', type: 'SS', lag: 1 }]);
    expect(r.es.get('2')).toBe(7);
    expect(r.es.get('3')).toBe(1);
    expect(r.finish).toBe(17);
  });
  it('finish-to-finish: the successor ends with its predecessor', () => {
    const r = cpm([{ id: 'a', dur: 10 }, { id: 'b', dur: 4 }], [{ from: 'a', to: 'b', type: 'FF', lag: 0 }]);
    expect([r.es.get('b'), r.ef.get('b')]).toEqual([6, 10]);
  });
  it('a type without links is not on the critical path; a loop is reported', () => {
    expect(cpm(nodes, [fs('1', '2')]).critical.has('4')).toBe(false);
    expect(cpm(nodes, [fs('1', '2'), fs('2', '1')]).cycle).toBe(true);
  });
});
