// /proyek/mpp: one MS Project XML, both ways (owner 8 Dec 2026). Pure helpers, tested without the page:
//   which part of the file is which Weave project (by number, by the name Weave remembered, by words in the name),
//   Weave's plan of a project as the 8 rows the writer and the comparison need.
import { findRoots, type MsFile, type MsTypeRow } from './msproject';
import type { WeaveType } from './msprojectWrite';

export type WeaveProject = { id: string; code: string; name: string; company?: string | null; parent_project_id?: string | null };
export type MppMap = { project_id: string; code: string; root_name: string; picks: Record<string, number[]> };
export type Match = { root: number; rootName: string; project: WeaveProject | null; how: 'kode' | 'diingat' | 'nama' | null };
export type SkidSplitSuggestion = {
  parent: WeaveProject;
  xmlParentUid: number;
  xmlParentName: string;
  skids: { num: string; rootUid: number; rootName: string; code: string; name: string; exists: boolean }[];
};

const words = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9#]+/g, ' ').split(' ').filter(w => w.length >= 3 && !/^\d+$/.test(w)));
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const codeOf = (name: string) => /^\W*(\d{6,8})(?!\d)/.exec(name)?.[1] ?? null;
// "250908" and "2250908": the same project when one number ends with the other (the year digit is sometimes left out)
const codeHit = (a: string, b: string) => a === b || (a.length >= 6 && b.length >= 6 && (a.endsWith(b) || b.endsWith(a)));

