// Rencana (DHTMLX Gantt PRO, PROJECT_HOURS_DASHBOARD.md §13.7 / §13.14): turns the Explorer data (ph_explorer) and the
// Weave plans (ph_plan_get, schema v12/v13) into the rows, links and baselines of the Gantt, and an edited chart back into
// the change sets ph_plan_apply saves. Pure, so it is tested without a browser.
// A project with a Weave plan shows the plan's dates, constraints and links and can be edited by planners; one without
// (not linked yet, or no plan seeded) shows the MS Project dates of the last upload, read-only.
import { addDays, mppOf, type PhData, type PhProject, type PhTypeRow } from './explorer';

export type ConstraintType = 'asap' | 'alap' | 'snet' | 'snlt' | 'fnet' | 'fnlt' | 'mso' | 'mfo';
export type PlanTask = {
  task_id: string; type_slot: number; start: string | null; finish: string | null; duration_days: number | null; allocated_hours: number;
  mode?: 'auto' | 'manual'; constraint_type?: ConstraintType; constraint_date?: string | null; name?: string; progress?: number;
  segments?: { start: string; finish: string }[];   // v22: the parts of a split type (two or more)
};
export type PlanLink = { id: number; from_slot: number; to_slot: number; from_task?: string; to_task?: string; type: 'FS' | 'SS' | 'FF' | 'SF'; lag_days: number; active: boolean };
export type PlanBaseline = { tasks: { task_id: string; type_slot: number; start: string | null; finish: string | null; hours?: number }[]; taken_at: string; count?: number };
export type PlanChange = { batch_id: number; at: string; task_id: string | null; field: string; old: unknown; new: unknown; reason: string; by: string | null };
export type PlanGet = {
  plan: { version: number; updated_at?: string; updated_by?: string | null } | null; tasks: PlanTask[]; links: PlanLink[];
  baseline: PlanBaseline | null; can_plan?: boolean; changes?: PlanChange[];
  people?: { task_id: string; profile_id: string; name: string; share: number | null }[];
};
// An Automation person (ph_team, schema v15): a lane of the "Tim" view and an option of the PIC picker.
export type TeamMember = { id: string; name: string; full_name: string };

export type RowKind = 'done' | 'late' | 'run' | 'next' | 'none';
export type GanttRow = {
  id: string; text: string; type: 'project' | 'task'; parent: string | 0; open?: boolean;
  start_date?: string | Date; end_date?: string | Date; unscheduled?: boolean; progress: number; readonly?: boolean;
  constraint_type?: ConstraintType; constraint_date?: string | Date;
  // ours, for columns, colours, grouping and saving
  kind: RowKind | 'project'; pic: string; health: string; project: string; slot: number | null;
  hours: string; finish: string | null; source: 'plan' | 'mpp' | null;
  task_id?: string; project_id?: string;
  segments?: { start: string; finish: string }[];   // a split type's parts (inclusive days); the bar is their envelope
  alloc?: number; actual?: number;   // hours, for the lane totals
  assigned?: string[];               // profile ids of the people planned on it (ph_plan_people), sorted
  shares?: Record<string, number>;   // v26: a PIC's part of the hours (0–1) where set; the others share the rest equally
  mpp?: { pct: number; date: string; prev: number | null } | null;   // v28: the weekly meeting's % (MS Project)
  anchor?: string;   // a plan row with no predecessor keeps its start: held by an SNET on that date that is not saved
};
export type GanttLink = { id: string; source: string; target: string; type: '0' | '1' | '2' | '3'; lag: number };
export type GanttBaseline = { id: string; task_id: string; start_date: string; end_date: string };

const LINK_TYPE = { FS: '0', SS: '1', FF: '2', SF: '3' } as const;
const LINK_NAME = { 0: 'FS', 1: 'SS', 2: 'FF', 3: 'SF' } as const;
export const rowId = (p: number, slot?: number) => (slot == null ? `p${p}` : `p${p}t${slot}`);

// Colour of a work type against the reference date: finished, past its finish and not finished, running, still ahead.
export function rowKind(t: Pick<PhTypeRow, 'status'>, start: string | null, finish: string | null, ref: string): RowKind {
  if (t.status === 'Selesai') return 'done';
  if (!start || !finish) return 'none';
  if (finish < ref) return 'late';
  if (start <= ref) return 'run';
  return 'next';
}

const fmtHours = (t: PhTypeRow) => `${Math.round(t.actual)} / ${Math.round(t.allocated)} h`;

