// Row grouping, tree collapse, and summary-bar rollup for the custom open-source Rencana Gantt.
// Pure helpers — zero external Gantt dependencies.
import { isoDay, laneOf, lastDay, type GanttRow, type TeamMember } from '@/lib/projectHours/rencana';
import { addDays } from '@/lib/projectHours/explorer';

export type GroupMode = 'proyek' | 'tim' | 'tipe' | 'status';

export type DisplayRow =
  | {
      kind: 'group';
      id: string;
      groupKey: string;
      title: string;
      meta: string;
      avatar?: { text: string; color: string };
      collapsed: boolean;
      childCount: number;
      start: string | null;
      finish: string | null;
      progress: number;
      alloc: number;
      actual: number;
      isDemo?: boolean;
      projectId?: string;
      sourceRow?: GanttRow;
    }
  | {
      kind: 'task';
      id: string;
      groupId: string;
      depth: number;
      row: GanttRow;
    };

export const NO_LANE = '_none';

/** Return the DisplayRow group id containing `task` for any grouping mode (used to expand before scrolling). */
export function groupIdOfTask(task: GanttRow, group: GroupMode, members: TeamMember[]): string | null {
  if (group === 'proyek') return task.parent && String(task.parent) !== '0' ? String(task.parent) : null;
  if (group === 'tim') return `grp:tim:${laneOf(task, members) || NO_LANE}`;
  if (group === 'tipe') return task.slot != null ? `grp:tipe:${task.slot}` : null;
  return `grp:health:${task.health}`;
}

export const initials = (s: string) =>
  s
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0]!.toUpperCase())
    .join('');

const laneName = (k: string, nameOf: Map<string, string>) =>
  k === NO_LANE ? 'Belum ditugaskan' : k.startsWith('log:') ? k.slice(4) : nameOf.get(k) ?? k;

function rollupTasks(items: GanttRow[]) {
  let start: string | null = null;
  let finish: string | null = null;
  let alloc = 0;
  let actual = 0;
  let earned = 0;
  for (const r of items) {
    const a = Number(r.alloc) || 0;
    const h = Number(r.actual) || 0;
    alloc += a;
    actual += h;
    earned += a * Math.max(0, Math.min(1, Number(r.progress) || 0));
    if (!r.unscheduled) {
      const s = isoDay(r.start_date), f = lastDay(r.end_date);
      if (s && (!start || s < start)) start = s;
      if (f && (!finish || f > finish)) finish = f;
    }
  }
  const progress = alloc > 0 ? earned / alloc : items.length ? items.reduce((s, r) => s + (Number(r.progress) || 0), 0) / items.length : 0;
  return { start, finish, alloc, actual, progress };
}

function statText(items: GanttRow[], unit = 'tipe'): string {
  const left = items.filter(r => r.kind !== 'done').reduce((a, r) => a + Math.max(0, (Number(r.alloc) || 0) - (Number(r.actual) || 0)), 0);
  return `${items.length} ${unit}${left ? ` · ${Math.round(left)} h sisa` : ''}`;
}

