// Public holidays, copied from the attendance system by /api/attendance-sync into Weave's `holidays` table.
// Information only: a holiday never blocks logging, and hours logged on one count as normal hours.

export type Holiday = { day: string; name: string; cuti_bersama: boolean };

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// The attendance function's reply: [{ day, name, cuti_bersama }]. Bad rows are dropped; one row per day
// (a real holiday wins over a cuti bersama on the same date).
export function fromHolidaysReply(reply: unknown): Holiday[] {
  if (!Array.isArray(reply)) throw new Error('holidays: unexpected reply');
  const byDay = new Map<string, Holiday>();
  for (const r of reply as Record<string, unknown>[]) {
    const day = typeof r?.day === 'string' ? r.day.slice(0, 10) : '';
    const name = typeof r?.name === 'string' ? r.name.trim() : '';
    if (!DAY_RE.test(day) || !name) continue;
    const h = { day, name, cuti_bersama: r.cuti_bersama === true };
    const prev = byDay.get(day);
    if (!prev || (prev.cuti_bersama && !h.cuti_bersama)) byDay.set(day, h);
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

// What the sync copies: 1 January last year → 31 December next year.
export function holidaySyncRange(today: string): { from: string; to: string } {
  const y = Number(today.slice(0, 4));
  return { from: `${y - 1}-01-01`, to: `${y + 1}-12-31` };
}

// Days stored in Weave inside the synced range that the attendance system no longer lists.
export function staleHolidayDays(stored: string[], fresh: Holiday[], range: { from: string; to: string }): string[] {
  const keep = new Set(fresh.map(h => h.day));
  return stored.filter(d => d >= range.from && d <= range.to && !keep.has(d));
}

// A holiday is a day off unless it is cuti bersama and the company treats cuti bersama as a workday.
export const isDayOff = (h: Holiday, cutiBersamaWorkday: boolean) => !(h.cuti_bersama && cutiBersamaWorkday);

export function daysOff(holidays: Holiday[], cutiBersamaWorkday: boolean): Set<string> {
  return new Set(holidays.filter(h => isDayOff(h, cutiBersamaWorkday)).map(h => h.day));
}

// The admin "Check hours" limit over the last 7 days: 25 h, minus 5 h for each weekday off.
export function lowHoursLimit(days: string[], off: Set<string>, base = 25, perDay = 5): number {
  const weekdaysOff = days.filter(d => { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return w !== 0 && w !== 6 && off.has(d); }).length;
  return Math.max(0, base - perDay * weekdaysOff);
}

export function holidayOn(holidays: Holiday[], day: string): Holiday | null {
  return holidays.find(h => h.day === day) ?? null;
}