export function buildGantt(data: PhData, plans: Record<string, PlanGet | undefined>, opts: { flat?: boolean } = {}) {
  const ref = data.ref_date;
  const rows: GanttRow[] = [], links: GanttLink[] = [], baselines: GanttBaseline[] = [];
  for (const p of data.projects) {
    const plan = p.project_id ? plans[p.project_id] : undefined;
    const hasPlan = !!plan?.plan;
    const pid = rowId(p.slot);
    if (!opts.flat) {
      rows.push({ id: pid, text: p.name, type: 'project', parent: 0, open: true, progress: p.progress, readonly: true,
        kind: 'project', pic: (p.pics ?? []).join(', '), health: p.health, project: p.name, slot: null,
        hours: `${Math.round(p.actual)} / ${Math.round(p.allocated)} h`, finish: p.plan_finish, source: hasPlan ? 'plan' : 'mpp',
        alloc: p.allocated, actual: p.actual });
    }
    const incoming = new Set(hasPlan ? plan!.links.filter(l => l.active).map(l => l.to_slot) : []);
    for (const t of p.types) {
      const pt = plan?.tasks.find(x => x.type_slot === t.slot);
      const start = hasPlan ? pt?.start ?? null : t.plan_start;
      const finish = hasPlan ? pt?.finish ?? null : t.plan_finish;
      const id = rowId(p.slot, t.slot);
      const dated = !!(start && finish);
      const row: GanttRow = { id, text: opts.flat ? `${p.name} · ${t.name}` : `${t.slot}. ${t.name}`, type: 'task', parent: opts.flat ? 0 : pid,
        ...(dated ? { start_date: start!, end_date: addDays(finish!, 1) } : { unscheduled: true }),   // the Gantt's end is exclusive
        progress: Math.max(0, Math.min(1, t.progress || 0)), readonly: !hasPlan || !pt,
        kind: rowKind(t, start, finish, ref), pic: t.pic_last ?? '', health: p.health, project: p.name, slot: t.slot,
        hours: fmtHours(t), finish, source: hasPlan ? 'plan' : dated ? 'mpp' : null, alloc: t.allocated, actual: t.actual, mpp: mppOf(t) };
      if (hasPlan && pt) {
        row.task_id = pt.task_id;
        row.assigned = (plan!.people ?? []).filter(x => x.task_id === pt.task_id).map(x => x.profile_id).sort();
        const sh = (plan!.people ?? []).filter(x => x.task_id === pt.task_id && x.share != null);
        // always set (empty = equal): the chart keeps a field a new row leaves out, so a split undone would linger there
        row.shares = Object.fromEntries(sh.map(x => [x.profile_id, Number(x.share)]));
        row.project_id = p.project_id!;
        if ((pt.segments?.length ?? 0) >= 2) row.segments = pt.segments!.map(x => ({ start: String(x.start).slice(0, 10), finish: String(x.finish).slice(0, 10) }));
        const ct = pt.constraint_type ?? 'asap';
        if (ct !== 'asap' && pt.constraint_date) { row.constraint_type = ct; row.constraint_date = pt.constraint_date; }
        else if (ct === 'asap' && dated && !incoming.has(t.slot)) { row.constraint_type = 'snet'; row.constraint_date = start!; row.anchor = start!; }
        else row.constraint_type = ct;
      } else if (dated) {
        // MS Project dates are read-only and never rescheduled: anchored where they are.
        row.constraint_type = 'snet'; row.constraint_date = start!; row.anchor = start!;
      }
      rows.push(row);
    }
    if (hasPlan) {
      for (const l of plan!.links) {
        if (!l.active) continue;
        links.push({ id: `${pid}l${l.id}`, source: rowId(p.slot, l.from_slot), target: rowId(p.slot, l.to_slot), type: LINK_TYPE[l.type] ?? '0', lag: l.lag_days });
      }
      for (const b of plan!.baseline?.tasks ?? []) {
        if (!b.start || !b.finish) continue;
        baselines.push({ id: `${pid}b${b.type_slot}`, task_id: rowId(p.slot, b.type_slot), start_date: b.start, end_date: addDays(b.finish, 1) });
      }
    }
  }
  return { rows, links, baselines };
}

