import { describe, expect, it } from 'vitest';
import { cleanProjectTitle, fmtDelta, fmtHours, fmtPct, paginateItems, rateStatus, shortDay } from './dashboard';

describe('dashboard number formats (WEAVE_DASHBOARD.md §7)', () => {
  it('hours: thousands separator, 0 decimals from 100, else 1', () => {
    expect([2140, 312.5, 31.5, 8, 0].map(fmtHours)).toEqual(['2.140', '313', '31,5', '8', '0']);
  });
  it('percent: 1 decimal below 10, else whole; null is a dash', () => {
    expect([4.94, 82.6, 100, 0, null].map(v => fmtPct(v))).toEqual(['4,9%', '83%', '100%', '0%', '—']);
  });
  it('change: arrow and sign, null is a dash', () => {
    expect([4.9, -3.4, 0, null].map(fmtDelta)).toEqual([{ text: '▲ 4,9%', dir: 'up' }, { text: '▼ 3,4%', dir: 'down' }, { text: '0%', dir: 'flat' }, { text: '—', dir: 'none' }]);
  });
  it('status of a rate against good/warn thresholds', () => {
    expect([95, 90, 75, 69.9, null].map(v => rateStatus(v, 90, 70))).toEqual(['good', 'good', 'warn', 'bad', 'none']);
  });
  it('short Indonesian day label', () => {
    expect(shortDay('2026-11-24')).toBe('Sel, 24 Nov');
  });
  it('cleans redundant project code prefixes and underscores', () => {
    expect(cleanProjectTitle('2261001', '2261001_TNS_Takasago_Revamping')).toBe('TNS Takasago Revamping');
    expect(cleanProjectTitle('2260101', 'IFF_High Pressure Reactor Skid')).toBe('IFF High Pressure Reactor Skid');
    expect(cleanProjectTitle('2260301', '2260301 - LOreal Canada Montreal')).toBe('LOreal Canada Montreal');
    expect(cleanProjectTitle('2260301', '2260301')).toBe('2260301');
  });
  it('paginates dashboard project cards cleanly without overflow', () => {
    const items = [1, 2, 3, 4, 5, 6];
    expect(paginateItems(items, 0, 4)).toEqual({ page: 0, totalPages: 2, slice: [1, 2, 3, 4] });
    expect(paginateItems(items, 1, 4)).toEqual({ page: 1, totalPages: 2, slice: [5, 6] });
    expect(paginateItems(items, 2, 4)).toEqual({ page: 0, totalPages: 2, slice: [1, 2, 3, 4] });
    expect(paginateItems([], 0, 4)).toEqual({ page: 0, totalPages: 1, slice: [] });
  });
});
