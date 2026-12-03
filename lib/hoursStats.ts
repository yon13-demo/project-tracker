import { CATEGORY_LABEL, isManualProject, logProjectCode, logProjectName, type WorkCategory, type WorkLog } from './worklog';
import { flattenTree, isLeafTask, type ProjectTask } from './tasks';
import { splitTaskHours } from './logHarian';

// Hours insights for the admin "Total jam kerja" panel. Leave days never count.

export type MonthTotal = { month: string; hours: number };
export type ProjectHours = { key: string; code: string; name: string; category: WorkCategory; manual: boolean; hours: number; share: number };
export type PersonHours = { userId: string; name: string; hours: number; days: number };
export type ProjectOption = { key: string; code: string; name: string };

const work = (logs: WorkLog[]) => logs.filter(l => !l.is_leave && (l.hours || 0) > 0);

// Listed projects by id, manual ones by name, Quotation/Training as one row each.
export function projectKeyOf(l: WorkLog) {
  const category = l.category || 'project';
  if (category !== 'project') return `c:${category}`;
  if (l.project_id) return `p:${l.project_id}`;
  return `m:${logProjectName(l).trim().toLowerCase()}`;
}

function describe(l: WorkLog) {
  const category = l.category || 'project';
  return category === 'project'
    ? { code: logProjectCode(l), name: logProjectName(l) || '—', category, manual: isManualProject(l) }
    : { code: '', name: CATEGORY_LABEL[category], category, manual: false };
}

export function monthTotals(logs: WorkLog[]): MonthTotal[] {
  const m = new Map<string, number>();
  for (const l of work(logs)) m.set(l.log_date.slice(0, 7), (m.get(l.log_date.slice(0, 7)) ?? 0) + (l.hours || 0));
  return [...m].sort(([a], [b]) => a.localeCompare(b)).map(([month, hours]) => ({ month, hours }));
}

// Projects ranked by hours; Quotation and Training always last.
export function projectHoursForMonth(logs: WorkLog[], month: string): ProjectHours[] {
  const m = new Map<string, ProjectHours>();
  let total = 0;
  for (const l of work(logs)) {
    if (!l.log_date.startsWith(month)) continue;
    const key = projectKeyOf(l);
    const row = m.get(key) ?? { key, ...describe(l), hours: 0, share: 0 };
    row.hours += l.hours || 0; total += l.hours || 0;
    m.set(key, row);
  }
  const rows = [...m.values()].map(r => ({ ...r, share: total ? r.hours / total : 0 }));
  const isProject = (r: ProjectHours) => r.category === 'project';
  return rows.sort((a, b) => Number(isProject(b)) - Number(isProject(a)) || b.hours - a.hours);
}

// People on one project: hours and distinct days, in one month or all time (month = null).
export function personHoursForProject(logs: WorkLog[], key: string, month: string | null): PersonHours[] {
  const m = new Map<string, { name: string; hours: number; days: Set<string> }>();
  for (const l of work(logs)) {
    if (projectKeyOf(l) !== key || (month && !l.log_date.startsWith(month))) continue;
    const p = m.get(l.user_id) ?? { name: l.profiles?.full_name || '—', hours: 0, days: new Set<string>() };
    p.hours += l.hours || 0; p.days.add(l.log_date);
    m.set(l.user_id, p);
  }
  return [...m].map(([userId, p]) => ({ userId, name: p.name, hours: p.hours, days: p.days.size }))
    .sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name));
}

export function projectOptions(logs: WorkLog[]): ProjectOption[] {
  const m = new Map<string, ProjectOption>();
  for (const l of work(logs)) {
    const key = projectKeyOf(l);
    if (!m.has(key)) { const d = describe(l); m.set(key, { key, code: d.code, name: d.name }); }
  }
  return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export type MonthTop = { month: string; total: number; top: ProjectHours[] };

// The n busiest projects (Quotation/Training excluded) of each of the latest `lastMonths` months, oldest first.
export function topProjectsByMonth(logs: WorkLog[], n: number, lastMonths = 6): MonthTop[] {
  return monthTotals(logs).slice(-lastMonths).map(({ month, hours }) => ({
    month, total: hours,
    top: projectHoursForMonth(logs, month).filter(r => r.category === 'project').slice(0, n),
  }));
}

// Colour follows the project, not its rank: the projects on screen get slots in order of
// their summed hours, so a project keeps one colour in every month. Past `slots`, none.
export function colorSlots(months: MonthTop[], slots: number): Map<string, number> {
  const sum = new Map<string, number>();
  for (const m of months) for (const p of m.top) sum.set(p.key, (sum.get(p.key) ?? 0) + p.hours);
  const order = [...sum].sort((a, b) => b[1] - a[1]).slice(0, slots).map(([k]) => k);
  return new Map(order.map((k, i) => [k, i]));
}

export type PersonShare = { userId: string; name: string; hours: number };

function sumByPerson(logs: WorkLog[], keep: (l: WorkLog) => boolean): PersonShare[] {
  const m = new Map<string, PersonShare>();
  for (const l of work(logs)) {
    if (!keep(l)) continue;
    const p = m.get(l.user_id) ?? { userId: l.user_id, name: l.profiles?.full_name || '—', hours: 0 };
    p.hours += l.hours || 0;
    m.set(l.user_id, p);
  }
  return [...m.values()].sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name));
}