// Format a task row as "Project · Work Type" without duplicating the project name in flat mode (Tim/Tipe/Health).
export function taskDisplayLabel(row: Pick<GanttRow, 'project' | 'text'>): string {
  const clean = row.text.replace(/^\d+\.\s*/, '').trim();
  const project = (row.project ?? '').trim();
  if (!project) return clean;
  const prefix = `${project} · `;
  if (clean.toLowerCase().startsWith(prefix.toLowerCase())) {
    const rest = clean.slice(prefix.length).replace(/^\d+\.\s*/, '').trim();
    return rest ? `${project} · ${rest}` : project;
  }
  return `${project} · ${clean}`;
}

// Counts for the header line: how many projects show a Weave plan, how many only MS Project dates.
export function planCoverage(projects: PhProject[], plans: Record<string, PlanGet | undefined>) {
  const withPlan = projects.filter(p => p.project_id && plans[p.project_id]?.plan).length;
  return { withPlan, mppOnly: projects.length - withPlan, notLinked: projects.filter(p => !p.project_id).length };
}

// ── From the edited chart back to the database ──
const pad = (n: number) => String(n).padStart(2, '0');
// A date as the chart holds it (Date in local time, or "YYYY-MM-DD[ HH:mm]") → "YYYY-MM-DD".
export function isoDay(d: unknown): string | null {
  if (!d) return null;
  // A zoned ISO time ("…T17:00:00.000Z") is a moment: its day is the local one, not the text's.
  if (typeof d === 'string' && /T\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/.test(d)) return isoDay(new Date(d));
  if (typeof d === 'string') return /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : null;
  if (d instanceof Date && !isNaN(d.getTime())) return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return null;
}
// The chart's end is exclusive (the morning after the last day); the plan stores the last working day.
export const lastDay = (end: unknown) => { const e = isoDay(end); return e ? addDays(e, -1) : null; };

export type TaskChange = { task_id: string; start?: string | null; finish?: string | null; constraint_type?: ConstraintType; constraint_date?: string | null; people?: string[];
  allocated_hours?: number; segments?: { start: string; finish: string }[]; shares?: Record<string, number | null> };
export type LinkChange = { from_task: string; to_task: string; type?: 'FS' | 'SS' | 'FF' | 'SF'; lag_days?: number; remove?: true };
export type ProjectChanges = { project_id: string; project: string; tasks: TaskChange[]; links: LinkChange[];
  moved: number; people: number; hours: number; parts: number; finishBefore: string | null; finishAfter: string | null };

// What a row's constraint means for the database: the load-time anchor is not a real constraint.
function savedConstraint(r: Pick<GanttRow, 'constraint_type' | 'constraint_date' | 'anchor'>): { type: ConstraintType; date: string | null } {
  const type = (r.constraint_type ?? 'asap') as ConstraintType;
  const date = type === 'asap' || type === 'alap' ? null : isoDay(r.constraint_date);
  if (r.anchor && type === 'snet' && date === r.anchor) return { type: 'asap', date: null };
  return { type, date };
}

