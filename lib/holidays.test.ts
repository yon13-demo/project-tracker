import { describe, expect, it } from 'vitest';
import { daysOff, fromHolidaysReply, holidayOn, holidaySyncRange, isDayOff, lowHoursLimit, staleHolidayDays, type Holiday } from './holidays';

const natal: Holiday = { day: '2026-12-25', name: 'Hari Raya Natal', cuti_bersama: false };
const cbNatal: Holiday = { day: '2026-12-24', name: 'Cuti Bersama Natal', cuti_bersama: true };

describe('fromHolidaysReply', () => {
  it('keeps valid rows, sorted, and drops bad ones', () => {
    expect(fromHolidaysReply([
      { day: '2026-12-25', name: ' Hari Raya Natal ', cuti_bersama: false },
      { day: '2026-12-24', name: 'Cuti Bersama Natal', cuti_bersama: true },
      { day: 'nope', name: 'x' }, { day: '2026-01-01', name: '' }, null,
    ])).toEqual([cbNatal, natal]);
  });
  it('one row per day: the real holiday wins over cuti bersama', () => {
    expect(fromHolidaysReply([
      { day: '2026-12-25', name: 'CB', cuti_bersama: true },
      { day: '2026-12-25', name: 'Hari Raya Natal', cuti_bersama: false },
    ])).toEqual([natal]);
  });
  it('treats a missing flag as a national holiday and rejects a non-list', () => {
    expect(fromHolidaysReply([{ day: '2026-12-25', name: 'Hari Raya Natal' }])).toEqual([natal]);
    expect(() => fromHolidaysReply({ error: 'x' })).toThrow();
  });
});

describe('sync range and stale days', () => {
  it('covers last year to next year', () => {
    expect(holidaySyncRange('2026-12-03')).toEqual({ from: '2025-01-01', to: '2027-12-31' });
  });
  it('only removes days inside the range that are no longer listed', () => {
    const range = { from: '2025-01-01', to: '2027-12-31' };
    expect(staleHolidayDays(['2024-12-25', '2026-12-24', '2026-12-25'], [natal], range)).toEqual(['2026-12-24']);
  });
});

describe('days off', () => {
  it('cuti bersama is a day off by default, a workday when the setting says so', () => {
    expect(isDayOff(cbNatal, false)).toBe(true);
    expect(isDayOff(cbNatal, true)).toBe(false);
    expect(isDayOff(natal, true)).toBe(true);
    expect([...daysOff([cbNatal, natal], true)]).toEqual(['2026-12-25']);
  });
  it('lowers the 7-day hours limit by 5 h per weekday off (weekends do not count)', () => {
    const week = ['2026-12-27', '2026-12-26', '2026-12-25', '2026-12-24', '2026-12-23', '2026-12-22', '2026-12-21'];
    expect(lowHoursLimit(week, new Set())).toBe(25);
    expect(lowHoursLimit(week, new Set(['2026-12-24', '2026-12-25', '2026-12-26']))).toBe(15);
  });
  it('finds the holiday on a date', () => {
    expect(holidayOn([cbNatal, natal], '2026-12-25')).toBe(natal);
    expect(holidayOn([cbNatal, natal], '2026-12-26')).toBeNull();
  });
});
