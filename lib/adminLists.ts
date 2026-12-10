import type { Project } from './worklog';

export type ProjectStatusFilter = 'active' | 'inactive' | 'all';
export type RoleFilter = 'all' | 'admin' | 'user';
type Person = { full_name: string; email?: string; role: 'admin' | 'user'; dev_access?: boolean };

export function matchesQuery(fields: (string | null | undefined)[], query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return fields.some(f => (f || '').toLowerCase().includes(q));
}

export function filterProjects<P extends Project>(projects: P[], query: string, status: ProjectStatusFilter): P[] {
  const byId = new Map(projects.map(p => [p.id, p]));
  const hasMatchingChild = new Set<string>();
  const q = query.trim();
  if (q) {
    for (const p of projects) {
      if (p.parent_project_id && matchesQuery([p.project_code, p.name, p.company], q)) {
        hasMatchingChild.add(p.parent_project_id);
      }
    }
  }
  return projects.filter(p => {
    if (status !== 'all' && p.is_active !== (status === 'active')) return false;
    if (!q) return true;
    const par = p.parent_project_id ? byId.get(p.parent_project_id) : undefined;
    return matchesQuery([p.project_code, p.name, p.company, par?.project_code, par?.name], q) || hasMatchingChild.has(p.id);
  });
}

// Group sub-projects / skids immediately below their parent project (sorted by project_code) for tree display.
export function orderProjectsTree<P extends Project>(projects: P[]): { project: P; isChild: boolean; parent?: P }[] {
  const byId = new Map(projects.map(p => [p.id, p]));
  const kidsOf = new Map<string, P[]>();
  const roots: P[] = [];
  for (const p of projects) {
    if (p.parent_project_id && byId.has(p.parent_project_id)) {
      kidsOf.set(p.parent_project_id, [...(kidsOf.get(p.parent_project_id) ?? []), p]);
    } else {
      roots.push(p);
    }
  }
  const out: { project: P; isChild: boolean; parent?: P }[] = [];
  for (const r of roots) {
    out.push({ project: r, isChild: false });
    const kids = (kidsOf.get(r.id) ?? []).sort((a, b) => a.project_code.localeCompare(b.project_code, undefined, { numeric: true }));
    for (const k of kids) out.push({ project: k, isChild: true, parent: r });
  }
  return out;
}

// IT-Ops accounts (dev access) count as admins, as everywhere else in Weave.
export const isAdminLike = (u: Person) => u.role === 'admin' || Boolean(u.dev_access);

export function filterPeople<U extends Person>(users: U[], query: string, role: RoleFilter): U[] {
  return users.filter(u =>
    (role === 'all' || isAdminLike(u) === (role === 'admin')) &&
    matchesQuery([u.full_name, u.email], query));
}

// ─── Daftar Proyek rows (REWORK-PLAN step H1) ───────────────────────────────────
export type ProjectRowStatus = 'inactive' | 'done' | 'late' | 'active';
export type ProjectRow = { work: string; client: string; progress: number | null; planFinish: string | null; status: ProjectRowStatus };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The name without the project number it repeats ("2261001_TNS_Takasago_…" → "TNS_Takasago_…"); the number has its own column.
export function projectWork(p: Pick<Project, 'project_code' | 'name'>): string {
  const code = (p.project_code || '').trim();
  if (!code) return p.name;
  const rest = p.name.replace(new RegExp(`^\\s*${escapeRe(code)}\\s*[-_–:]?\\s*`), '');
  return rest || p.name;
}

// One row of the list. progress: the project's progress, or null while nothing was reported (every project carries the
// 8 Automation tasks from v10, so "has tasks" says nothing; 0 % on every row did not either). planFinish: the latest
// planned end of its live tasks. Late = that day has passed (today itself is not late) and the work is not done.
export function projectRow(p: Project, tasks: { planned_end?: string | null; archived_at?: string | null }[], progress: number | null, today: string): ProjectRow {
  const ends = tasks.filter(t => !t.archived_at && t.planned_end).map(t => t.planned_end as string).sort();
  const planFinish = ends.length ? ends[ends.length - 1] : null;
  const shown = progress != null && progress > 0 ? progress : null;
  const status: ProjectRowStatus = !p.is_active ? 'inactive' : shown === 1 ? 'done'
    : planFinish && planFinish < today ? 'late' : 'active';
  return { work: projectWork(p), client: p.company || '', progress: shown, planFinish, status };
}
