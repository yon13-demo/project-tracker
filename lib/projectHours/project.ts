// One project's page (/proyek/[kode], REWORK-PLAN step H2): the answer of ph_project(code) (schema v19) and what the page
// works out from it. One progress formula, the Project Hours one: each work type's approved progress × its allocated
// hours, over the allocated hours of the 8 types (the TV and the Explorer give the same figure; ph-v19.sql checks it).

import { PH_DISCIPLINES, type PhDiscipline } from './discipline';

export type PpTask = {
  id: string; parent_id: string | null; discipline: string; wbs: string; name: string; sort_order: number;
  progress: number; type_slot: number | null; mode: string | null; constraint: string | null; constraint_date: string | null;
  plan_start: string | null; plan_finish: string | null; allocated: number | null;
  base_start: string | null; base_finish: string | null; base_hours: number | null;
  opening_hours?: number | null;
  hours: number; first_log: string | null; last_log: string | null; pending: number | null;
  pics: string[]; last_pic: string | null; signals: string[];
};
export type PpPerson = { name: string; hours: number; last_log: string | null; weeks: { week: string; hours: number }[] };
export type PpChange = { at: string; by: string | null; task_id: string | null; field: string; old: unknown; new: unknown; reason: string };
export type PpData = {
  discipline?: { key: PhDiscipline; label: string; short_label: string; task_names?: string[]; short_names?: string[] };
  today: string;
  project: { id: string; code: string; name: string; client: string; description: string; active: boolean };
  plan: { version: number; seeded_at: string; updated_at: string; proposal_upload: number | null; baseline_at: string | null } | null;
  tasks: PpTask[]; links: { from: string; to: string; type: string; lag: number }[];
  people: PpPerson[]; untasked_hours: number; changes: PpChange[];
};
export type PpStatus = 'Selesai' | 'Terlambat' | 'Berjalan' | 'Belum mulai';

// Short names of the 8 work types, by slot (the TV card's "Dari PLC 80%, HMI 80% …").
export const TYPE_SHORT = [...PH_DISCIPLINES.electrical_automation.shortTypes];
export function typeShortOf(slot: number, discipline: PhDiscipline = 'electrical_automation', custom?: string[]): string {
  return custom?.[slot - 1] ?? PH_DISCIPLINES[discipline].shortTypes[slot - 1] ?? `Tipe ${slot}`;
}
export const SIGNAL_LABEL: Record<string, string> = { blocker: 'Blocker', menunggu_klien: 'Menunggu klien', keputusan: 'Menunggu keputusan', material: 'Material', sdm: 'SDM' };
export const DISCIPLINE_LABEL: Record<string, string> = {
  electrical_automation: 'Electrical & Automation', process: 'Process', mechanical: 'Mechanical', procurement: 'Procurement',
  manufacturing: 'Manufacturing', '3d': '3D',
};

const num = (x: unknown) => (x == null ? 0 : Number(x) || 0);
const done = (t: PpTask) => num(t.progress) >= 1;

// Late = its plan finish has passed (today itself is not late) and it is not done.
export function taskStatus(t: PpTask, today: string): PpStatus {
  if (done(t)) return 'Selesai';
  if (t.plan_finish && t.plan_finish < today) return 'Terlambat';
  return num(t.hours) > 0 || num(t.progress) > 0 ? 'Berjalan' : 'Belum mulai';
}

// A task's hours with its sub-tasks' (ph_project gives each task its own).
export function rolledHours(tasks: PpTask[]): Map<string, number> {
  const kids = new Map<string | null, PpTask[]>();
  for (const t of tasks) kids.set(t.parent_id, [...(kids.get(t.parent_id) ?? []), t]);
  const out = new Map<string, number>();
  const sum = (t: PpTask): number => {
    const v = num(t.hours) + (kids.get(t.id) ?? []).reduce((s, k) => s + sum(k), 0);
    out.set(t.id, v);
    return v;
  };
  tasks.filter(t => !t.parent_id || !tasks.some(p => p.id === t.parent_id)).forEach(sum);
  return out;
}

export const typeRows = (tasks: PpTask[]) => tasks.filter(t => t.type_slot != null).sort((a, b) => (a.type_slot ?? 0) - (b.type_slot ?? 0));