// The chart before and after edits → one change set per planned project, plus what moved and the finish before → after.
export function planDiff(before: { rows: GanttRow[]; links: GanttLink[] }, after: { rows: GanttRow[]; links: GanttLink[] }): ProjectChanges[] {
  const byId = new Map(after.rows.map(r => [String(r.id), r]));
  const taskOf = new Map(before.rows.filter(r => r.task_id).map(r => [String(r.id), r]));
  const out = new Map<string, ProjectChanges>();
  const get = (r: GanttRow) => {
    if (!out.has(r.project_id!)) out.set(r.project_id!, { project_id: r.project_id!, project: r.project, tasks: [], links: [], moved: 0, people: 0, hours: 0, parts: 0, finishBefore: null, finishAfter: null });
    return out.get(r.project_id!)!;
  };
  for (const b of before.rows) {
    if (!b.task_id || !b.project_id) continue;
    const a = byId.get(String(b.id));
    if (!a) continue;
    const ch: TaskChange = { task_id: b.task_id };
    const s0 = b.unscheduled ? null : isoDay(b.start_date), f0 = b.unscheduled ? null : lastDay(b.end_date);
    const s1 = a.unscheduled ? null : isoDay(a.start_date), f1 = a.unscheduled ? null : lastDay(a.end_date);
    if (s0 !== s1 || f0 !== f1) { ch.start = s1; ch.finish = f1; }
    const c0 = savedConstraint(b), c1 = savedConstraint(a);
    if (c0.type !== c1.type || c0.date !== c1.date) { ch.constraint_type = c1.type; ch.constraint_date = c1.date; }
    const p0 = [...(b.assigned ?? [])].sort().join(','), p1 = [...(a.assigned ?? [])].sort().join(',');
    if (p0 !== p1) ch.people = [...(a.assigned ?? [])].sort();
    // The split of the hours between the PICs (v26): every PIC of the type, a share or null (= an equal part of the rest).
    // Compared for the PICs the type has after the edit, so a PIC added or removed without any split sends none.
    const ids = [...(a.assigned ?? [])].sort();
    const sh = (r: GanttRow) => JSON.stringify(ids.map(id => [id, r.shares?.[id] ?? null]));
    if (ids.length && sh(b) !== sh(a)) ch.shares = Object.fromEntries(ids.map(id => [id, a.shares?.[id] ?? null]));
    // Allocated hours, changed in the task editor (saved by ph_plan_set_task since v15).
    if (Math.abs(Number(b.alloc ?? 0) - Number(a.alloc ?? 0)) > 1e-9) ch.allocated_hours = Number(a.alloc ?? 0);
    // A split type's parts (v22). Its dates always go with its parts: dates alone make it one bar again on the server.
    const g0 = JSON.stringify(b.segments ?? []), g1 = JSON.stringify(a.segments ?? []);
    if (g0 !== g1) ch.segments = a.segments ?? [];
    else if ((a.segments?.length ?? 0) >= 2 && 'start' in ch) ch.segments = a.segments;
    if (Object.keys(ch).length > 1) { const pc = get(b); pc.tasks.push(ch); if ('start' in ch) pc.moved++; if (ch.people || ch.shares) pc.people++; if ('allocated_hours' in ch) pc.hours++; if (g0 !== g1) pc.parts++; }
  }
  const key = (l: GanttLink) => `${l.source}>${l.target}`;
  const l0 = new Map(before.links.map(l => [key(l), l])), l1 = new Map(after.links.map(l => [key(l), l]));
  for (const [k, l] of l1) {
    const s = taskOf.get(String(l.source)), t = taskOf.get(String(l.target));
    if (!s || !t || s.project_id !== t.project_id) continue;   // only links inside one planned project are saved
    const o = l0.get(k);
    const type = LINK_NAME[Number(l.type) as 0 | 1 | 2 | 3] ?? 'FS', lag = Math.round(Number(l.lag) || 0);
    if (o && String(o.type) === String(l.type) && Math.round(Number(o.lag) || 0) === lag) continue;
    get(t).links.push({ from_task: s.task_id!, to_task: t.task_id!, type, lag_days: lag });
  }
  for (const [k, l] of l0) {
    if (l1.has(k)) continue;
    const s = taskOf.get(String(l.source)), t = taskOf.get(String(l.target));
    if (!s || !t) continue;
    get(t).links.push({ from_task: s.task_id!, to_task: t.task_id!, remove: true });
  }
  for (const pc of out.values()) {
    const fin = (rows: GanttRow[]) => rows.filter(r => r.project_id === pc.project_id && !r.unscheduled).map(r => lastDay(r.end_date)).filter((x): x is string => !!x).sort().pop() ?? null;
    pc.finishBefore = fin(before.rows);
    pc.finishAfter = fin(after.rows);
  }
  return [...out.values()].filter(pc => pc.tasks.length || pc.links.length);
}

// Working days from a to b (b later: positive), Monday–Friday or with Saturday, minus holidays; for "+N hari kerja".
export function workdaysBetween(a: string, b: string, workdaysPerWeek: number, holidays: Set<string> = new Set()): number {
  if (a === b) return 0;
  const sign = a < b ? 1 : -1;
  const [from, to] = sign > 0 ? [a, b] : [b, a];
  let n = 0;
  for (let d = addDays(from, 1); d <= to; d = addDays(d, 1)) {
    const wd = new Date(`${d}T00:00:00Z`).getUTCDay();   // 0 = Sunday
    const iso = wd === 0 ? 7 : wd;
    if (iso <= workdaysPerWeek && !holidays.has(d)) n++;
  }
  return sign * n;
}

// The lane of a row in the "Tim" view: the first person planned on it; else the team member who last logged hours on it
// in Weave (by the Log Harian name); else a lane for that name; else "Belum ditugaskan" ('').
export function laneOf(r: Pick<GanttRow, 'assigned' | 'pic'>, team: TeamMember[]): string {
  if (r.assigned?.length) return r.assigned[0];
  if (!r.pic) return '';
  const m = team.find(t => t.name === r.pic);
  return m ? m.id : `log:${r.pic}`;
}