export function buildDisplayRows(opts: {
  tasks: GanttRow[];
  group: GroupMode;
  members: TeamMember[];
  nameOf: Map<string, string>;
  colorOf: Map<string, string>;
  workTypes: { slot: number; name: string }[];
  demoIds: Set<string>;
  shownSet: Set<string> | null;
  actionSet: Set<string> | null;
  collapsed: Set<string>;
}): DisplayRow[] {
  const { tasks, group, members, nameOf, colorOf, workTypes, demoIds, shownSet, actionSet, collapsed } = opts;

  const visibleTask = (t: GanttRow) =>
    t.type === 'task' && (!shownSet || shownSet.has(String(t.id))) && (!actionSet || actionSet.has(String(t.id)));

  const out: DisplayRow[] = [];

  if (group === 'proyek') {
    const projects = tasks.filter(r => r.type === 'project');
    for (const p of projects) {
      const pid = String(p.id);
      const children = tasks.filter(t => String(t.parent) === pid && visibleTask(t));
      if ((shownSet || actionSet) && !children.length && (!shownSet || !shownSet.has(pid))) continue;
      const roll = rollupTasks(children.length ? children : tasks.filter(t => String(t.parent) === pid && t.type === 'task'));
      const isCol = collapsed.has(pid);
      out.push({
        kind: 'group',
        id: pid,
        groupKey: pid,
        title: p.text,
        meta: '',
        collapsed: isCol,
        childCount: children.length,
        start: roll.start,
        finish: roll.finish,
        progress: p.progress ?? roll.progress,
        alloc: Number(p.alloc ?? roll.alloc) || 0,
        actual: Number(p.actual ?? roll.actual) || 0,
        isDemo: demoIds.has(p.project_id ?? ''),
        projectId: p.project_id,
        sourceRow: p,
      });
      if (!isCol) {
        for (const t of children) out.push({ kind: 'task', id: String(t.id), groupId: pid, depth: 1, row: t });
      }
    }
    return out;
  }

  const visTasks = tasks.filter(visibleTask);

  if (group === 'tim') {
    const laneOfRow = (r: GanttRow) => laneOf(r, members) || NO_LANE;
    const logKeys = [...new Set(visTasks.map(laneOfRow))].filter(k => k.startsWith('log:')).sort();
    const keys = [...members.map(m => m.id), ...logKeys, NO_LANE];
    for (const k of keys) {
      const items = visTasks.filter(r => laneOfRow(r) === k);
      if ((shownSet || actionSet) && !items.length) continue;
      if (k === NO_LANE && !items.length) continue;
      const gid = `grp:tim:${k}`;
      const isCol = collapsed.has(gid);
      const name = laneName(k, nameOf);
      const roll = rollupTasks(items);
      out.push({
        kind: 'group',
        id: gid,
        groupKey: k,
        title: name,
        meta: statText(items),
        avatar: { text: k === NO_LANE ? '–' : initials(name), color: k === NO_LANE ? '#94a3b8' : colorOf.get(k) ?? '#64748b' },
        collapsed: isCol,
        childCount: items.length,
        ...roll,
      });
      if (!isCol) for (const t of items) out.push({ kind: 'task', id: String(t.id), groupId: gid, depth: 1, row: t });
    }
    return out;
  }

  if (group === 'tipe') {
    const slots = [...new Set(visTasks.map(r => r.slot).filter((x): x is number => !!x))].sort((a, b) => a - b);
    for (const slot of slots) {
      const items = visTasks.filter(r => r.slot === slot);
      const gid = `grp:tipe:${slot}`;
      const isCol = collapsed.has(gid);
      const nm = workTypes.find(w => w.slot === slot)?.name ?? items[0]?.text.split(' · ').pop() ?? `Tipe ${slot}`;
      const roll = rollupTasks(items);
      out.push({
        kind: 'group',
        id: gid,
        groupKey: `tipe${slot}`,
        title: `${slot}. ${nm}`,
        meta: statText(items, 'proyek'),
        collapsed: isCol,
        childCount: items.length,
        ...roll,
      });
      if (!isCol) for (const t of items) out.push({ kind: 'task', id: String(t.id), groupId: gid, depth: 1, row: t });
    }
    return out;
  }

  // group === 'status' (Health)
  const keys = [...new Set(visTasks.map(r => r.health))].sort();
  for (const k of keys) {
    const items = visTasks.filter(r => r.health === k);
    const gid = `grp:health:${k}`;
    const isCol = collapsed.has(gid);
    const roll = rollupTasks(items);
    out.push({
      kind: 'group',
      id: gid,
      groupKey: k,
      title: k,
      meta: statText(items),
      collapsed: isCol,
      childCount: items.length,
      ...roll,
    });
    if (!isCol) for (const t of items) out.push({ kind: 'task', id: String(t.id), groupId: gid, depth: 1, row: t });
  }
  return out;
}

/** Compute inclusive day range with generous padding for the timeline axis. */
export function timelineBounds(rows: GanttRow[], baselines: { start_date: string; end_date: string }[], today: string) {
  const ds = [
    ...rows.flatMap(r => [isoDay(r.start_date), lastDay(r.end_date)]),
    ...baselines.flatMap(b => [isoDay(b.start_date), lastDay(b.end_date)]),
    today,
  ]
    .filter((x): x is string => typeof x === 'string')
    .sort();
  const minIso = ds[0] ?? today;
  const maxIso = ds[ds.length - 1] ?? today;
  return { start: addDays(minIso, -14), end: addDays(maxIso, 90) };
}
