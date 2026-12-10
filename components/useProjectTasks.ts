'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { showAlert, showStatus } from '@/lib/notify';
import {
  PROPOSAL_COLUMNS, TASK_COLUMNS, TASK_COLUMNS_WITH_OPENING, divisionToDiscipline, normalizeProposals, normalizeTasks, proposalDiff,
  type Discipline, type ProgressProposal, type ProjectTask, type ProposalEntry,
} from '@/lib/tasks';
import type { TaskDraft } from './ProjectTasksPanel';

export type TasksApi = ReturnType<typeof useProjectTasks>;

const fmtH = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));

// Project tasks and progress proposals (schema v7 + v8; optional opening_hours from v31).
// `enabled` stays false until v7 + v8 are run, so the app keeps working without it.
export function useProjectTasks(userId: string | null, isAdmin: boolean, t: any) {
  const [enabled, setEnabled] = useState(false);
  const [openingHoursEnabled, setOpeningHoursEnabled] = useState(false);
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [proposals, setProposals] = useState<ProgressProposal[]>([]);
  const [adminOverrideByTask, setAdminOverrideByTask] = useState<Map<string, number>>(new Map());
  const [preferred, setPreferred] = useState<Discipline | null>(null);

  const loadProposals = useCallback(async () => {
    if (!userId) return;
    const since = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    const [mine, open, adminEdits] = await Promise.all([
      supabase.from('task_progress_updates').select(PROPOSAL_COLUMNS).eq('user_id', userId).gte('log_date', since),
      isAdmin ? supabase.from('task_progress_updates').select(PROPOSAL_COLUMNS).eq('status', 'pending') : Promise.resolve({ data: [], error: null }),
      isAdmin ? supabase.from('task_progress_updates').select('task_id').eq('note', 'Diatur admin') : Promise.resolve({ data: [], error: null }),
    ]);
    const byId = new Map<string, ProgressProposal>();
    for (const p of normalizeProposals([...(mine.data ?? []), ...(open.data ?? [])])) byId.set(p.id, p);
    setProposals([...byId.values()]);
    const counts = new Map<string, number>();
    for (const r of (adminEdits.data ?? []) as { task_id?: string }[]) {
      if (r.task_id) counts.set(r.task_id, (counts.get(r.task_id) ?? 0) + 1);
    }
    setAdminOverrideByTask(counts);
  }, [userId, isAdmin]);

  const reload = useCallback(async () => {
    if (!userId) return;
    // Needs both schema v7 (project_tasks) and v8 (work_logs.tasks); opening_hours (v31) falls back gracefully.
    const [resWithOpening, prof, cols] = await Promise.all([
      supabase.from('project_tasks').select(TASK_COLUMNS_WITH_OPENING),
      supabase.from('profiles').select('division').eq('id', userId).maybeSingle(),
      supabase.from('work_logs').select('tasks').limit(1),
    ]);
    let res: { data: unknown[] | null; error: { message?: string } | null } = resWithOpening;
    let hasOpening = !resWithOpening.error;
    if (resWithOpening.error && /opening_hours/i.test(resWithOpening.error.message ?? '')) {
      res = await supabase.from('project_tasks').select(TASK_COLUMNS);
      hasOpening = false;
    }
    setOpeningHoursEnabled(hasOpening);
    setEnabled(!res.error && !cols.error);
    if (res.error || cols.error) return;
    setTasks(normalizeTasks(res.data));
    setPreferred(divisionToDiscipline((prof.data as { division?: string } | null)?.division));
    await loadProposals();
  }, [userId, loadProposals]);

  useEffect(() => { void reload(); }, [reload]);

  // After a day is saved: write, update or withdraw my pending proposals for that day.
  async function saveDayProposals(date: string, entries: ProposalEntry[]): Promise<string | null> {
    if (!enabled || !userId) return null;
    const pending = proposals.filter(p => p.user_id === userId && p.log_date === date && p.status === 'pending');
    const approved = new Map(tasks.map(x => [x.id, x.progress]));
    const { upsert, remove } = proposalDiff(entries, pending, approved);
    if (!upsert.length && !remove.length) return null;
    if (remove.length) {
      const { error } = await supabase.from('task_progress_updates').delete().in('id', remove);
      if (error) return error.message;
    }
    for (const u of upsert) {
      const { error } = u.id
        ? await supabase.from('task_progress_updates').update({ to_progress: u.to_progress, note: u.note }).eq('id', u.id)
        : await supabase.from('task_progress_updates').insert({ task_id: u.task_id, user_id: userId, log_date: date, to_progress: u.to_progress, note: u.note });
      if (error) return error.message;
    }
    await loadProposals();
    return null;
  }

  // ─── Admin ───
  async function saveTask(draft: TaskDraft): Promise<boolean> {
    const { id, opening_hours: _oh, ...fields } = draft;
    const { error } = id
      ? await supabase.from('project_tasks').update({ ...fields, updated_at: new Date().toISOString() }).eq('id', id)
      : await supabase.from('project_tasks').insert(fields);
    if (error) { showAlert(error.message); return false; }
    await reload();
    return true;
  }
  async function reorder(rows: { id: string; sort_order: number }[]) {
    for (const r of rows) {
      const { error } = await supabase.from('project_tasks').update({ sort_order: r.sort_order }).eq('id', r.id);
      if (error) { showAlert(error.message); break; }
    }
    await reload();
  }
  async function deleteTask(task: ProjectTask) {
    const { error } = await supabase.from('project_tasks').delete().eq('id', task.id);
    if (error) showAlert(error.message);
    await reload();
  }
  async function setProgress(task: ProjectTask, progress: number, fillHours = false) {
    const params: Record<string, unknown> = openingHoursEnabled
      ? { p_task: task.id, p_progress: progress, p_fill_hours: fillHours }
      : { p_task: task.id, p_progress: progress };
    const { data, error } = await supabase.rpc('set_task_progress', params);
    if (error) {
      showAlert(error.message);
      await reload();
      return;
    }
    if (fillHours && openingHoursEnabled && data && typeof data === 'object') {
      const d = data as { opening_hours?: number; allocated?: number | null };
      const alloc = Number(d.allocated ?? 0);
      const oh = Number(d.opening_hours ?? 0);
      if (alloc > 0) {
        showStatus(t.fillHoursSaved.replace('{h}', fmtH(oh)).replace('{alloc}', fmtH(alloc)));
      } else {
        showStatus(t.fillHoursNoAlloc);
      }
    }
    await reload();
  }
  async function setOpeningHours(task: ProjectTask, hours: number): Promise<boolean> {
    const { error } = await supabase.rpc('set_task_opening_hours', { p_task: task.id, p_hours: hours });
    if (error) { showAlert(error.message); return false; }
    showStatus(t.openingHoursSaved.replace('{h}', fmtH(hours)));
    await reload();
    return true;
  }
  async function fillProjectOpeningHours(projectId: string) {
    const { data, error } = await supabase.rpc('fill_project_opening_hours', { p_project: projectId });
    if (error) { showAlert(error.message); return; }
    const d = (data ?? {}) as { updated?: number; skipped?: number; total_opening_hours?: number };
    const updated = Number(d.updated ?? 0);
    const total = Number(d.total_opening_hours ?? 0);
    if (updated > 0) {
      showStatus(t.fillProjectDone.replace('{n}', String(updated)).replace('{h}', fmtH(total)));
    } else {
      showStatus(t.fillProjectNone);
    }
    await reload();
  }
  async function resetTaskOverrides(task: ProjectTask, opts: { progress?: boolean; hours?: boolean } = {}) {
    const resetProgress = opts.progress ?? true;
    const resetHours = opts.hours ?? true;
    const { data, error } = await supabase.rpc('reset_task_admin_overrides', {
      p_task: task.id, p_reset_progress: resetProgress, p_reset_hours: resetHours,
    });
    if (error) {
      // Fallback when schema-v34 has not been applied yet and only opening_hours is being cleared.
      if (!resetProgress && resetHours && /reset_task_admin_overrides|schema cache|function/i.test(error.message)) {
        await setOpeningHours(task, 0);
        return;
      }
      showAlert(/reset_task_admin_overrides|schema cache|function/i.test(error.message) ? t.resetNeedsV34 : error.message);
      return;
    }
    const d = (data ?? {}) as { progress?: number; opening_hours?: number; deleted_updates?: number };
    showStatus(t.resetTaskDone
      .replace('{name}', `${task.wbs} ${task.name}`)
      .replace('{p}', `${Math.round(Number(d.progress ?? 0) * 100)}%`));
    await reload();
  }
  async function resetProjectOpeningHours(projectId: string, discipline?: Discipline) {
    const { data, error } = await supabase.rpc('reset_project_opening_hours', {
      p_project: projectId, p_discipline: discipline ?? null,
    });
    if (error) {
      // Fallback before schema-v34: zero each task's opening_hours using existing v31 set_task_opening_hours RPC.
      if (/reset_project_opening_hours|schema cache|function/i.test(error.message) && openingHoursEnabled) {
        const targets = tasks.filter(x => x.project_id === projectId && !x.archived_at && (x.opening_hours ?? 0) > 0 && (!discipline || x.discipline === discipline));
        let cleared = 0;
        let total = 0;
        for (const item of targets) {
          const r = await supabase.rpc('set_task_opening_hours', { p_task: item.id, p_hours: 0 });
          if (r.error) { showAlert(r.error.message); break; }
          cleared++;
          total += item.opening_hours ?? 0;
        }
        showStatus(cleared > 0
          ? t.clearOpeningDone.replace('{n}', String(cleared)).replace('{h}', fmtH(total))
          : t.clearOpeningNone);
        await reload();
        return;
      }
      showAlert(error.message);
      return;
    }
    const d = (data ?? {}) as { cleared?: number; total_cleared_hours?: number };
    const cleared = Number(d.cleared ?? 0);
    const total = Number(d.total_cleared_hours ?? 0);
    showStatus(cleared > 0
      ? t.clearOpeningDone.replace('{n}', String(cleared)).replace('{h}', fmtH(total))
      : t.clearOpeningNone);
    await reload();
  }
  async function resetProjectOverrides(projectId: string, discipline?: Discipline) {
    const { data, error } = await supabase.rpc('reset_project_admin_overrides', {
      p_project: projectId, p_discipline: discipline ?? null,
    });
    if (error) {
      showAlert(/reset_project_admin_overrides|schema cache|function/i.test(error.message) ? t.resetNeedsV34 : error.message);
      return;
    }
    const d = (data ?? {}) as { tasks_reset?: number; deleted_updates?: number; cleared_hours?: number };
    const n = Number(d.tasks_reset ?? 0);
    const h = Number(d.cleared_hours ?? 0);
    showStatus(n > 0
      ? t.resetProjectDone.replace('{n}', String(n)).replace('{h}', fmtH(h))
      : t.resetProjectNone);
    await reload();
  }
  async function review(ids: string[], approve: boolean, note: string) {
    const { data, error } = await supabase.rpc('review_task_progress', { p_ids: ids, p_approve: approve, p_note: note || null });
    if (error) { showAlert(error.message); return; }
    showStatus((approve ? t.reviewApproved : t.reviewRejected).replace('{n}', String(data ?? ids.length)));
    await reload();
  }

  return {
    enabled, openingHoursEnabled, tasks, proposals, adminOverrideByTask, preferred, reload,
    saveDayProposals, saveTask, reorder, deleteTask, setProgress, setOpeningHours, fillProjectOpeningHours,
    resetTaskOverrides, resetProjectOpeningHours, resetProjectOverrides, review,
  };
}
