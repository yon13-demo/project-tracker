// Person load of the Rencana Gantt (GANTT_RESEARCH.md §8 #10 + #12, REWORK-PLAN I2): each planned work type spreads its
// allocated hours evenly over its working days, split between its PICs by share (v12: null = an equal part of what the
// explicit shares leave). A person's day is over capacity when the planned hours pass hours/day; runs of such days are
// the bottlenecks. Pure, so the panel, the team list and the tests share it.

export type LoadPerson = { id: string; share: number | null };
export type LoadItem = { id: string; project: string; text: string; start: string; finish: string; alloc: number; people: LoadPerson[];
  segments?: { start: string; finish: string }[] };   // a split type: only its parts are worked
export type DayLoad = { hours: number; items: { id: string; hours: number }[] };
export type Loads = Map<string, Map<string, DayLoad>>;   // person → ISO day → load
export type Bottleneck = { person: string; start: string; end: string; days: number; peak: number; items: string[] };

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const round1 = (n: number) => Math.round(n * 10) / 10;

export function isWorkday(iso: string, wpw: number, holidays: Set<string>): boolean {
  const wd = new Date(`${iso}T00:00:00Z`).getUTCDay();   // 0 = Sunday
  return (wd === 0 ? 7 : wd) <= wpw && !holidays.has(iso);
}

// The working days a type is worked: its parts when it is split (v22), else the whole bar.
export function workedDays(it: { start: string; finish: string; segments?: { start: string; finish: string }[] }, wpw: number, holidays: Set<string>): string[] {
  return it.segments && it.segments.length >= 2 ? it.segments.flatMap(s => workdayList(s.start, s.finish, wpw, holidays)) : workdayList(it.start, it.finish, wpw, holidays);
}

export function workdayList(start: string, finish: string, wpw: number, holidays: Set<string>): string[] {
  const out: string[] = [];
  for (let d = start; d <= finish; d = addDays(d, 1)) if (isWorkday(d, wpw, holidays)) out.push(d);
  return out;
}

// Each PIC's part of the hours: explicit shares as given, the rest split equally by those without one.
export function shareOf(people: LoadPerson[]): Map<string, number> {
  const fixed = people.filter(p => p.share != null).reduce((s, p) => s + Number(p.share), 0);
  const open = people.filter(p => p.share == null).length;
  const rest = open ? Math.max(0, 1 - fixed) / open : 0;
  return new Map(people.map(p => [p.id, p.share != null ? Number(p.share) : rest]));
}

export function personLoads(items: LoadItem[], wpw: number, holidays: Set<string>): Loads {
  const out: Loads = new Map();
  for (const it of items) {
    if (!it.people.length || !(it.alloc > 0) || !it.start || !it.finish || it.finish < it.start) continue;
    const days = workedDays(it, wpw, holidays);
    if (!days.length) continue;
    for (const [pid, part] of shareOf(it.people)) {
      const perDay = (it.alloc * part) / days.length;
      if (!(perDay > 0)) continue;
      let m = out.get(pid);
      if (!m) out.set(pid, (m = new Map()));
      for (const d of days) {
        const cell = m.get(d) ?? { hours: 0, items: [] };
        cell.hours += perDay;
        cell.items.push({ id: it.id, hours: perDay });
        m.set(d, cell);
      }
    }
  }
  return out;
}

// Hours a person has planned from `from` up to (not including) `to`, and the work types behind them.
export function cellLoad(loads: Loads, person: string, from: string, to: string) {
  const m = loads.get(person);
  let hours = 0;
  const by = new Map<string, number>();
  if (m) for (let d = from; d < to; d = addDays(d, 1)) {
    const c = m.get(d);
    if (!c) continue;
    hours += c.hours;
    for (const i of c.items) by.set(i.id, (by.get(i.id) ?? 0) + i.hours);
  }
  return { hours: round1(hours), items: [...by].map(([id, h]) => ({ id, hours: round1(h) })).sort((a, b) => b.hours - a.hours) };
}

