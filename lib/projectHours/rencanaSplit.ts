// Split work types (GANTT_RESEARCH.md §8 #18, schema v22): a planned type paused and continued later. The type keeps one
// bar (its envelope: first start → last finish); its parts are the stretches of working days it is worked. Everything
// here works on the list of working days the type is worked: a cut pushes the days from the cut on by the pause, a move
// shifts all of them, a resize trims or extends the last part. Pure, so the chart, the editor and the tests share it.
import { isWorkday, workdayList } from './rencanaLoad';

export type Seg = { start: string; finish: string };
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

// The working days a type is worked: its parts, or the whole bar when it is not split.
export function workDaysOf(start: string, finish: string, segs: Seg[] | undefined, wpw: number, holidays: Set<string>): string[] {
  return segs && segs.length >= 2 ? segs.flatMap(s => workdayList(s.start, s.finish, wpw, holidays)) : workdayList(start, finish, wpw, holidays);
}

// `n` working days later (or earlier when negative); a day off first moves to the next working day.
export function shiftWorkday(d: string, n: number, wpw: number, holidays: Set<string>): string {
  let x = d, guard = 0;
  while (!isWorkday(x, wpw, holidays) && guard++ < 400) x = addDays(x, 1);
  const step = n < 0 ? -1 : 1;
  for (let k = 0; k < Math.abs(n); k++) {
    x = addDays(x, step);
    while (!isWorkday(x, wpw, holidays) && guard++ < 4000) x = addDays(x, step);
  }
  return x;
}

// Working days back into parts: days with no working day between them belong to one part. Fewer than two parts = [].
export function toSegs(days: string[], wpw: number, holidays: Set<string>): Seg[] {
  const ds = [...new Set(days)].sort();
  const out: Seg[] = [];
  for (const d of ds) {
    const last = out[out.length - 1];
    if (last && shiftWorkday(last.finish, 1, wpw, holidays) === d) last.finish = d;
    else out.push({ start: d, finish: d });
  }
  return out.length >= 2 ? out : [];
}

const envelope = (days: string[]) => ({ start: days[0], finish: days[days.length - 1] });

// Cut at `at` with a pause of `pause` working days: the work from `at` on continues after the pause, so the type ends
// `pause` working days later. The cut must fall inside the bar, after its first working day.
export function cutAt(start: string, finish: string, segs: Seg[] | undefined, at: string, pause: number, wpw: number, holidays: Set<string>) {
  const days = workDaysOf(start, finish, segs, wpw, holidays);
  if (days.length < 2 || pause < 1 || at <= days[0] || at > days[days.length - 1]) return null;
  const moved = days.map(d => (d >= at ? shiftWorkday(d, pause, wpw, holidays) : d));
  return { segs: toSegs(moved, wpw, holidays), ...envelope(moved) };
}

// The bar moved from oldStart to newStart: every worked day shifts by the same number of working days.
export function moveTo(start: string, finish: string, segs: Seg[], newStart: string, wpw: number, holidays: Set<string>) {
  const days = workDaysOf(start, finish, segs, wpw, holidays);
  const from = shiftWorkday(days[0], 0, wpw, holidays), to = shiftWorkday(newStart, 0, wpw, holidays);
  const delta = to >= from ? workdayList(from, to, wpw, holidays).length - 1 : -(workdayList(to, from, wpw, holidays).length - 1);
  const moved = days.map(d => shiftWorkday(d, delta, wpw, holidays));
  return { segs: toSegs(moved, wpw, holidays), ...envelope(moved) };
}

// The bar's end dragged to newFinish: the last part is trimmed or extended (parts after the new end are dropped).
export function resizeTo(start: string, finish: string, segs: Seg[], newFinish: string, wpw: number, holidays: Set<string>) {
  const days = workDaysOf(start, finish, segs, wpw, holidays);
  let kept = days.filter(d => d <= newFinish);
  if (!kept.length) kept = [days[0]];
  const last = kept[kept.length - 1];
  if (newFinish > last && last === days[days.length - 1]) kept.push(...workdayList(addDays(last, 1), newFinish, wpw, holidays));
  return { segs: toSegs(kept, wpw, holidays), ...envelope(kept) };
}

// Take the pause after part `i` out: the parts after it move back by the pause's working days.
export function removePause(segs: Seg[], i: number, wpw: number, holidays: Set<string>) {
  if (i < 0 || i >= segs.length - 1) return null;
  const gap = workdayList(addDays(segs[i].finish, 1), addDays(segs[i + 1].start, -1), wpw, holidays).length;
  const days = segs.flatMap((s, k) => workdayList(s.start, s.finish, wpw, holidays).map(d => (k > i ? shiftWorkday(d, -gap, wpw, holidays) : d)));
  return { segs: toSegs(days, wpw, holidays), ...envelope(days) };
}

// The pauses between the parts, for drawing: the days from the day after a part to the day before the next.
export const pausesOf = (segs: Seg[]) => segs.slice(1).map((s, i) => ({ start: addDays(segs[i].finish, 1), finish: addDays(s.start, -1) }));

// The same type with `n` working days in total (effort-driven, #17): fewer days end it earlier (later parts drop off),
// more days extend its last part. Works on a split type and on a plain bar alike.
export function withTotalDays(start: string, finish: string, segs: Seg[] | undefined, n: number, wpw: number, holidays: Set<string>) {
  const days = workDaysOf(start, finish, segs, wpw, holidays);
  if (!days.length) return { segs: segs ?? [], start, finish };
  const want = Math.max(1, n);
  const kept = days.slice(0, want);
  for (let d = kept[kept.length - 1]; kept.length < want;) { d = shiftWorkday(d, 1, wpw, holidays); kept.push(d); }
  return { segs: toSegs(kept, wpw, holidays), ...envelope(kept) };
}
