// Upload page helpers: which workbook projects are active, and which Weave project each belongs to.
import type { PhIssue, PhPayload } from './types';

export type WeaveProject = { id: string; project_code: string; name: string; company: string | null };
export type SheetLink = { sheet_name: string; project_id: string };
export type LinkResult = { kind: 'linked' | 'auto' | 'none'; project: WeaveProject | null };

const key = (s: string) => s.trim().toLowerCase();

// The link chosen before (by name), else "<code> - <name>" by its code, else none.
export function linkFor(sheetName: string, links: SheetLink[], weave: WeaveProject[]): LinkResult {
  const chosen = links.find(l => key(l.sheet_name) === key(sheetName));
  if (chosen) {
    const p = weave.find(w => w.id === chosen.project_id);
    return p ? { kind: 'linked', project: p } : { kind: 'none', project: null };
  }
  const code = sheetName.includes(' - ') ? key(sheetName.split(' - ')[0]) : '';
  const auto = code ? weave.find(w => key(w.project_code) === code) : undefined;
  return auto ? { kind: 'auto', project: auto } : { kind: 'none', project: null };
}

// Projects with allocated hours or log rows (the others are empty slots).
export function activeSheetProjects(p: Pick<PhPayload, 'projects' | 'allocations' | 'log'>): PhPayload['projects'] {
  const logged = new Set(p.log.map(l => key(l.project ?? '')).filter(Boolean));
  return p.projects.filter(x => x.name && (p.allocations.some(a => a.project_slot === x.slot && a.hours > 0) || logged.has(key(x.name))));
}

export function notLinkedWarning(active: PhPayload['projects'], links: SheetLink[], weave: WeaveProject[]): PhIssue | null {
  const missing = active.filter(p => linkFor(p.name, links, weave).kind === 'none').map(p => p.name);
  return missing.length
    ? { code: 'not_linked', message: `Belum disambungkan ke project Weave (kode & klien tidak tampil): ${missing.join(', ')}. Pilih di tabel "Project Weave".` }
    : null;
}
