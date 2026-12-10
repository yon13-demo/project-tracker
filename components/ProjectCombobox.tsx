'use client';

import { useState } from 'react';
import { Plus } from 'lucide-react';
import { orderProjectsTree } from '@/lib/adminLists';
import { codeMatches } from '@/lib/manualMerge';
import type { EntryDraft, Project, RecentProject } from '@/lib/worklog';

const CHIPS = 4;

type Option = { key: string; name: string; code: string; recent: boolean; byCode?: boolean; isChild?: boolean; parentLabel?: string; selected: boolean; pick: () => void };

// Searchable project picker; when nothing matches, the typed text can be used as a manual project.
// Sub-projects / skids (parent_project_id) stay neatly indented beneath their parent and also match parent queries.
export function ProjectCombobox({ t, entry, projects, recent = [], allowManual, onChange }: {
  t: any; entry: EntryDraft; projects: Project[]; recent?: RecentProject[]; allowManual: boolean;
  onChange: (patch: Partial<EntryDraft>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const q = entry.query.trim().toLowerCase();
  const isSelectedLabel = Boolean(entry.project_id || entry.custom_name);
  const searching = Boolean(q) && !isSelectedLabel;
  const byId = new Map(projects.map(p => [p.id, p]));

  function pickProject(p: Project) {
    onChange({ project_id: p.id, custom_name: '', custom_code: '', query: `${p.name} — ${p.project_code}` });
    setOpen(false);
  }
  function pickRecent(r: RecentProject) {
    const p = r.project_id && projects.find(x => x.id === r.project_id);
    if (p) return pickProject(p);
    onChange({ project_id: '', custom_name: r.name, custom_code: r.code, query: r.name });
    setOpen(false);
  }
  function pickManual() {
    onChange({ project_id: '', custom_name: entry.query.trim(), query: entry.query.trim() });
    setOpen(false);
  }

  const recentIds = new Set(recent.map(r => r.project_id).filter(Boolean));
  const hit = (name: string, code: string, par?: Project) =>
    `${name} ${code} ${par?.name ?? ''} ${par?.project_code ?? ''}`.toLowerCase().includes(q);

  const fromRecent = (r: RecentProject): Option => {
    const p = r.project_id ? byId.get(r.project_id) : undefined;
    const par = p?.parent_project_id ? byId.get(p.parent_project_id) : undefined;
    return {
      key: r.project_id ? `p:${r.project_id}` : `m:${r.name.toLowerCase()}`, name: r.name, code: r.code, recent: true,
      parentLabel: par ? par.name : undefined,
      selected: r.project_id ? r.project_id === entry.project_id : !entry.project_id && r.name === entry.custom_name,
      pick: () => pickRecent(r),
    };
  };
  const fromProject = (p: Project, isChild = false): Option => ({
    key: `p:${p.id}`, name: p.name, code: p.project_code, recent: false, isChild,
    selected: p.id === entry.project_id, pick: () => pickProject(p),
  });

  // "2260301_LOreal Canada…" matches both the registered parent project AND its child skids seamlessly.
  const byCodeRaw = searching ? codeMatches(entry.query, projects) : [];
  const byCodeExpanded: { p: Project; isChild: boolean }[] = [];
  const byCodeIds = new Set<string>();
  for (const p of byCodeRaw) {
    if (!byCodeIds.has(p.id)) { byCodeIds.add(p.id); byCodeExpanded.push({ p, isChild: Boolean(p.parent_project_id && byCodeIds.has(p.parent_project_id)) }); }
    const kids = projects.filter(x => x.parent_project_id === p.id).sort((a, b) => a.project_code.localeCompare(b.project_code, undefined, { numeric: true }));
    for (const k of kids) {
      if (!byCodeIds.has(k.id)) { byCodeIds.add(k.id); byCodeExpanded.push({ p: k, isChild: true }); }
    }
  }

  const orderedAll = orderProjectsTree(projects).filter(({ project: p, parent }) =>
    !recentIds.has(p.id) && !byCodeIds.has(p.id) && (!searching || hit(p.name, p.project_code, parent)),
  );
  const visibleAllIds = new Set(orderedAll.map(x => x.project.id));

  const options: Option[] = [
    ...byCodeExpanded.map(({ p, isChild }) => ({ ...fromProject(p, isChild), byCode: true })),
    ...recent.filter(r => {
      if (byCodeIds.has(r.project_id)) return false;
      const p = r.project_id ? byId.get(r.project_id) : undefined;
      const par = p?.parent_project_id ? byId.get(p.parent_project_id) : undefined;
      return !searching || hit(r.name, r.code, par);
    }).map(fromRecent),
    ...orderedAll.map(({ project: p, isChild, parent }) => ({
      ...fromProject(p, isChild && Boolean(parent && visibleAllIds.has(parent.id))),
      parentLabel: isChild && parent && !visibleAllIds.has(parent.id) ? parent.name : undefined,
    })),
  ];

  const exact = projects.some(p => p.name.toLowerCase() === q || p.project_code.toLowerCase() === q)
    || recent.some(r => r.name.toLowerCase() === q);
  const showManual = allowManual && searching && !exact;
  const optionCount = options.length + (showManual ? 1 : 0);
  const codeCount = byCodeExpanded.length;
  const recentCount = options.filter(o => o.recent).length;
  const grouped = codeCount > 0 || (recentCount > 0 && recentCount < options.length);
  const groupAt: Record<number, { label: string; match?: boolean }> = {};
  if (grouped) {
    if (codeCount) groupAt[0] = { label: t.matchByCode, match: true };
    if (recentCount) groupAt[codeCount] = { label: t.recentProjects };
    if (options.length > codeCount + recentCount) groupAt[codeCount + recentCount] = { label: t.allProjects };
  }

  function choose(index: number) {
    if (index < options.length) options[index].pick();
    else if (showManual) pickManual();
  }

  const chips = isSelectedLabel || searching ? [] : recent.slice(0, CHIPS);

  return (
    <div className="combobox">
      <input
        className="field-input"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        value={entry.query}
        placeholder={t.pilihProyek}
        onFocus={() => { setActive(0); setOpen(true); }}
        onBlur={() => {
          setOpen(false);
          const match = searching && projects.find(p => p.name.toLowerCase() === q || p.project_code.toLowerCase() === q);
          if (match) pickProject(match);
        }}
        onChange={e => {
          onChange({ query: e.target.value, project_id: '', custom_name: '', custom_code: '' });
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(a => Math.min(a + 1, optionCount - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(a - 1, 0)); }
          else if (e.key === 'Enter' && open && optionCount) { e.preventDefault(); choose(active); }
          else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && (
        <ul className="combobox-list" role="listbox">
          {options.map((o, i) => (
            <li key={o.key} role="presentation" className="combobox-item">
              {groupAt[i] && <div className={`combobox-group${groupAt[i].match ? ' match' : ''}`}>{groupAt[i].label}</div>}
              <div role="option" aria-selected={o.selected}
                className={`combobox-option${o.isChild ? ' is-sub' : ''}${i === active ? ' active' : ''}`}
                onMouseDown={e => { e.preventDefault(); o.pick(); }}
                onMouseEnter={() => setActive(i)}>
                <span>
                  {o.isChild && <span className="sub-branch" aria-hidden="true">↳</span>}
                  {o.name}
                  {o.parentLabel && <span className="combobox-sub-parent"> · {o.parentLabel}</span>}
                </span>
                {o.code && <span className="code-badge">{o.code}</span>}
              </div>
            </li>
          ))}
          {showManual && (
            <li role="option" aria-selected={false}
              className={`combobox-option combobox-manual${active === options.length ? ' active' : ''}`}
              onMouseDown={e => { e.preventDefault(); pickManual(); }}
              onMouseEnter={() => setActive(options.length)}>
              <Plus size={13} /> {t.useManual} “{entry.query.trim()}” <span className="hours-badge warn">{t.manual}</span>
            </li>
          )}
          {!optionCount && <li className="combobox-empty">{t.noProjectMatch}</li>}
        </ul>
      )}
      {chips.length > 0 && (
        <div className="recent-chips" aria-label={t.recentProjects}>
          <span className="recent-chips-label">{t.recentShort}</span>
          {chips.map(r => (
            <button key={r.project_id || `m:${r.name}`} type="button" className="recent-chip" title={r.code ? `${r.name} — ${r.code}` : r.name}
              onClick={() => pickRecent(r)}>
              {r.code && <strong>{r.code}</strong>}<span>{r.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
