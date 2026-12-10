import { describe, expect, it } from 'vitest';
import { buildTimeline, dateToX, dayIndex, xToDate, ZOOM_LEVELS } from './rencanaTimeline';

describe('rencanaTimeline', () => {
  it('maps ISO dates to pixels and back cleanly', () => {
    expect(dayIndex('2026-12-01', '2026-12-11')).toBe(10);
    expect(dateToX('2026-12-01', '2026-12-11', 34)).toBe(340);
    expect(xToDate('2026-12-01', 345, 34)).toBe('2026-12-11');
  });

  it('builds contiguous non-overlapping top and bottom scale buckets for all 5 zoom levels', () => {
    for (const z of ZOOM_LEVELS) {
      const tl = buildTimeline('2026-11-15', '2027-02-28', z.name);
      expect(tl.totalWidth).toBeGreaterThan(0);
      expect(tl.topCells.length).toBeGreaterThan(0);
      expect(tl.bottomCells.length).toBeGreaterThan(0);
      const sumTop = tl.topCells.reduce((a, c) => a + c.width, 0);
      const sumBot = tl.bottomCells.reduce((a, c) => a + c.width, 0);
      expect(Math.round(sumTop)).toBe(tl.totalWidth);
      expect(Math.round(sumBot)).toBe(tl.totalWidth);
    }
  });
});
