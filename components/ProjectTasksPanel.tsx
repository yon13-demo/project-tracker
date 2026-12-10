'use client';

import { useMemo, useState } from 'react';
import { Archive, ArchiveRestore, ArrowDown, ArrowUp, Clock, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { Project } from '@/lib/worklog';
import {
  DISCIPLINE_LABEL, ENGINEERING_DISCIPLINES, PROGRESS_STEPS, flattenTree, projectProgress, rollupProgress, sortTasks,
  type Discipline, type ProjectTask,
} from '@/lib/tasks';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v * 100)}%`);
const fmtH = (v: number) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100));
const MAX_DEPTH = 3; // deliverable (0) → task → sub-task → sub-sub-task (3), like "7.5.1"

export type TaskDraft = Partial<ProjectTask> & { project_id: string; discipline: Discipline; name: string };

type Editing = {
  id: string | null; parent: ProjectTask | null; discipline: Discipline;
  wbs: string; name: string; doc_type: string; weight: string; opening_hours: string;
};

// Admin: one project's task list — add, edit, reorder, archive, set approved progress directly,
// and optionally fill historical opening_hours to match allocated × progress.
export function ProjectTasksPanel({
  t, project, tasks, pendingByTask, loggedTaskIds, adminOverrideByTask, openingHoursEnabled = false,
  onSave, onReorder, onDelete, onSetProgress, onSetOpeningHours, onFillOpeningHours,
  onResetTaskOverrides, onResetProjectOpeningHours, onResetProjectOverrides, onClose,
}: {
  t: any; project: Project; tasks: ProjectTask[]; pendingByTask: Map<string, number>; loggedTaskIds: Set<string>;
  adminOverrideByTask?: Map<string, number>;
  openingHoursEnabled?: boolean;
  onSave: (task: TaskDraft) => Promise<boolean>;
  onReorder: (rows: { id: string; sort_order: number }[]) => Promise<void>;
  onDelete: (task: ProjectTask) => Promise<void>;
  onSetProgress: (task: ProjectTask, progress: number, fillHours?: boolean) => Promise<void>;
  onSetOpeningHours?: (task: ProjectTask, hours: number) => Promise<boolean>;
  onFillOpeningHours?: (projectId: string) => Promise<void>;
  onResetTaskOverrides?: (task: ProjectTask, opts?: { progress?: boolean; hours?: boolean }) => Promise<void>;
  onResetProjectOpeningHours?: (projectId: string, discipline?: Discipline) => Promise<void>;
  onResetProjectOverrides?: (projectId: string, discipline?: Discipline) => Promise<void>;
  onClose: () => void;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const [fillHours, setFillHours] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
  const own = useMemo(() => tasks.filter(x => x.project_id === project.id), [tasks, project.id]);
  const rolled = useMemo(() => rollupProgress(own), [own]);
  const summary = useMemo(() => projectProgress(own), [own]);
  const disciplines = [...ENGINEERING_DISCIPLINES, ...summary.disciplines.map(d => d.discipline).filter(d => !ENGINEERING_DISCIPLINES.includes(d))];
  const rows = flattenTree(own, { includeArchived: showArchived });
  const hasChildren = (id: string) => own.some(x => x.parent_id === id && !x.archived_at);
  const archivedCount = own.filter(x => x.archived_at).length;
  const progressedLeafCount = useMemo(
    () => own.filter(x => !x.archived_at && x.progress > 0 && !own.some(c => c.parent_id === x.id && !c.archived_at)).length,
    [own],
  );
  const totalOpening = useMemo(
    () => own.filter(x => !x.archived_at).reduce((s, x) => s + (x.opening_hours ?? 0), 0),
    [own],
  );
  const adminOverrideCount = useMemo(
    () => own.filter(x => !x.archived_at && ((adminOverrideByTask?.get(x.id) ?? 0) > 0 || (x.opening_hours ?? 0) > 0)).length,
    [own, adminOverrideByTask],
  );

  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };

  function startAdd(discipline: Discipline, parent: ProjectTask | null) {
    const siblings = own.filter(x => x.parent_id === (parent?.id ?? null) && x.discipline === discipline && !x.archived_at);
    const wbs = parent ? `${parent.wbs}.${siblings.length + 1}` : String(own.filter(x => !x.parent_id && x.discipline === discipline).length + 1);
    setEditing({ id: null, parent, discipline, wbs, name: '', doc_type: '', weight: '', opening_hours: '' });
  }
  function startEdit(task: ProjectTask) {
    setEditing({
      id: task.id,
      parent: own.find(x => x.id === task.parent_id) ?? null,
      discipline: task.discipline,
      wbs: task.wbs,
      name: task.name,
      doc_type: task.doc_type ?? '',
      weight: task.weight == null ? '' : String(task.weight),
      opening_hours: task.opening_hours ? String(task.opening_hours) : '',
    });
  }
  async function save() {
    if (!editing || !editing.name.trim()) return;
    const weight = editing.weight.trim() ? Number(editing.weight) : null;
    if (weight !== null && !(weight > 0)) return;
    const opening = editing.opening_hours.trim() ? Number(editing.opening_hours) : 0;
    if (openingHoursEnabled && editing.id && !(opening >= 0 && opening <= 100000)) return;
    const siblings = own.filter(x => x.parent_id === (editing.parent?.id ?? null) && x.discipline === editing.discipline);
    const draft: TaskDraft = {
      ...(editing.id ? { id: editing.id } : { parent_id: editing.parent?.id ?? null, sort_order: siblings.length ? Math.max(...siblings.map(s => s.sort_order)) + 1 : 0 }),
      project_id: project.id, discipline: editing.discipline, wbs: editing.wbs.trim(), name: editing.name.trim(),
      doc_type: editing.doc_type.trim() || null, weight,
    };
    const existingTask = editing.id ? own.find(x => x.id === editing.id) : null;
    const openingEditable = Boolean(existingTask && (!hasChildren(existingTask.id) || (existingTask.opening_hours ?? 0) > 0));
    const openingChanged = Boolean(
      openingHoursEnabled && existingTask && onSetOpeningHours && openingEditable
      && Math.abs(opening - (existingTask.opening_hours ?? 0)) > 1e-6,
    );
    await run(async () => {
      const ok = await onSave(draft);
      if (!ok) return;
      if (openingChanged && existingTask && onSetOpeningHours) {
        const okOh = await onSetOpeningHours(existingTask, opening);
        if (!okOh) return;
      }
      setEditing(null);
    });
  }
  function move(task: ProjectTask, dir: -1 | 1) {
    const siblings = sortTasks(own.filter(x => x.parent_id === task.parent_id && x.discipline === task.discipline));
    const i = siblings.findIndex(s => s.id === task.id);
    const j = i + dir;
    if (j < 0 || j >= siblings.length) return;
    [siblings[i], siblings[j]] = [siblings[j], siblings[i]];
    void run(() => onReorder(siblings.map((s, n) => ({ id: s.id, sort_order: n }))));
  }

  const editingTask = editing?.id ? own.find(x => x.id === editing.id) ?? null : null;
  const editingLeaf = Boolean(editing?.id && !hasChildren(editing.id));
  const showOpeningField = Boolean(openingHoursEnabled && editingTask && onSetOpeningHours && (editingLeaf || (editingTask.opening_hours ?? 0) > 0));
  const editingHasAdminOverride = Boolean(editingTask && ((adminOverrideByTask?.get(editingTask.id) ?? 0) > 0 || (editingTask.opening_hours ?? 0) > 0));

  const form = editing && (
    <div className="task-form" role="group" aria-label={editing.id ? t.editTask : t.addTask}>
      <div className="task-form-head">{editing.id ? t.editTask : editing.parent ? `${t.addTask} · ${editing.parent.wbs} ${editing.parent.name}` : `${t.addDeliverable} · ${DISCIPLINE_LABEL[editing.discipline]}`}</div>
      <div className={`task-form-fields${showOpeningField ? ' has-opening' : ''}`}>
        <label className="task-form-wbs">{t.wbs}<input className="field-input" value={editing.wbs} onChange={e => setEditing({ ...editing, wbs: e.target.value })} /></label>
        <label className="task-form-name">{t.taskName}<input className="field-input" autoFocus value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })}
          onKeyDown={e => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setEditing(null); }} /></label>
        <label className="task-form-doc">{t.docType}<input className="field-input" list="task-doc-types" value={editing.doc_type} placeholder="DWG, PDF, Excel…" onChange={e => setEditing({ ...editing, doc_type: e.target.value })} /></label>
        <label className="task-form-weight">{t.weight}<input className="field-input" type="number" min="0.01" step="0.5" value={editing.weight} placeholder={t.weightEqual} onChange={e => setEditing({ ...editing, weight: e.target.value })} /></label>
        {showOpeningField && (
          <label className="task-form-opening" title={t.openingHoursHint}>{t.openingHours}
            <input className="field-input" type="number" min="0" max="100000" step="0.5" value={editing.opening_hours} placeholder="0"
              onChange={e => setEditing({ ...editing, opening_hours: e.target.value })} />
          </label>
        )}
      </div>
      <datalist id="task-doc-types">{['DWG', 'PDF', 'Excel', 'Word', 'PPT'].map(d => <option key={d} value={d} />)}</datalist>
      <div className="task-form-actions">
        {editingTask && editingHasAdminOverride && onResetTaskOverrides && (
          <button type="button" className="btn-action danger" style={{ marginRight: 'auto' }} disabled={busy}
            title={t.resetTaskHint}
            onClick={() => {
              if (confirm(t.resetTaskConfirm.replace('{name}', `${editingTask.wbs} ${editingTask.name}`))) {
                void run(async () => { await onResetTaskOverrides(editingTask, { progress: true, hours: true }); setEditing(null); });
              }
            }}>
            <RotateCcw size={13} /> {t.resetTaskBtn}
          </button>
        )}
        <button className="btn-secondary" onClick={() => setEditing(null)} disabled={busy}>{t.cancel}</button>
        <button className="btn-primary" onClick={() => void save()} disabled={busy || !editing.name.trim()}>{t.save}</button>
      </div>
    </div>
  );

  return (
    <div className="admin-section tasks-panel">
      <div className="section-header">
        <h2>
          <span className="code-badge">{project.project_code}</span> {project.name}
          <span className="records-count">{t.tasksTitle} · {pct(summary.overall)}{totalOpening > 0 ? ` · +${fmtH(totalOpening)} j ${t.openingHoursShort}` : ''}</span>
        </h2>
        <div className="section-actions">
          {archivedCount > 0 && (
            <label className="toggle-inline"><input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} /> {t.showArchived} ({archivedCount})</label>
          )}
          <button className="btn-action icon" onClick={onClose} title={t.close} aria-label={t.close}><X size={16} /></button>
        </div>
      </div>
      <p className="section-note">{t.tasksNote}</p>

      {openingHoursEnabled && (
        <div className={`tasks-hours-bar${fillHours ? ' is-active' : ''}`}>
          <label className="tasks-hours-check" title={t.fillHoursHint}>
            <input type="checkbox" checked={fillHours} onChange={e => setFillHours(e.target.checked)} disabled={busy} />
            <span>
              <strong>{t.fillHoursLabel}</strong>
              <small>{t.fillHoursHint}</small>
            </span>
          </label>
          <div className="tasks-hours-actions">
            {onFillOpeningHours && progressedLeafCount > 0 && (
              <button
                type="button"
                className="btn-secondary tasks-hours-backfill"
                disabled={busy}
                title={t.fillProjectHint}
                onClick={() => {
                  if (confirm(t.fillProjectConfirm.replace('{project}', `${project.project_code} ${project.name}`).replace('{n}', String(progressedLeafCount)))) {
                    void run(() => onFillOpeningHours(project.id));
                  }
                }}
              >
                <Clock size={14} /> {t.fillProjectBtn} ({progressedLeafCount})
              </button>
            )}
            {onResetProjectOpeningHours && totalOpening > 0 && (
              <button
                type="button"
                className="btn-action danger tasks-hours-backfill"
                disabled={busy}
                title={t.clearOpeningHint}
                onClick={() => {
                  if (confirm(t.clearOpeningConfirm.replace('{project}', `${project.project_code} ${project.name}`).replace('{h}', fmtH(totalOpening)))) {
                    void run(() => onResetProjectOpeningHours(project.id));
                  }
                }}
              >
                <Trash2 size={13} /> {t.clearOpeningBtn} ({fmtH(totalOpening)} j)
              </button>
            )}
            {onResetProjectOverrides && adminOverrideCount > 0 && (
              <button
                type="button"
                className="btn-action danger tasks-hours-backfill"
                disabled={busy}
                title={t.resetProjectHint}
                onClick={() => {
                  if (confirm(t.resetProjectConfirm.replace('{project}', `${project.project_code} ${project.name}`).replace('{n}', String(adminOverrideCount)))) {
                    void run(() => onResetProjectOverrides(project.id));
                  }
                }}
              >
                <RotateCcw size={13} /> {t.resetProjectBtn} ({adminOverrideCount})
              </button>
            )}
          </div>
        </div>
      )}

      {disciplines.map(d => {
        const dRows = rows.filter(r => r.task.discipline === d);
        const dProgress = summary.disciplines.find(x => x.discipline === d)?.progress;
        const dOverrideCount = own.filter(x => x.discipline === d && !x.archived_at && ((adminOverrideByTask?.get(x.id) ?? 0) > 0 || (x.opening_hours ?? 0) > 0)).length;
        return (
          <div key={d} className="task-discipline">
            <div className="task-discipline-head">
              <h3>{DISCIPLINE_LABEL[d]} <span className="records-count">{dRows.length ? pct(dProgress) : t.noTasksYet}</span></h3>
              <div className="task-discipline-actions">
                {onResetProjectOverrides && dOverrideCount > 0 && (
                  <button type="button" className="btn-action danger" disabled={busy} title={t.resetDiscHint}
                    onClick={() => {
                      if (confirm(t.resetDiscConfirm.replace('{disc}', DISCIPLINE_LABEL[d]).replace('{n}', String(dOverrideCount)))) {
                        void run(() => onResetProjectOverrides(project.id, d));
                      }
                    }}>
                    <RotateCcw size={13} /> {t.resetDiscBtn} ({dOverrideCount})
                  </button>
                )}
                <button className="btn-secondary" disabled={busy} onClick={() => startAdd(d, null)}><Plus size={14} /> {t.addDeliverable}</button>
              </div>
            </div>
            {editing && !editing.id && !editing.parent && editing.discipline === d && form}
            {dRows.length > 0 && (
              <ul className="task-tree">
                {dRows.map(({ task, depth }) => {
                  const leaf = !hasChildren(task.id);
                  const pending = pendingByTask.get(task.id) ?? 0;
                  const opening = task.opening_hours ?? 0;
                  const hasAdminProg = (adminOverrideByTask?.get(task.id) ?? 0) > 0;
                  return (
                    <li key={task.id} className={`task-row depth-${depth}${task.archived_at ? ' is-archived' : ''}`} style={{ '--depth': depth } as React.CSSProperties}>
                      {editing?.id === task.id ? form : (
                        <div className="task-row-line">
                          <span className="task-wbs">{task.wbs}</span>
                          <span className="task-name">{task.name}
                            {task.doc_type && <span className="task-doc">{task.doc_type}</span>}
                            {task.weight != null && <span className="task-weight" title={t.weight}>×{task.weight}</span>}
                            {opening > 0 && (
                              <span className="task-opening-wrap">
                                <button type="button" className="task-opening" disabled={busy} title={t.openingHoursHint} onClick={() => startEdit(task)}>
                                  +{fmtH(opening)} j {t.openingHoursShort}
                                </button>
                                {onSetOpeningHours && (
                                  <button type="button" className="task-opening-clear" disabled={busy} title={t.clearOneOpeningTitle} aria-label={t.clearOneOpeningTitle}
                                    onClick={() => void run(() => onSetOpeningHours(task, 0))}>
                                    <X size={11} />
                                  </button>
                                )}
                              </span>
                            )}
                            {hasAdminProg && (
                              <span className="task-admin-wrap">
                                <span className="task-admin-tag" title={t.adminProgHint}>{t.adminProgTag}</span>
                                {onResetTaskOverrides && (
                                  <button type="button" className="task-admin-reset" disabled={busy} title={t.resetTaskHint} aria-label={t.resetTaskHint}
                                    onClick={() => {
                                      if (confirm(t.resetTaskConfirm.replace('{name}', `${task.wbs} ${task.name}`))) {
                                        void run(() => onResetTaskOverrides(task, { progress: true, hours: opening > 0 }));
                                      }
                                    }}>
                                    <RotateCcw size={11} />
                                  </button>
                                )}
                              </span>
                            )}
                            {pending > 0 && <span className="pending-tag">{pending} {t.pendingCount}</span>}
                          </span>
                          <span className="task-progress">
                            {leaf && !task.archived_at ? (
                              <select className="task-progress-select" value={task.progress} disabled={busy} aria-label={`${t.progress} ${task.wbs}`}
                                onChange={e => void run(() => onSetProgress(task, Number(e.target.value), fillHours))}>
                                {PROGRESS_STEPS.map((s, i) => <option key={s} value={s}>{pct(s)} {t[`step${i}`]}</option>)}
                              </select>
                            ) : (
                              <span className="task-bar" aria-label={pct(rolled.get(task.id))}><span style={{ width: pct(rolled.get(task.id)) }} /><em>{pct(rolled.get(task.id))}</em></span>
                            )}
                          </span>
                          <span className="task-actions">
                            <button className="btn-action icon" disabled={busy} onClick={() => startEdit(task)} title={t.edit} aria-label={t.edit}><Pencil size={13} /></button>
                            {depth < MAX_DEPTH && !task.archived_at && (
                              <button className="btn-action icon" disabled={busy} onClick={() => startAdd(task.discipline, task)} title={t.addTask} aria-label={t.addTask}><Plus size={13} /></button>
                            )}
                            <button className="btn-action icon" disabled={busy} onClick={() => move(task, -1)} title={t.moveUp} aria-label={t.moveUp}><ArrowUp size={13} /></button>
                            <button className="btn-action icon" disabled={busy} onClick={() => move(task, 1)} title={t.moveDown} aria-label={t.moveDown}><ArrowDown size={13} /></button>
                            <button className="btn-action icon" disabled={busy} title={task.archived_at ? t.restore : t.archive} aria-label={task.archived_at ? t.restore : t.archive}
                              onClick={() => void run(() => onSave({ id: task.id, project_id: task.project_id, discipline: task.discipline, name: task.name, archived_at: task.archived_at ? null : new Date().toISOString() }))}>
                              {task.archived_at ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                            </button>
                            {!loggedTaskIds.has(task.id) && !hasChildren(task.id) && (
                              <button className="btn-action icon danger" disabled={busy} title={t.delete} aria-label={t.delete}
                                onClick={() => { if (confirm(t.deleteTaskConfirm.replace('{name}', `${task.wbs} ${task.name}`))) void run(() => onDelete(task)); }}>
                                <Trash2 size={13} />
                              </button>
                            )}
                          </span>
                        </div>
                      )}
                      {editing && !editing.id && editing.parent?.id === task.id && form}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  );
}
