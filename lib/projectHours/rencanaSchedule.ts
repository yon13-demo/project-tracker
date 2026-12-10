// Open-source auto-scheduling, critical-path (CPM), and slack engine for /proyek/rencana.
// Replaces @dhx/trial-react-gantt's proprietary autoScheduling & criticalPath extensions.
// Pure UTC ISO-date math (YYYY-MM-DD), fully unit-tested without a browser.
import { addDays } from './explorer';
import { isoDay, lastDay, workdaysBetween, type ConstraintType, type GanttLink, type GanttRow } from './rencana';
import { isWorkday, workdayList } from './rencanaLoad';
import { moveTo, workDaysOf } from './rencanaSplit';

export type ScheduleOpts = {
  wpw: number;
  holidays: Set<string>;
};

export type ScheduleResult = {
  rows: GanttRow[];
  movedIds: string[];
  conflicts: { id: string; reason: string }[];
  cycles: string[];
};

export type AnalysisResult = {
  slack: Map<string, number>;
  criticalTasks: Set<string>;
  criticalLinks: Set<string>;
  cycle: boolean;
};

const toLocalDate = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`);
const exclusiveDate = (finishIso: string) => toLocalDate(addDays(finishIso, 1));

/** Next workday on or after `iso` (or before if `dir < 0`). */
export function snapWorkday(iso: string, dir: 1 | -1, wpw: number, holidays: Set<string>): string {
  let d = iso;
  for (let i = 0; i < 400; i++) {
    if (isWorkday(d, wpw, holidays)) return d;
    d = addDays(d, dir);
  }
  return d;
}

/** Shift `iso` by `delta` working days (delta > 0 forward, delta < 0 backward, delta === 0 keeps `iso`). */
export function shiftWorkdays(iso: string, delta: number, wpw: number, holidays: Set<string>): string {
  if (delta === 0) return iso;
  const step = delta > 0 ? 1 : -1;
  let d = iso;
  let rem = Math.abs(delta);
  for (let guard = 0; guard < 5000 && rem > 0; guard++) {
    d = addDays(d, step);
    if (isWorkday(d, wpw, holidays)) rem--;
  }
  return d;
}

/** Inclusive working-day duration of a task (at least 1 when dated). */
export function taskWorkdays(row: Pick<GanttRow, 'start_date' | 'end_date' | 'segments' | 'unscheduled'>, wpw: number, holidays: Set<string>): number {
  if (row.unscheduled) return 0;
  const s = isoDay(row.start_date), f = lastDay(row.end_date);
  if (!s || !f || f < s) return 0;
  const n = workDaysOf(s, f, row.segments, wpw, holidays).length;
  return Math.max(1, n);
}

/** Inclusive finish date for a task starting at `startIso` spanning `dur` working days (>= 1). */
export function finishFromStart(startIso: string, dur: number, wpw: number, holidays: Set<string>): string {
  const want = Math.max(1, Math.round(dur));
  let d = startIso;
  let count = 0;
  for (let guard = 0; guard < 5000; guard++) {
    if (isWorkday(d, wpw, holidays)) {
      count++;
      if (count >= want) return d;
    }
    d = addDays(d, 1);
  }
  return d;
}

/** Inclusive start date for a task finishing on `finishIso` spanning `dur` working days (>= 1). */
export function startFromFinish(finishIso: string, dur: number, wpw: number, holidays: Set<string>): string {
  const want = Math.max(1, Math.round(dur));
  let d = finishIso;
  let count = 0;
  for (let guard = 0; guard < 5000; guard++) {
    if (isWorkday(d, wpw, holidays)) {
      count++;
      if (count >= want) return d;
    }
    d = addDays(d, -1);
  }
  return d;
}

/** Earliest start date imposed on successor `sDur` by link `l` from predecessor `[pStart, pFinish]`. */
export function linkMinStart(
  pStart: string,
  pFinish: string,
  sDur: number,
  type: GanttLink['type'],
  lag: number,
  wpw: number,
  holidays: Set<string>,
): string {
  const lg = Math.round(Number(lag) || 0);
  if (type === '0') {
    // FS: starts next workday after pFinish (+ lag workdays)
    return shiftWorkdays(pFinish, 1 + lg, wpw, holidays);
  }
  if (type === '1') {
    // SS: starts on or after pStart (+ lag workdays)
    const base = lg === 0 ? pStart : shiftWorkdays(pStart, lg, wpw, holidays);
    return lg === 0 ? base : snapWorkday(base, 1, wpw, holidays);
  }
  if (type === '2') {
    // FF: finishes on or after pFinish (+ lag workdays)
    const minFin = lg === 0 ? pFinish : shiftWorkdays(pFinish, lg, wpw, holidays);
    return startFromFinish(minFin, sDur, wpw, holidays);
  }
  // SF ('3'): finishes on or after pStart - 1 + lag workdays (so successor ends as predecessor starts)
  const minFin = shiftWorkdays(pStart, -1 + lg, wpw, holidays);
  return startFromFinish(minFin, sDur, wpw, holidays);
}

/** Latest finish date allowed on predecessor `[pDur]` so successor `[sStart, sFinish]` isn't pushed past its late window. */
function linkMaxPredFinish(
  sLateStart: string,
  sLateFinish: string,
  pDur: number,
  type: GanttLink['type'],
  lag: number,
  wpw: number,
  holidays: Set<string>,
): string {
  const lg = Math.round(Number(lag) || 0);
  if (type === '0') {
    // FS: pred must finish at least 1 + lag workdays before succ lateStart
    return shiftWorkdays(sLateStart, -(1 + lg), wpw, holidays);
  }
  if (type === '1') {
    // SS: pred must start by sLateStart - lag → finish is start + pDur
    const maxPredStart = shiftWorkdays(sLateStart, -lg, wpw, holidays);
    return finishFromStart(maxPredStart, pDur, wpw, holidays);
  }
  if (type === '2') {
    // FF: pred must finish by sLateFinish - lag
    return shiftWorkdays(sLateFinish, -lg, wpw, holidays);
  }
  // SF: pred start <= sLateFinish + 1 - lag
  const maxPredStart = shiftWorkdays(sLateFinish, 1 - lg, wpw, holidays);
  return finishFromStart(maxPredStart, pDur, wpw, holidays);
}

const isSchedulable = (r: GanttRow) =>
  r.type === 'task' &&
  !r.unscheduled &&
  r.source === 'plan' &&
  !!r.task_id &&
  r.kind !== 'done' &&
  (Number(r.progress) || 0) < 0.9995 &&
  !!isoDay(r.start_date) &&
  !!lastDay(r.end_date);

function topoOrder(ids: string[], links: GanttLink[]): { order: string[]; cycles: string[] } {
  const idSet = new Set(ids);
  const indeg = new Map(ids.map(id => [id, 0]));
  const succ = new Map(ids.map(id => [id, [] as string[]]));
  for (const l of links) {
    const s = String(l.source), t = String(l.target);
    if (!idSet.has(s) || !idSet.has(t) || s === t) continue;
    succ.get(s)!.push(t);
    indeg.set(t, (indeg.get(t) ?? 0) + 1);
  }
  const q = ids.filter(id => indeg.get(id) === 0);
  const order: string[] = [];
  while (q.length) {
    const u = q.shift()!;
    order.push(u);
    for (const v of succ.get(u)!) {
      indeg.set(v, indeg.get(v)! - 1);
      if (indeg.get(v) === 0) q.push(v);
    }
  }
  const cycles = ids.filter(id => !order.includes(id));
  return { order, cycles };
}

function applyDates(row: GanttRow, newStart: string, newFinish: string, wpw: number, holidays: Set<string>): GanttRow {
  const oldS = isoDay(row.start_date), oldF = lastDay(row.end_date);
  if (oldS === newStart && oldF === newFinish) return row;
  if ((row.segments?.length ?? 0) >= 2 && oldS && oldF) {
    const moved = moveTo(oldS, oldF, row.segments!, newStart, wpw, holidays);
    return {
      ...row,
      start_date: toLocalDate(moved.start),
      end_date: exclusiveDate(moved.finish),
      finish: moved.finish,
      segments: moved.segs.length >= 2 ? moved.segs : undefined,
    };
  }
  return {
    ...row,
    start_date: toLocalDate(newStart),
    end_date: exclusiveDate(newFinish),
    finish: newFinish,
  };
}

function applyConstraintBounds(
  candidateStart: string,
  dur: number,
  ct: ConstraintType,
  cDate: string | null,
  wpw: number,
  holidays: Set<string>,
): { start: string; conflict: string | null } {
  if (!cDate || ct === 'asap' || ct === 'alap') return { start: candidateStart, conflict: null };
  if (ct === 'snet') {
    return { start: candidateStart < cDate ? cDate : candidateStart, conflict: null };
  }
  if (ct === 'fnet') {
    const minS = startFromFinish(cDate, dur, wpw, holidays);
    return { start: candidateStart < minS ? minS : candidateStart, conflict: null };
  }
  if (ct === 'mso') {
    return { start: cDate, conflict: candidateStart > cDate ? `MSO ${cDate} bertabrakan dengan link` : null };
  }
  if (ct === 'mfo') {
    const pinS = startFromFinish(cDate, dur, wpw, holidays);
    return { start: pinS, conflict: candidateStart > pinS ? `MFO ${cDate} bertabrakan dengan link` : null };
  }
  if (ct === 'snlt') {
    if (candidateStart > cDate) return { start: cDate, conflict: `SNLT ${cDate} bertabrakan dengan link` };
    return { start: candidateStart, conflict: null };
  }
  if (ct === 'fnlt') {
    const maxS = startFromFinish(cDate, dur, wpw, holidays);
    if (candidateStart > maxS) return { start: maxS, conflict: `FNLT ${cDate} bertabrakan dengan link` };
    return { start: candidateStart, conflict: null };
  }
  return { start: candidateStart, conflict: null };
}

/**
 * Propagate changes from one or more edited tasks downstream through their successors.
 * Preserves intentional gaps (`gap_behavior: 'preserve'`): a successor only moves if its incoming link is violated.
 */
export function propagateFromTasks(
  rows: GanttRow[],
  links: GanttLink[],
  changedIds: string[],
  opts: ScheduleOpts,
): ScheduleResult {
  const { wpw, holidays } = opts;
  const byId = new Map(rows.map(r => [String(r.id), r]));
  const ids = rows.filter(r => r.type === 'task').map(r => String(r.id));
  const { order, cycles } = topoOrder(ids, links);
  if (cycles.length) return { rows, movedIds: [], conflicts: [], cycles };

  const incoming = new Map<string, GanttLink[]>();
  const outgoing = new Map<string, string[]>();
  for (const l of links) {
    const s = String(l.source), t = String(l.target);
    incoming.set(t, [...(incoming.get(t) ?? []), l]);
    outgoing.set(s, [...(outgoing.get(s) ?? []), t]);
  }

  // BFS reachable downstream nodes from changedIds
  const reachable = new Set<string>();
  const q = [...changedIds];
  while (q.length) {
    const u = q.shift()!;
    for (const v of outgoing.get(u) ?? []) {
      if (!reachable.has(v)) { reachable.add(v); q.push(v); }
    }
  }

  const movedIds: string[] = [];
  const conflicts: { id: string; reason: string }[] = [];

  for (const id of order) {
    if (!reachable.has(id)) continue;
    const row = byId.get(id);
    if (!row || !isSchedulable(row)) continue;
    const curStart = isoDay(row.start_date)!, curFinish = lastDay(row.end_date)!;
    const dur = taskWorkdays(row, wpw, holidays);

    let minStart = curStart;
    for (const l of incoming.get(id) ?? []) {
      const pred = byId.get(String(l.source));
      if (!pred || pred.unscheduled) continue;
      const pS = isoDay(pred.start_date), pF = lastDay(pred.end_date);
      if (!pS || !pF) continue;
      const req = linkMinStart(pS, pF, dur, l.type, l.lag, wpw, holidays);
      if (req > minStart) minStart = req;
    }

    if (minStart === curStart) continue;   // gap preserved: no link violated
    const ct = (row.constraint_type ?? 'asap') as ConstraintType;
    const cDate = isoDay(row.constraint_date);
    const bounded = applyConstraintBounds(minStart, dur, ct, cDate, wpw, holidays);
    if (bounded.conflict) conflicts.push({ id, reason: bounded.conflict });
    const nextStart = bounded.start;
    if (nextStart === curStart) continue;
    const nextFinish = finishFromStart(nextStart, dur, wpw, holidays);
    if (nextFinish !== curFinish || nextStart !== curStart) {
      byId.set(id, applyDates(row, nextStart, nextFinish, wpw, holidays));
      movedIds.push(id);
    }
  }

  const nextRows = rows.map(r => byId.get(String(r.id)) ?? r);
  return { rows: nextRows, movedIds, conflicts, cycles };
}

/**
 * Full schedule solve ("Jadwalkan otomatis"): schedules all editable planned tasks from links, constraints & calendar.
 * Preserves finished tasks, read-only tasks, and gaps unless a link/constraint demands movement, and honours ALAP.
 */
export function solveSchedule(rows: GanttRow[], links: GanttLink[], opts: ScheduleOpts): ScheduleResult {
  const { wpw, holidays } = opts;
  const byId = new Map(rows.map(r => [String(r.id), r]));
  const ids = rows.filter(r => r.type === 'task').map(r => String(r.id));
  const { order, cycles } = topoOrder(ids, links);
  if (cycles.length) return { rows, movedIds: [], conflicts: [], cycles };

  const incoming = new Map<string, GanttLink[]>();
  const outgoing = new Map<string, GanttLink[]>();
  for (const l of links) {
    const s = String(l.source), t = String(l.target);
    incoming.set(t, [...(incoming.get(t) ?? []), l]);
    outgoing.set(s, [...(outgoing.get(s) ?? []), l]);
  }

  const movedSet = new Set<string>();
  const conflicts: { id: string; reason: string }[] = [];

  // Forward pass: satisfy every incoming link + constraint
  for (const id of order) {
    const row = byId.get(id);
    if (!row || !isSchedulable(row)) continue;
    const curStart = isoDay(row.start_date)!, curFinish = lastDay(row.end_date)!;
    const dur = taskWorkdays(row, wpw, holidays);

    let minFromLinks: string | null = null;
    for (const l of incoming.get(id) ?? []) {
      const pred = byId.get(String(l.source));
      if (!pred || pred.unscheduled) continue;
      const pS = isoDay(pred.start_date), pF = lastDay(pred.end_date);
      if (!pS || !pF) continue;
      const req = linkMinStart(pS, pF, dur, l.type, l.lag, wpw, holidays);
      if (!minFromLinks || req > minFromLinks) minFromLinks = req;
    }

    // Keep planner's existing start if no link pushes it later (preserves gaps), unless an explicit constraint moves it
    const ct = (row.constraint_type ?? 'asap') as ConstraintType;
    const cDate = isoDay(row.constraint_date);
    const baseStart = minFromLinks && minFromLinks > curStart ? minFromLinks : curStart;
    const bounded = applyConstraintBounds(baseStart, dur, ct, cDate, wpw, holidays);
    if (bounded.conflict) conflicts.push({ id, reason: bounded.conflict });
    const nextStart = bounded.start;
    const nextFinish = finishFromStart(nextStart, dur, wpw, holidays);
    if (nextStart !== curStart || nextFinish !== curFinish) {
      byId.set(id, applyDates(row, nextStart, nextFinish, wpw, holidays));
      movedSet.add(id);
    }
  }

  // Backward pass for ALAP tasks (per project)
  const projFinish = new Map<string, string>();
  for (const r of byId.values()) {
    if (r.type !== 'task' || r.unscheduled) continue;
    const f = lastDay(r.end_date);
    const pk = r.project_id ?? r.project;
    if (f && (!projFinish.has(pk) || f > projFinish.get(pk)!)) projFinish.set(pk, f);
  }
  for (const id of [...order].reverse()) {
    const row = byId.get(id);
    if (!row || !isSchedulable(row) || row.constraint_type !== 'alap') continue;
    const curStart = isoDay(row.start_date)!, curFinish = lastDay(row.end_date)!;
    const dur = taskWorkdays(row, wpw, holidays);
    let maxFin = projFinish.get(row.project_id ?? row.project) ?? curFinish;
    for (const l of outgoing.get(id) ?? []) {
      const succ = byId.get(String(l.target));
      if (!succ || succ.unscheduled) continue;
      const sS = isoDay(succ.start_date), sF = lastDay(succ.end_date);
      if (!sS || !sF) continue;
      const lim = linkMaxPredFinish(sS, sF, dur, l.type, l.lag, wpw, holidays);
      if (lim < maxFin) maxFin = lim;
    }
    const latestStart = startFromFinish(maxFin, dur, wpw, holidays);
    if (latestStart > curStart) {
      byId.set(id, applyDates(row, latestStart, maxFin, wpw, holidays));
      movedSet.add(id);
    }
  }

  return {
    rows: rows.map(r => byId.get(String(r.id)) ?? r),
    movedIds: [...movedSet],
    conflicts,
    cycles,
  };
}

/**
 * Analyze total slack (working days) and critical path for a set of tasks & links (one project).
 * Reports negative slack when saved dates violate an incoming link or a hard finish/start-no-later-than constraint.
 */
export function analyzeSchedule(rows: GanttRow[], links: GanttLink[], opts: ScheduleOpts): AnalysisResult {
  const { wpw, holidays } = opts;
  const tasks = rows.filter(r => r.type === 'task' && !r.unscheduled && isoDay(r.start_date) && lastDay(r.end_date));
  const ids = tasks.map(r => String(r.id));
  const byId = new Map(tasks.map(r => [String(r.id), r]));
  const { order, cycles } = topoOrder(ids, links);
  const cycle = cycles.length > 0;
  const fullOrder = cycle ? [...order, ...cycles] : order;

  const incoming = new Map<string, GanttLink[]>();
  const outgoing = new Map<string, GanttLink[]>();
  const validLinks = links.filter(l => byId.has(String(l.source)) && byId.has(String(l.target)) && String(l.source) !== String(l.target));
  for (const l of validLinks) {
    const s = String(l.source), t = String(l.target);
    incoming.set(t, [...(incoming.get(t) ?? []), l]);
    outgoing.set(s, [...(outgoing.get(s) ?? []), l]);
  }

  const durOf = new Map(tasks.map(t => [String(t.id), taskWorkdays(t, wpw, holidays)]));
  const actStart = new Map(tasks.map(t => [String(t.id), isoDay(t.start_date)!]));
  const actFinish = new Map(tasks.map(t => [String(t.id), lastDay(t.end_date)!]));

  // Early dates (forward pass from saved starts + incoming links)
  const earlyStart = new Map<string, string>();
  const earlyFinish = new Map<string, string>();
  const linkViolation = new Map<string, number>();

  for (const id of fullOrder) {
    const r = byId.get(id)!;
    const dur = durOf.get(id)!;
    const s0 = actStart.get(id)!;
    let reqStart: string | null = null;
    for (const l of incoming.get(id) ?? []) {
      const pS = earlyStart.get(String(l.source)) ?? actStart.get(String(l.source))!;
      const pF = earlyFinish.get(String(l.source)) ?? actFinish.get(String(l.source))!;
      const req = linkMinStart(pS, pF, dur, l.type, l.lag, wpw, holidays);
      if (!reqStart || req > reqStart) reqStart = req;
    }
    if (reqStart && s0 < reqStart) {
      // Saved date violates predecessor link by N working days → negative slack
      linkViolation.set(id, -Math.max(1, Math.abs(workdaysBetween(s0, reqStart, wpw, holidays))));
    }
    const es = reqStart && reqStart > s0 ? reqStart : s0;
    const ef = es === s0 ? actFinish.get(id)! : finishFromStart(es, dur, wpw, holidays);
    earlyStart.set(id, es);
    earlyFinish.set(id, ef);
  }

  // Project end = latest finish across all tasks
  const projectEnd = [...actFinish.values(), ...earlyFinish.values()].sort().pop();
  if (!projectEnd) return { slack: new Map(), criticalTasks: new Set(), criticalLinks: new Set(), cycle };

  // Late dates (backward pass from projectEnd)
  const lateFinish = new Map<string, string>();
  const lateStart = new Map<string, string>();
  for (const id of [...fullOrder].reverse()) {
    const r = byId.get(id)!;
    const dur = durOf.get(id)!;
    let lf = projectEnd;

    // Hard finish/start-no-later-than constraints tighten late finish
    const ct = r.constraint_type;
    const cDate = isoDay(r.constraint_date);
    if (cDate && (ct === 'fnlt' || ct === 'mfo') && cDate < lf) lf = cDate;
    if (cDate && (ct === 'snlt' || ct === 'mso')) {
      const cf = finishFromStart(cDate, dur, wpw, holidays);
      if (cf < lf) lf = cf;
    }

    for (const l of outgoing.get(id) ?? []) {
      const succId = String(l.target);
      const sLS = lateStart.get(succId) ?? actStart.get(succId)!;
      const sLF = lateFinish.get(succId) ?? actFinish.get(succId)!;
      const lim = linkMaxPredFinish(sLS, sLF, dur, l.type, l.lag, wpw, holidays);
      if (lim < lf) lf = lim;
    }
    lateFinish.set(id, lf);
    lateStart.set(id, startFromFinish(lf, dur, wpw, holidays));
  }

  const slack = new Map<string, number>();
  const criticalTasks = new Set<string>();
  for (const id of fullOrder) {
    const af = actFinish.get(id)!;
    const lf = lateFinish.get(id)!;
    const fbSlack = workdaysBetween(af, lf, wpw, holidays);
    const viol = linkViolation.get(id);
    const total = viol != null ? Math.min(viol, fbSlack) : fbSlack;
    slack.set(id, total);
    if (total <= 0) criticalTasks.add(id);
  }

  const criticalLinks = new Set<string>();
  for (const l of validLinks) {
    const s = String(l.source), t = String(l.target);
    if (!criticalTasks.has(s) || !criticalTasks.has(t)) continue;
    const req = linkMinStart(actStart.get(s)!, actFinish.get(s)!, durOf.get(t)!, l.type, l.lag, wpw, holidays);
    const gap = workdaysBetween(req, actStart.get(t)!, wpw, holidays);
    if (gap <= 0) criticalLinks.add(String(l.id));
  }

  return { slack, criticalTasks, criticalLinks, cycle };
}

/** Format working days between inclusive start and exclusive end (for grid Durasi & TaskEditor). */
export function durationWorkdays(startDate: Date | string | undefined, endDate: Date | string | undefined, wpw: number, holidays: Set<string>): number {
  const s = isoDay(startDate), f = lastDay(endDate);
  if (!s || !f || f < s) return 0;
  return Math.max(1, workdayList(s, f, wpw, holidays).length);
}
