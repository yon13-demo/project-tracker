import { addWorkdays, workdayList } from './rencanaLoad';

// View helpers of the Rencana Gantt (REWORK-PLAN / GANTT_RESEARCH.md §8, batch 1): search and PIC filter, zoom to fit,
// the progress line's bend and the pinned hours panel. Pure, so they are tested without the chart.

type FilterRow = { id: string | number; parent: string | number; type: string; text: string; project: string; pic: string; assigned?: string[] };

// Which rows to show for a search text and one or more PICs (profile id, or 'none' = nobody planned). null = no filter.
// A work type matches on its own text, its project or its PIC (planned names, else the last Weave log name); a project row
// matching the search shows with all its types; a project row stays whenever one of its types shows.
export function shownIds(rows: FilterRow[], q: string, pic: string | string[], nameOf: Map<string, string>): Set<string> | null {
  const k = q.trim().toLowerCase();
  const pics = (Array.isArray(pic) ? pic : pic ? [pic] : []).filter(Boolean);
  if (!k && !pics.length) return null;
  const has = (s: string) => s.toLowerCase().includes(k);
  const projHit = new Set(rows.filter(r => r.type === 'project' && k && has(r.text)).map(r => String(r.id)));
  const picSet = new Set(pics);
  const wantNone = picSet.has('none');
  const out = new Set<string>();
  for (const r of rows) {
    if (r.type === 'project') continue;
    const names = (r.assigned ?? []).map(id => nameOf.get(id) ?? '').join(' ');
    const textOk = !k || projHit.has(String(r.parent)) || has(r.text) || has(r.project) || has(names) || has(r.pic);
    const assigned = r.assigned ?? [];
    const picOk = !pics.length || (wantNone && !assigned.length) || assigned.some(id => picSet.has(id));
    if (textOk && picOk) { out.add(String(r.id)); if (r.parent) out.add(String(r.parent)); }
  }
  return out;
}

// Zoom levels from fine to coarse, with about how many pixels one day takes (their min column widths).
export const FIT_LEVELS = [
  { name: 'hari', pxPerDay: 56 }, { name: 'minggu', pxPerDay: 34 }, { name: 'bulan', pxPerDay: 10 },
  { name: 'kuartal', pxPerDay: 3 }, { name: 'tahun', pxPerDay: 0.9 },
] as const;
export function fitLevel(start: string, end: string, widthPx: number): (typeof FIT_LEVELS)[number]['name'] {
  const days = Math.max(1, (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 864e5 + 1);
  return (FIT_LEVELS.find(l => days * l.pxPerDay <= widthPx) ?? FIT_LEVELS[FIT_LEVELS.length - 1]).name;
}

// The date a bar's progress has reached (start + progress × length): the progress line bends to it. None for a bar that
// has not started, is done, or has no dates; the line stays on today there.
export function progressDate(start: Date | null, end: Date | null, progress: number, today: Date): Date | null {
  if (!start || !end || +start > +today || progress >= 1) return null;
  return new Date(+start + (+end - +start) * Math.max(0, progress));
}

// Allocated, logged, left and the share used, for the pinned hours panel ("splitter panels").
export function hoursCells(alloc: number | undefined, actual: number | undefined) {
  if (alloc == null && actual == null) return null;
  const a = Number(alloc ?? 0), h = Number(actual ?? 0);
  return { alloc: a, actual: h, left: Math.max(0, a - h), pct: a > 0 ? h / a : null, over: a > 0 && h > a };
}

// ── Health status of a work type (#13, spec §13.4: met / tight / slipping). The forecast finish of a started type comes
// from its pace (working days so far ÷ progress); a type whose plan already ends after its deadline (the baseline's
// finish) has slipped. A type that has not started and still fits its baseline gets no badge: nothing to act on yet.
export type DeadlineStatus = { status: 'aman' | 'mepet' | 'lewat' | 'selesai' | null; days: number; forecast: string | null };
const nextDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
function wdAfter(a: string, b: string, wpw: number, holidays: Set<string>) {   // working days after a, up to and including b
  return b > a ? workdayList(nextDay(a), b, wpw, holidays).length : 0;
}
export function deadlineStatus(o: { start: string | null; finish: string | null; deadline: string | null; progress: number; done: boolean;
  today: string; wpw: number; holidays: Set<string> }): DeadlineStatus {
  if (o.done || o.progress >= 1) return { status: 'selesai', days: 0, forecast: null };
  if (!o.start || !o.finish) return { status: null, days: 0, forecast: null };
  if (o.deadline && o.finish > o.deadline) return { status: 'lewat', days: wdAfter(o.deadline, o.finish, o.wpw, o.holidays), forecast: o.finish };
  if (o.start > o.today) return { status: null, days: 0, forecast: null };
  const elapsed = workdayList(o.start, o.today, o.wpw, o.holidays).length;
  let forecast = o.progress > 0 ? addWorkdays(o.start, Math.ceil(elapsed / o.progress - 1e-9), o.wpw, o.holidays) : o.finish;
  if (forecast < o.today) forecast = o.today;
  if (forecast > o.finish) return { status: 'lewat', days: wdAfter(o.finish, forecast, o.wpw, o.holidays), forecast };
  const spare = wdAfter(forecast, o.finish, o.wpw, o.holidays);
  return { status: spare <= 1 ? 'mepet' : 'aman', days: spare, forecast };
}

// Why a day is not a working day in Weave's calendar: the holiday's name, "Sabtu" or "Minggu"; null on a working day.
// A plan from MS Project may start or end on such a day (the PM's files count every day): Rencana keeps the date and
// shows this instead of moving the bar (owner 9 Dec 2026: "sometimes they start anyway, just give an indicator").
export function offDayReason(day: string | null, wpw: number, holidays: Set<string>, names: Record<string, string> = {}): string | null {
  if (!day) return null;
  if (holidays.has(day)) return names[day] ?? 'hari libur';
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  if (dow === 0) return 'Minggu';
  if (dow === 6 && wpw < 6) return 'Sabtu';
  return null;
}