// The other tasks as a tree: sub-tasks of a work type first (by type), then the other disciplines' trees.
export function otherRows(tasks: PpTask[]): { task: PpTask; depth: number }[] {
  const isType = new Set(tasks.filter(t => t.type_slot != null).map(t => t.id));
  const kids = new Map<string | null, PpTask[]>();
  for (const t of tasks) if (!isType.has(t.id)) kids.set(t.parent_id, [...(kids.get(t.parent_id) ?? []), t]);
  const order = (l: PpTask[]) => [...l].sort((a, b) => a.sort_order - b.sort_order || a.wbs.localeCompare(b.wbs, 'en', { numeric: true }) || a.name.localeCompare(b.name));
  const out: { task: PpTask; depth: number }[] = [];
  const walk = (t: PpTask, depth: number) => { out.push({ task: t, depth }); order(kids.get(t.id) ?? []).forEach(k => walk(k, depth + 1)); };
  for (const ty of typeRows(tasks)) order(kids.get(ty.id) ?? []).forEach(k => walk(k, 0));
  const roots = tasks.filter(t => !isType.has(t.id) && !t.parent_id);
  const byDisc = [...new Set(roots.map(t => t.discipline))].sort((a, b) => (a === 'electrical_automation' ? -1 : b === 'electrical_automation' ? 1 : a.localeCompare(b)));
  for (const d of byDisc) order(roots.filter(t => t.discipline === d)).forEach(t => walk(t, 0));
  return out;
}

export type PpSummary = {
  allocated: number; used: number; earned: number; progress: number | null;
  from: { slot: number; short: string; progress: number; earned: number }[];
  planStart: string | null; planFinish: string | null; baseFinish: string | null; late: number;
};
export function projectSummary(d: PpData): PpSummary {
  const ty = typeRows(d.tasks), h = rolledHours(d.tasks);
  const disc: PhDiscipline = d.discipline?.key === 'process' ? 'process' : 'electrical_automation';
  const shortNames = d.discipline?.short_names;
  const allocated = ty.reduce((s, t) => s + num(t.allocated), 0);
  const earnedOf = (t: PpTask) => num(t.allocated) * (done(t) ? 1 : num(t.progress));
  const earned = ty.reduce((s, t) => s + earnedOf(t), 0);
  const dates = (k: 'plan_start' | 'plan_finish' | 'base_finish') => ty.map(t => t[k]).filter((x): x is string => Boolean(x)).sort();
  const starts = dates('plan_start'), finishes = dates('plan_finish'), bases = dates('base_finish');
  return {
    allocated, earned, used: ty.reduce((s, t) => s + (h.get(t.id) ?? 0), 0),
    progress: allocated > 0 ? earned / allocated : null,
    from: ty.filter(t => earnedOf(t) > 0).map(t => ({ slot: t.type_slot!, short: typeShortOf(t.type_slot!, disc, shortNames) || t.name, progress: done(t) ? 1 : num(t.progress), earned: earnedOf(t) }))
      .sort((a, b) => b.earned - a.earned || a.slot - b.slot),
    planStart: starts[0] ?? null, planFinish: finishes[finishes.length - 1] ?? null, baseFinish: bases[bases.length - 1] ?? null,
    late: ty.filter(t => taskStatus(t, d.today) === 'Terlambat').length,
  };
}

// The timeline's window: from the first of the month of its earliest date to the end of the month of its latest
// (plan, baseline and today); without dates, the 3 months around today. pos(date) is a percentage of the window.
export function timelineScale(tasks: PpTask[], today: string) {
  const all = tasks.flatMap(t => [t.plan_start, t.plan_finish, t.base_start, t.base_finish]).filter((x): x is string => Boolean(x));
  const ymd = (y: number, m: number, dd: number) => new Date(Date.UTC(y, m, dd)).toISOString().slice(0, 10);
  const lo = all.length ? [...all, today].sort()[0] : ymd(+today.slice(0, 4), +today.slice(5, 7) - 2, 1);
  const hi = all.length ? [...all, today].sort().reverse()[0] : ymd(+today.slice(0, 4), +today.slice(5, 7), 1);   // months count from 0: this is next month
  const min = ymd(+lo.slice(0, 4), +lo.slice(5, 7) - 1, 1);
  const max = ymd(+hi.slice(0, 4), +hi.slice(5, 7), 0);
  const t0 = Date.parse(min), span = Date.parse(max) - t0 + 86_400_000;
  const pos = (iso: string) => Math.max(0, Math.min(100, ((Date.parse(iso) - t0) / span) * 100));
  const months: string[] = [];
  for (let m = 0; ; m++) { const x = ymd(+min.slice(0, 4), +min.slice(5, 7) - 1 + m, 1); if (x > max) break; months.push(x); }
  return { min, max, pos, months };
}

// Hours per person on the last n weeks (Mondays), for the small table on the page.
export function weekGrid(people: PpPerson[], today: string, n = 8) {
  const t = Date.parse(today + 'T00:00:00Z'), dow = (new Date(t).getUTCDay() + 6) % 7;
  const monday = t - dow * 86_400_000;
  const weeks = Array.from({ length: n }, (_, i) => new Date(monday - (n - 1 - i) * 7 * 86_400_000).toISOString().slice(0, 10));
  const rows = people.map(p => ({ name: p.name, total: num(p.hours), values: weeks.map(w => num(p.weeks.find(x => x.week === w)?.hours)) }));
  return { weeks, rows, max: Math.max(0, ...rows.flatMap(r => r.values)) };
}