// What one person can take from `from` up to (not including) `to`.
export function capacity(from: string, to: string, wpw: number, holidays: Set<string>, hpd: number): number {
  let n = 0;
  for (let d = from; d < to; d = addDays(d, 1)) if (isWorkday(d, wpw, holidays)) n++;
  return n * hpd;
}

// The highest day of a person from `from` on.
export function peak(loads: Loads, person: string, from = ''): number {
  let p = 0;
  for (const [d, c] of loads.get(person) ?? []) if (d >= from) p = Math.max(p, c.hours);
  return round1(p);
}

// Runs of working days over capacity, per person, from `from` on, in date order. A day off between two overloaded days
// does not break a run.
export function bottlenecks(loads: Loads, hpd: number, from: string, wpw: number, holidays: Set<string>): Bottleneck[] {
  const out: Bottleneck[] = [];
  for (const [person, m] of loads) {
    const over = [...m].filter(([d, c]) => d >= from && c.hours > hpd + 1e-9).sort(([a], [b]) => (a < b ? -1 : 1));
    let run: Bottleneck | null = null;
    let last = '';
    for (const [d, c] of over) {
      const gapFree = run && workdayList(addDays(last, 1), addDays(d, -1), wpw, holidays).length === 0;
      if (!run || !gapFree) {
        if (run) out.push(run);
        run = { person, start: d, end: d, days: 0, peak: 0, items: [] };
      }
      run.end = d; run.days++; run.peak = Math.max(run.peak, round1(c.hours));
      for (const i of c.items) if (!run.items.includes(i.id)) run.items.push(i.id);
      last = d;
    }
    if (run) out.push(run);
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : b.peak - a.peak));
}

// ── Effort-driven planning (#17, owner 8 Dec: "it should shrink"): the work (allocated hours) stays, each person keeps the
// pace the plan gave them, so more PICs make a type shorter and fewer make it longer (MS Project's effort-driven rule);
// more hours make it longer in proportion. Working days, rounded up; the start stays where it is.
export function effortDays(days: number, oldN: number, newN: number, oldAlloc: number, newAlloc: number): number {
  if (!(days > 0)) return days;
  let f = 1;
  if (oldN > 0 && newN > 0) f *= oldN / newN;
  if (oldAlloc > 0 && newAlloc > 0) f *= newAlloc / oldAlloc;
  return Math.max(1, Math.ceil(days * f - 1e-9));
}

// The last day of `n` working days from `start` (a start on a day off moves to the next working day first).
export function addWorkdays(start: string, n: number, wpw: number, holidays: Set<string>): string {
  let d = start, k = 0;
  for (let guard = 0; guard < 3660; guard++) {
    if (isWorkday(d, wpw, holidays) && ++k >= Math.max(1, n)) return d;
    d = addDays(d, 1);
  }
  return d;
}

// ── S-curve (#14): the planned line. Each work type's allocated hours spread evenly over its working days; the curve is
// the running total at the end of each week (Monday → Sunday). Read from the chart's rows, so an unsaved move shows.
export function weekOf(iso: string): string {
  const wd = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return addDays(iso, -((wd + 6) % 7));
}
export function weeksBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let w = weekOf(from); w <= to; w = addDays(w, 7)) out.push(w);
  return out;
}
export function plannedCurve(items: { start: string; finish: string; alloc: number; segments?: { start: string; finish: string }[] }[], weeks: string[], wpw: number, holidays: Set<string>): number[] {
  const perDay = new Map<string, number>();
  for (const it of items) {
    if (!(it.alloc > 0) || !it.start || !it.finish || it.finish < it.start) continue;
    const days = workedDays(it, wpw, holidays);
    for (const d of days) perDay.set(d, (perDay.get(d) ?? 0) + it.alloc / days.length);
  }
  const sorted = [...perDay].sort(([a], [b]) => (a < b ? -1 : 1));
  let i = 0, sum = 0;
  return weeks.map(w => {
    const end = addDays(w, 6);
    while (i < sorted.length && sorted[i][0] <= end) sum += sorted[i++][1];
    return round1(sum);
  });
}