// The parts of a file a planner can choose as a project: level-1 summaries, and level-2/3 summaries that look like a
// project of their own ("#1 Skid", "#2 Skid" — L'Oréal Montreal is one file for two Weave projects).
export function fileParts(f: MsFile) {
  return findRoots(f, '').filter(r => r.outline === 1 || /#\s*\d|skid|unit|line\s*\d/i.test(r.name));
}

// One row per part of the file that matches a Weave project: by its number, by the name remembered for a project
// (v23), else by shared words in the name. A Weave project is used once; a part without a match is left out (the
// planner adds it by hand).
export function matchProjects(f: MsFile, projects: WeaveProject[], maps: MppMap[]): Match[] {
  const parts = fileParts(f);
  const used = new Set<string>();
  const out: Match[] = [];
  const take = (root: number, rootName: string, project: WeaveProject, how: Match['how']) => {
    used.add(project.id); out.push({ root, rootName, project, how });
  };
  // a part's name with the names above it ("#1 Skid" is read as "Loreal CAN Montreal … #1 Skid")
  const byUid = new Map(f.tasks.map(t => [t.uid, t]));
  const fullName = (uid: number) => { const ns: string[] = []; for (let t = byUid.get(uid); t && t.outline >= 1; t = t.parent != null ? byUid.get(t.parent) : undefined) ns.unshift(t.name); return ns.join(' '); };
  const shared = (a: string, x: WeaveProject) => { const w = words(a); return [...words(`${x.name} ${x.company ?? ''}`)].filter(k => w.has(k)).length; };
  // a number counts only when the names agree too: the PM's numbers and Weave's are not always the same project
  // (9 Dec: "260101_Paragon" in the master schedule, while 2260101 is IFF in Weave)
  for (const p of parts) {
    const c = codeOf(p.name);
    const hit = c ? projects.find(x => !used.has(x.id) && codeHit(x.code, c) && shared(p.name, x) > 0) : undefined;
    if (hit) take(p.uid, p.name, hit, 'kode');
  }
  const parentHasChildren = (id: string) => projects.some(c => c.parent_project_id === id);
  const partHasNumberedSubs = (uid: number) => parts.some(q => q.outline > 1 && /#\s*\d+/.test(q.name) && fullName(q.uid).startsWith(`${fullName(uid)} `));
  for (const p of parts) {
    if (out.some(m => m.root === p.uid)) continue;
    const m = maps.find(x => sameName(x.root_name, p.name));
    const hit = m ? projects.find(x => x.id === m.project_id && !used.has(x.id)) : undefined;
    // If a combined L1 parent was split into skid sub-projects in Weave, skip its stale remembered mapping so #1/#2 match instead
    if (hit && p.outline === 1 && parentHasChildren(hit.id) && partHasNumberedSubs(p.uid)) continue;
    if (hit) take(p.uid, p.name, hit, 'diingat');
  }
  // numbered parts ("#1 Skid") to the Weave project with the same number and a word of the name above them
  const numOf = (s: string) => /#\s*(\d+)/.exec(s)?.[1] ?? null;
  for (const p of parts.filter(x => x.outline > 1)) {
    const n = numOf(p.name);
    if (!n || out.some(m => m.root === p.uid)) continue;
    const hit = projects.find(x => !used.has(x.id) && numOf(x.name) === n && shared(fullName(p.uid), x) > 0);
    if (hit) take(p.uid, p.name, hit, 'nama');
  }
  for (const p of parts.filter(x => x.outline === 1)) {
    if (out.some(m => m.root === p.uid)) continue;
    // a project file split into numbered parts that are already matched: the parts are the projects, not the whole
    if (parts.some(q => q.outline > 1 && out.some(m => m.root === q.uid) && fullName(q.uid).startsWith(fullName(p.uid)))) continue;
    const w = words(p.name);
    let best: WeaveProject | undefined, score = 0;
    for (const x of projects) {
      if (used.has(x.id) || parentHasChildren(x.id)) continue;
      const s = [...words(`${x.name} ${x.company ?? ''}`)].filter(k => w.has(k)).length;
      if (s > score) { best = x; score = s; }
    }
    if (best && score >= 1) take(p.uid, p.name, best, 'nama');
  }
  return out.sort((a, b) => parts.findIndex(x => x.uid === a.root) - parts.findIndex(x => x.uid === b.root));
}

// Weave's plan of one project (ph_plan_get) as the 8 rows: dates, hours, PICs (named as the team names them),
// deadline = the current baseline's finish, progress.
export type PlanGetLite = {
  plan: { version: number } | null;
  tasks: { task_id: string; type_slot: number; start: string | null; finish: string | null; allocated_hours: number; progress?: number }[];
  people?: { task_id: string; profile_id: string; name: string }[];
  baseline?: { tasks?: { task_id?: string; type_slot?: number; finish?: string | null }[] } | null;
};
export function weaveTypes(pg: PlanGetLite, team: { id: string; name: string; full_name: string }[]): WeaveType[] {
  const byId = new Map(team.map(t => [t.id, t]));
  return pg.tasks.map(t => {
    const b = (pg.baseline?.tasks ?? []).find(x => x.task_id === t.task_id || x.type_slot === t.type_slot);
    return {
      slot: t.type_slot, start: t.start ? String(t.start).slice(0, 10) : null, finish: t.finish ? String(t.finish).slice(0, 10) : null,
      hours: Number(t.allocated_hours) || 0,
      people: (pg.people ?? []).filter(p => p.task_id === t.task_id).map(p => ({ name: byId.get(p.profile_id)?.name ?? p.name.split(/\s+/)[0], full_name: byId.get(p.profile_id)?.full_name ?? p.name })),
      deadline: b?.finish ? String(b.finish).slice(0, 10) : null,
      progress: Math.max(0, Math.min(1, Number(t.progress) || 0)),
    };
  });
}

// Per type, what differs between the file and Weave (for the table and the counts).
export type Side = { start: string | null; finish: string | null; hours: number; pics: string[] };
export function differs(ms: MsTypeRow | undefined, w: WeaveType | undefined, picName: (id: string) => string): ('tanggal' | 'jam' | 'PIC')[] {
  if (!ms?.tasks.length || !w) return [];
  const out: ('tanggal' | 'jam' | 'PIC')[] = [];
  if (ms.start !== w.start || ms.finish !== w.finish) out.push('tanggal');
  if (Math.abs(ms.hours - w.hours) > 0.5) out.push('jam');
  const a = ms.people.map(picName).sort().join(','), b = w.people.map(p => p.name).sort().join(',');
  if (a !== b && w.people.length) out.push('PIC');
  return out;
}

// The downloaded file's name: the PM's name with "_Weave" and the day, so it never overwrites his own.
export function outName(fileName: string, today: string) {
  return `${fileName.replace(/\.xml$/i, '')}_Weave_${today.replace(/-/g, '')}.xml`;
}

// Detect level-1 projects in an MS Project XML that contain multiple numbered sub-units ("#1 Skid", "#2 Skid")
// where Weave currently only has the parent project (e.g. Montreal 2260301) and is missing one or more skid sub-projects.
export function detectSkidSplits(f: MsFile, projects: WeaveProject[]): SkidSplitSuggestion[] {
  const parts = fileParts(f);
  const byUid = new Map(f.tasks.map(t => [t.uid, t]));
  const numOf = (s: string) => /#\s*(\d+)/.exec(s)?.[1] ?? null;
  const topAncestor = (uid: number) => {
    let cur = byUid.get(uid);
    while (cur && cur.outline > 1 && cur.parent != null) cur = byUid.get(cur.parent);
    return cur?.outline === 1 ? cur : null;
  };
  const shared = (a: string, x: WeaveProject) => {
    const w = words(a);
    return [...words(`${x.name} ${x.company ?? ''}`)].filter(k => w.has(k)).length;
  };

  // Group numbered sub-parts under their level-1 parent task
  const byParent = new Map<number, { parentName: string; subs: { uid: number; name: string; num: string }[] }>();
  for (const p of parts.filter(x => x.outline > 1)) {
    const num = numOf(p.name);
    const top = topAncestor(p.uid);
    if (!num || !top) continue;
    const entry = byParent.get(top.uid) ?? { parentName: top.name, subs: [] };
    entry.subs.push({ uid: p.uid, name: p.name, num });
    byParent.set(top.uid, entry);
  }

  const out: SkidSplitSuggestion[] = [];
  const rootProjects = projects.filter(p => !p.parent_project_id);

  for (const [xmlParentUid, grp] of byParent) {
    if (grp.subs.length < 2) continue;
    // Find the matching parent Weave project (by code + word, else best shared words without #N suffix)
    const c = codeOf(grp.parentName);
    let parent = c ? rootProjects.find(x => codeHit(x.code, c) && shared(grp.parentName, x) > 0) : undefined;
    if (!parent) {
      let bestScore = 0;
      for (const x of rootProjects) {
        if (numOf(x.name)) continue;
        const sc = shared(grp.parentName, x);
        if (sc > bestScore) { bestScore = sc; parent = x; }
      }
    }
    if (!parent) continue;

    const baseName = parent.name.replace(/\s*#\s*\d+.*$/i, '').trim() || parent.name;
    const skids = grp.subs.map(s => {
      const code = `${parent!.code}-${s.num}`;
      const exists = projects.some(
        x =>
          x.code.toLowerCase() === code.toLowerCase() ||
          ((x.parent_project_id === parent!.id || shared(grp.parentName, x) > 0) && numOf(x.name) === s.num),
      );
      return { num: s.num, rootUid: s.uid, rootName: s.name, code, name: `${baseName} #${s.num}`, exists };
    });

    if (skids.some(s => !s.exists)) {
      out.push({ parent, xmlParentUid, xmlParentName: grp.parentName, skids });
    }
  }
  return out;
}
