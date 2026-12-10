'use client';

import { useState } from 'react';
import { GitMerge, Pencil, Plus, ToggleLeft, ToggleRight, Trash2, UserPlus, ListTree } from 'lucide-react';
import { filterPeople, filterProjects, isAdminLike, orderProjectsTree, projectRow, type ProjectRowStatus, type ProjectStatusFilter, type RoleFilter } from '@/lib/adminLists';
import { jakartaToday } from '@/lib/attendanceSync';
import type { ManualGroup } from '@/lib/manualMerge';
import type { Project } from '@/lib/worklog';

type Person = { id: string; full_name: string; role: 'admin' | 'user'; email?: string; dev_access?: boolean };

function Segmented<V extends string>({ value, options, onChange }: { value: V; options: { value: V; label: string }[]; onChange: (v: V) => void }) {
  return (
    <div className="segmented" role="tablist">
      {options.map(o => (
        <button key={o.value} type="button" role="tab" aria-selected={value === o.value} className={value === o.value ? 'active' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const SHORT_DATE = new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' });
const shortDate = (iso: string) => SHORT_DATE.format(new Date(iso + 'T00:00:00Z')).replace('.', '');
const STATUS_CLASS: Record<ProjectRowStatus, string> = { active: 'active', done: 'done', late: 'late', inactive: 'inactive' };

export function ProjectList({ t, projects, onCreate, onEdit, onToggleActive, onDelete, onTasks, progressOf, tasksOf }: {
  t: any; projects: Project[];
  onCreate: () => void; onEdit: (p: Project) => void; onToggleActive: (p: Project) => void; onDelete: (p: Project) => void;
  onTasks?: (p: Project) => void; // open the project's task list (schema v7)
  progressOf?: (p: Project) => number | null;
  tasksOf?: (p: Project) => { planned_end?: string | null; archived_at?: string | null }[];   // for the plan finish
}) {
  const today = jakartaToday();
  const statusLabel: Record<ProjectRowStatus, string> = { active: t.active, done: t.statusDone, late: t.statusLate, inactive: t.inactive };
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<ProjectStatusFilter>('active');
  const activeCount = projects.filter(p => p.is_active).length;
  const shown = orderProjectsTree(filterProjects(projects, query, status));

  return (
    <div className="admin-section">
      <div className="section-header">
        <h2>{t.projectList} <span className="records-count">{projects.length} {t.projectsCount} · {activeCount} {t.active.toLowerCase()}</span></h2>
        <button className="btn-primary" onClick={onCreate}><Plus size={15} />{t.createProject}</button>
      </div>
      <div className="list-filters">
        <input className="search-input" value={query} onChange={e => setQuery(e.target.value)} placeholder={t.searchProject} />
        <Segmented value={status} onChange={setStatus} options={[
          { value: 'active', label: `${t.active} ${activeCount}` },
          { value: 'inactive', label: `${t.inactive} ${projects.length - activeCount}` },
          { value: 'all', label: `${t.all} ${projects.length}` },
        ]} />
      </div>
      <div className="table-wrap">
        <table className="list-table projects-table">
          <thead><tr><th className="col-code">{t.colNumber}</th><th className="col-client">{t.colClient}</th><th>{t.colWork}</th>
            <th className="col-prog">{t.progress}</th><th className="col-finish">{t.colPlanFinish}</th><th className="col-status">{t.colStatus}</th>
            <th className="col-actions" aria-label={t.actions} /></tr></thead>
          <tbody>
            {shown.map(({ project: p, isChild, parent }) => { const r = projectRow(p, tasksOf ? tasksOf(p) : [], progressOf ? progressOf(p) : null, today); return (
              <tr key={p.id} className={`${p.is_active ? '' : 'is-inactive'}${isChild ? ' is-sub' : ''}`}>
                <td className="col-code"><span className="code-badge">{isChild ? `↳ ${p.project_code}` : p.project_code}</span></td>
                <td className="col-client"><span className="list-client" title={r.client}>{r.client || '–'}</span></td>
                <td className="col-work">
                  <a className="list-main list-link" href={`/proyek/${encodeURIComponent(p.project_code)}`} title={`${p.name}: buka halaman proyek`}>
                    {isChild && <span className="sub-branch" aria-hidden="true">↳</span>}{r.work}
                  </a>
                  {isChild && parent && <div className="list-sub">Sub-proyek dari {parent.project_code} · {parent.name}</div>}
                  {p.description && <div className="list-sub">{p.description}</div>}
                </td>
                <td className="col-prog">{r.progress != null
                  ? <span className="list-prog"><b>{Math.round(r.progress * 100)}%</b><i><s style={{ width: `${Math.round(r.progress * 100)}%` }} /></i></span>
                  : <span className="list-none" title={t.noProgressYet}>–</span>}</td>
                <td className="col-finish">{r.planFinish ? <span className={r.status === 'late' ? 'list-late' : ''}>{shortDate(r.planFinish)}</span> : <span className="list-none">–</span>}</td>
                <td className="col-status"><span className={`status-badge ${STATUS_CLASS[r.status]}`}>{statusLabel[r.status]}</span></td>
                <td className="col-actions">
                  <div className="list-actions">
                    {onTasks && <button className="btn-action icon" onClick={() => onTasks(p)} title={t.tasksTitle} aria-label={t.tasksTitle}><ListTree size={14} /></button>}
                    <button className="btn-action icon" onClick={() => onEdit(p)} title={t.edit} aria-label={t.edit}><Pencil size={14} /></button>
                    <button className={`btn-action icon ${p.is_active ? 'deactivate' : 'activate'}`} onClick={() => onToggleActive(p)}
                      title={p.is_active ? t.deactivate : t.activate} aria-label={p.is_active ? t.deactivate : t.activate}>
                      {p.is_active ? <ToggleRight size={16} /> : <ToggleLeft size={16} />}
                    </button>
                    <button className="btn-action icon danger" onClick={() => onDelete(p)} title={t.delete} aria-label={t.delete}><Trash2 size={14} /></button>
                  </div>
                </td>
              </tr>
            ); })}
            {!shown.length && <tr><td colSpan={7} className="td-empty">{t.noData}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function EmployeeList({ t, users, currentId, isLocked, onAddUser, onEditUser, onDeleteUser, onUpdateRole }: {
  t: any; users: Person[]; currentId?: string; isLocked: (u: Person) => boolean;
  onAddUser: () => void; onEditUser: (u: Person) => void; onDeleteUser: (u: Person) => void; onUpdateRole: (u: Person, role: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [role, setRole] = useState<RoleFilter>('all');
  const adminCount = users.filter(isAdminLike).length;
  const shown = filterPeople(users, query, role)
    .sort((a, b) => Number(isAdminLike(b)) - Number(isAdminLike(a)) || (a.full_name || '').localeCompare(b.full_name || ''));

  return (
    <div className="admin-section">
      <div className="section-header">
        <h2>{t.userList} <span className="records-count">{users.length} {t.peopleCount}</span></h2>
        <button className="btn-primary" onClick={onAddUser}><UserPlus size={15} />{t.addUser}</button>
      </div>
      <div className="list-filters">
        <input className="search-input" value={query} onChange={e => setQuery(e.target.value)} placeholder={t.searchPerson} />
        <Segmented value={role} onChange={setRole} options={[
          { value: 'all', label: `${t.all} ${users.length}` },
          { value: 'admin', label: `Admin ${adminCount}` },
          { value: 'user', label: `User ${users.length - adminCount}` },
        ]} />
      </div>
      <div className="table-wrap">
        <table className="list-table">
          <thead><tr><th>{t.name}</th><th className="col-role">{t.role}</th><th className="col-actions" aria-label={t.actions} /></tr></thead>
          <tbody>
            {shown.map(user => {
              const isSelf = user.id === currentId;
              const locked = isLocked(user);
              return (
                <tr key={user.id}>
                  <td>
                    <div className="list-main">{user.full_name}{isSelf && <span className="list-you">({t.you})</span>}</div>
                    <div className="list-sub">{user.email || '—'}</div>
                  </td>
                  <td className="col-role">
                    {locked ? <span className="role-badge admin">Admin (IT-Ops)</span>
                      : isSelf ? <span className={`role-badge ${user.role}`}>{user.role}</span>
                      : (
                        <select className="role-select" value={user.role} onChange={e => onUpdateRole(user, e.target.value)} aria-label={t.role}>
                          <option value="user">user</option><option value="admin">admin</option>
                        </select>
                      )}
                  </td>
                  <td className="col-actions">
                    <div className="list-actions">
                      <button className="btn-action icon" onClick={() => onEditUser(user)} title={t.edit} aria-label={t.edit}><Pencil size={14} /></button>
                      {!isSelf && <button className="btn-action icon danger" onClick={() => onDeleteUser(user)} title={t.delete} aria-label={t.delete}><Trash2 size={14} /></button>}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!shown.length && <tr><td colSpan={3} className="td-empty">{t.noData}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// Manual projects (typed names, not on the project list) and a way to fold each into a registered project.
export function ManualProjectList({ t, groups, projects, onMerge }: {
  t: any; groups: ManualGroup[]; projects: Project[]; onMerge: (name: string, projectId: string) => Promise<void>;
}) {
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  if (!groups.length) return null;
  const options = [...projects].sort((a, b) => a.project_code.localeCompare(b.project_code));

  async function merge(g: ManualGroup) {
    const target = projects.find(p => p.id === (pick[g.name] ?? g.suggestedId));
    if (!target) return;
    if (!confirm(t.mergeConfirm.replace('{name}', g.name).replace('{n}', String(g.rows)).replace('{project}', `${target.project_code} ${target.name}`))) return;
    setBusy(g.name);
    try { await onMerge(g.name, target.id); } finally { setBusy(''); }
  }

  return (
    <div className="admin-section">
      <div className="section-header">
        <h2>{t.manualProjects} <span className="records-count">{groups.length}</span></h2>
      </div>
      <p className="section-note">{t.manualProjectsNote}</p>
      <div className="table-wrap">
        <table className="list-table">
          <thead><tr><th>{t.manualName}</th><th>{t.mergeInto}</th><th className="col-actions" aria-label={t.actions} /></tr></thead>
          <tbody>
            {groups.map(g => {
              const chosen = pick[g.name] ?? g.suggestedId;
              return (
                <tr key={g.name}>
                  <td>
                    <div className="list-main">{g.name}</div>
                    <div className="list-sub">{g.rows} {t.entriesUnit} · {g.hours} {t.hoursUnit} · {g.people} {t.peopleUnit} · {t.lastUsed} {g.last}</div>
                  </td>
                  <td>
                    <select className="field-input merge-select" value={chosen} onChange={e => setPick(p => ({ ...p, [g.name]: e.target.value }))}>
                      <option value="">{t.pickProjectToMerge}</option>
                      {options.map(p => <option key={p.id} value={p.id}>{p.project_code} — {p.name}{p.is_active ? '' : ` (${t.inactive})`}</option>)}
                    </select>
                    {g.suggestedId && chosen === g.suggestedId && <div className="list-sub merge-hint">{t.mergeSuggested}</div>}
                  </td>
                  <td className="col-actions">
                    <button className="btn-primary merge-btn" disabled={!chosen || busy === g.name} onClick={() => merge(g)}>
                      <GitMerge size={14} />{busy === g.name ? t.merging : t.merge}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