// Everyone's hours in a month, busiest first (decides who gets a colour).
export const peopleInMonth = (logs: WorkLog[], month: string) =>
  sumByPerson(logs, l => l.log_date.startsWith(month));

// Who made up the hours of one or more projects (rows) in a month.
export function splitByPerson(logs: WorkLog[], month: string, keys: string[]): PersonShare[] {
  const wanted = new Set(keys);
  return sumByPerson(logs, l => l.log_date.startsWith(month) && wanted.has(projectKeyOf(l)));
}

export type PersonOption = { userId: string; name: string; hours: number };

// Everyone with work hours, by name (for the person picker).
export const personOptions = (logs: WorkLog[]): PersonOption[] =>
  sumByPerson(logs, () => true).sort((a, b) => a.name.localeCompare(b.name));

// `n` consecutive months ending at `last` ("YYYY-MM"), oldest first. Months without hours still count.
export function monthRange(last: string, n: number): string[] {
  const [y, m] = last.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (n - 1 - i), 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

// Whole percents that add up to exactly 100 (largest remainder).
export function roundPercents(values: number[]): number[] {
  const total = values.reduce((s, v) => s + v, 0);
  if (!total) return values.map(() => 0);
  const raw = values.map(v => (v / total) * 100);
  const out = raw.map(Math.floor);
  let left = 100 - out.reduce((s, v) => s + v, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) { if (left-- <= 0) break; out[i]++; }
  return out;
}

export type StripPiece = { key: string; hours: number; pct: number; items: ProjectHours[] };

// The month as one strip: pieces of at least `min` of the total, the rest merged into one 'rest' piece.
export function composition(items: ProjectHours[], min = 0.05): StripPiece[] {
  const sorted = [...items].sort((a, b) => b.hours - a.hours);
  const total = sorted.reduce((s, i) => s + i.hours, 0) || 1;
  const big = sorted.filter(i => i.hours / total >= min);
  const small = sorted.filter(i => i.hours / total < min);
  const pieces = big.map(i => ({ key: i.key, hours: i.hours, pct: 0, items: [i] }));
  if (small.length) pieces.push({ key: 'rest', hours: small.reduce((s, i) => s + i.hours, 0), pct: 0, items: small });
  const pcts = roundPercents(pieces.map(p => p.hours));
  return pieces.map((p, i) => ({ ...p, pct: pcts[i] }));
}

// One person's hours in each of `months`, with that person's projects, busiest first;
// share is of the person's month.
export function personMonths(logs: WorkLog[], userId: string, months: string[]): MonthTop[] {
  const mine = logs.filter(l => l.user_id === userId);
  return months.map(month => {
    const top = projectHoursForMonth(mine, month).sort((a, b) => b.hours - a.hours);
    return { month, total: top.reduce((s, p) => s + p.hours, 0), top };
  });
}

// ─── Workload and work types (the Automation workbook's Monitoring PIC and Project sheets) ─────────────
export const DAY_HOURS = 8; // a working day; more logged in one day = overload ("bentrok")

export type PersonLoad = { hours: number; workDays: number; overloadDays: number; multiDays: number; manDays: number; holidayDays: number };

// One person's days in a month (or all time): days with hours, days over DAY_HOURS, and days within
// DAY_HOURS spent on more than one activity (project / quotation / training / other).
// `offDays`: public holidays that are days off; days with hours on them are counted in holidayDays.
export function personLoad(logs: WorkLog[], userId: string, month: string | null, offDays?: Set<string>): PersonLoad {
  const days = new Map<string, { hours: number; keys: Set<string> }>();
  for (const l of work(logs)) {
    if (l.user_id !== userId || (month && !l.log_date.startsWith(month))) continue;
    const d = days.get(l.log_date) ?? { hours: 0, keys: new Set<string>() };
    d.hours += l.hours || 0; d.keys.add(projectKeyOf(l));
    days.set(l.log_date, d);
  }
  const list = [...days.values()];
  const hours = list.reduce((s, d) => s + d.hours, 0);
  return {
    hours, workDays: list.length, manDays: hours / DAY_HOURS,
    overloadDays: list.filter(d => d.hours > DAY_HOURS + 1e-9).length,
    multiDays: list.filter(d => d.hours <= DAY_HOURS + 1e-9 && d.keys.size > 1).length,
    holidayDays: offDays ? [...days.keys()].filter(d => offDays.has(d)).length : 0,
  };
}

// "Beban tinggi": more than `factor` × the average hours of everyone with hours that month.
export function isHighLoad(logs: WorkLog[], userId: string, month: string, factor = 1.25): boolean {
  const people = peopleInMonth(logs, month);
  if (people.length < 2) return false;
  const avg = people.reduce((s, p) => s + p.hours, 0) / people.length;
  return (people.find(p => p.userId === userId)?.hours ?? 0) > factor * avg;
}

export type TaskStatus = 'not_started' | 'running' | 'done';
export type TaskRow = {
  task: ProjectTask; hours: number; manDays: number; people: PersonShare[];
  first: string | null; last: string | null; progress: number; status: TaskStatus;
};

// One registered project's tasks: hours per task (typed task hours kept, the rest of a line shared equally
// by its tasks without hours), who worked on it, first and last day, approved progress and status.
// Listed: the standard Automation tasks always, other tasks once they have hours. Hours of lines without a
// task (or not split to one) are returned as `unassigned`. `month` = null for all time; status is all-time.
export function taskBreakdown(logs: WorkLog[], projectId: string, tasks: ProjectTask[], month: string | null): { rows: TaskRow[]; unassigned: number } {
  const own = tasks.filter(t => t.project_id === projectId);
  const acc = new Map<string, { hours: number; people: Map<string, PersonShare>; first: string | null; last: string | null; ever: number }>();
  const get = (id: string) => acc.get(id) ?? acc.set(id, { hours: 0, people: new Map(), first: null, last: null, ever: 0 }).get(id)!;
  let unassigned = 0;
  for (const l of work(logs)) {
    if (l.project_id !== projectId || (l.category || 'project') !== 'project') continue;
    const inScope = !month || l.log_date.startsWith(month);
    const lineTasks = (l.tasks ?? []).filter(x => own.some(t => t.id === x.task_id));
    if (!lineTasks.length) { if (inScope) unassigned += l.hours || 0; continue; }
    const { split, leftover } = splitTaskHours(l.hours || 0, lineTasks);
    if (inScope) unassigned += leftover;
    for (const s of split) {
      const a = get(s.task_id);
      a.ever += s.hours;
      if (!inScope) continue;
      a.hours += s.hours;
      const p = a.people.get(l.user_id) ?? { userId: l.user_id, name: l.profiles?.full_name || '—', hours: 0 };
      p.hours += s.hours; a.people.set(l.user_id, p);
      if (!a.first || l.log_date < a.first) a.first = l.log_date;
      if (!a.last || l.log_date > a.last) a.last = l.log_date;
    }
  }
  const rows = flattenTree(own, { includeArchived: true })
    .map(r => r.task)
    .filter(t => acc.get(t.id)?.hours || (!t.archived_at && !t.parent_id && t.discipline === 'electrical_automation' && isLeafTask(own, t.id)))
    .map(t => {
      const a = acc.get(t.id);
      const status: TaskStatus = t.progress >= 1 ? 'done' : (a?.ever || t.progress > 0) ? 'running' : 'not_started';
      return {
        task: t, hours: a?.hours ?? 0, manDays: (a?.hours ?? 0) / DAY_HOURS,
        people: [...(a?.people.values() ?? [])].sort((x, y) => y.hours - x.hours || x.name.localeCompare(y.name)),
        first: a?.first ?? null, last: a?.last ?? null, progress: t.progress, status,
      };
    });
  return { rows, unassigned: Math.round(unassigned * 100) / 100 };
}
