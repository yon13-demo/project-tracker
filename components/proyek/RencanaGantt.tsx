'use client';

// The Rencana Gantt — built in-house on pure open-source React + TypeScript (zero proprietary Gantt libraries).
// Auto-scheduling with lib/projectHours/rencanaSchedule.ts: links (FS/SS/FF/SF + lag), constraints, the company
// calendar (workdays + holidays); finished work types stay put. A planner's edits are previewed ("3 tipe bergeser ·
// selesai +2 hari kerja") and saved per project with ph_plan_apply (schema v13); the last save can be undone.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Flag, Maximize2, Redo2, RotateCcw, Save, Search, Undo2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { type PhDiscipline } from '@/lib/projectHours/discipline';
import { addDays, fmtDate, type PhData } from '@/lib/projectHours/explorer';
import { buildGantt, isoDay, lastDay, planDiff, taskDisplayLabel, workdaysBetween, type GanttLink, type GanttRow, type PlanGet, type TeamMember } from '@/lib/projectHours/rencana';
import { deadlineStatus, fitLevel, shownIds } from '@/lib/projectHours/rencanaView';
import { bottlenecks, effortDays, personLoads, type LoadItem, type Loads } from '@/lib/projectHours/rencanaLoad';
import { analyzeSchedule, propagateFromTasks, solveSchedule } from '@/lib/projectHours/rencanaSchedule';
import { cutAt, withTotalDays, workDaysOf } from '@/lib/projectHours/rencanaSplit';
import { ZOOM_LEVELS, type ZoomLevel } from '@/lib/projectHours/rencanaTimeline';
import { readScope, writeScope } from '@/lib/projectHours/scope';
import { buildDisplayRows, timelineBounds, type GroupMode } from './rencana/layout';
import CustomGantt, { type CustomGanttHandle, type HealthInfo, type LabelPos } from './rencana/CustomGantt';
import LoadBar from './rencana/LoadBar';
import TaskEditor, { type Signal } from './rencana/TaskEditor';
import { Choices, Menu, Switch } from './Menu';
import SCurve from './rencana/SCurve';
import Pert from './rencana/Pert';
import Availability from './rencana/Availability';

const GROUP_LABEL: Record<GroupMode, string> = { proyek: 'Proyek', tim: 'Tim', tipe: 'Tipe', status: 'Health' };
const LABEL_POS: Record<LabelPos, string> = { dalam: 'Di dalam bar', kanan: 'Kanan bar', kiri: 'Kiri bar', mati: 'Tanpa label' };
const LANE_COLORS = ['#2563eb', '#7c3aed', '#db2777', '#059669', '#0891b2', '#d97706', '#4f46e5', '#65a30d', '#dc2626', '#0d9488'];
const nfL = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`);

type Snap = { tasks: GanttRow[]; links: GanttLink[] };
type Props = {
  data: PhData;
  plans: Record<string, PlanGet | undefined>;
  canPlan: boolean;
  holidays: string[];
  holidayNames?: Record<string, string>;
  team: TeamMember[] | null;
  division?: PhDiscipline;
  onSaved: () => Promise<void>;
};

export default function RencanaGantt({ data, plans, canPlan, holidays, holidayNames, team, division = 'electrical_automation', onSaved }: Props) {
  const ganttRef = useRef<CustomGanttHandle>(null);

  const [zoom, setZoom] = useState<ZoomLevel>('minggu');
  const [group, setGroup] = useState<GroupMode>('proyek');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [critical, setCritical] = useState(false);
  const [baseline, setBaseline] = useState(true);

  // Filters & view toggles (all calm by default)
  const [q, setQ] = useState('');
  const [picFilter, setPicFilter] = useState<string[]>([]);
  const [colorBy, setColorBy] = useState<'status' | 'pic'>('status');
  const [labelPos, setLabelPos] = useState<LabelPos>('dalam');
  const [progLine, setProgLine] = useState(false);
  const [deadlinesOn, setDeadlinesOn] = useState(false);
  const [lockOn, setLockOn] = useState(false);
  const [slackOn, setSlackOn] = useState(false);
  const [hoursPanel, setHoursPanel] = useState(false);
  const [loadOn, setLoadOn] = useState(false);
  const [bnFocus, setBnFocus] = useState<number | null>(null);
  const [effortOn, setEffortOn] = useState(true);
  const [actionOnly, setActionOnly] = useState(false);
  const [curveOn, setCurveOn] = useState(false);
  const [pane, setPane] = useState<'gantt' | 'avail' | 'pert'>('gantt');
  const [cutOn, setCutOn] = useState(false);
  const [cutDays, setCutDays] = useState(5);
  const [sigLocal, setSigLocal] = useState<Record<string, Signal[]>>({});
  const [editingRowId, setEditingRowId] = useState<string | null>(null);

  const [onlyProjects, setOnlyProjects] = useState<number[]>([]);
  const only = onlyProjects.length === 1 ? onlyProjects[0] : null;
  const shown = useMemo(
    () => (onlyProjects.length === 0 ? data : { ...data, projects: data.projects.filter(p => onlyProjects.includes(p.slot)) }),
    [data, onlyProjects],
  );
  const base = useMemo(() => buildGantt(shown, plans, { flat: group !== 'proyek' }), [shown, plans, group]);
  useEffect(() => { if (only == null) { setCritical(false); setSlackOn(false); } }, [only]);

  // Shared selection scope with /proyek Explorer (isolated per division; supports multiple projects and multiple PICs)
  const scopeRead = useRef(false);
  useEffect(() => {
    if (scopeRead.current || (!(team ?? []).length && team !== null)) return;
    scopeRead.current = true;
    const sc = readScope(division);
    if (!sc) return;
    const validProjs = sc.project.filter(slot => data.projects.some(p => p.slot === slot));
    if (validProjs.length) setOnlyProjects(validProjs);
    const validPics = sc.pic
      .map(nm => (team ?? []).find(t => t.name.toLowerCase() === nm.toLowerCase())?.id)
      .filter((id): id is string => Boolean(id));
    if (validPics.length) setPicFilter(validPics);
  }, [team, data.projects, division]);
  useEffect(() => {
    if (!scopeRead.current) return;
    const sc = readScope(division);
    const picNames = picFilter
      .filter(id => id !== 'none')
      .map(id => (team ?? []).find(t => t.id === id)?.name)
      .filter((nm): nm is string => Boolean(nm));
    writeScope({ project: onlyProjects, type: sc?.type ?? [], pic: picNames, from: sc?.from ?? '', to: sc?.to ?? '' }, division);
  }, [onlyProjects, picFilter, team, division]);
  useEffect(() => { if (!deadlinesOn) setLockOn(false); }, [deadlinesOn]);

  const baselineMap = useMemo(() => {
    const m = new Map<string, { start: string; finish: string }>();
    for (const b of base.baselines) {
      const fin = lastDay(b.end_date);
      if (b.start_date && fin) m.set(b.task_id, { start: b.start_date, finish: fin });
    }
    return m;
  }, [base.baselines]);

  const seeded = useMemo(() => {
    return base.rows.map(r => {
      const row: GanttRow & { deadline?: Date } = {
        ...r,
        ...(r.start_date ? { start_date: day(String(r.start_date)), end_date: day(String(r.end_date)) } : {}),
        ...(r.constraint_date ? { constraint_date: day(String(r.constraint_date)) } : {}),
      };
      const b = baselineMap.get(r.id);
      if (b) row.deadline = day(addDays(b.finish, 1));
      return row;
    });
  }, [base.rows, baselineMap]);

  const [tasks, setTasks] = useState<GanttRow[]>(seeded);
  const [links, setLinks] = useState<GanttLink[]>(base.links);
  const [past, setPast] = useState<Snap[]>([]);
  const [future, setFuture] = useState<Snap[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  // Sync with fresh seeded data when scope / group / reload changes
  useEffect(() => {
    setTasks(seeded);
    setLinks(base.links);
    setPast([]);
    setFuture([]);
    setCollapsed(new Set());
  }, [seeded, base.links]);

  const commitChange = useCallback((nextTasks: GanttRow[], nextLinks: GanttLink[]) => {
    setPast(p => [...p.slice(-59), { tasks, links }]);
    setFuture([]);
    setTasks(nextTasks);
    setLinks(nextLinks);
  }, [tasks, links]);

  const undoAction = useCallback(() => {
    setPast(p => {
      if (!p.length) return p;
      const prev = p[p.length - 1];
      setFuture(f => [...f, { tasks, links }]);
      setTasks(prev.tasks);
      setLinks(prev.links);
      setMsg(null);
      return p.slice(0, -1);
    });
  }, [tasks, links]);

  const redoAction = useCallback(() => {
    setFuture(f => {
      if (!f.length) return f;
      const nxt = f[f.length - 1];
      setPast(p => [...p, { tasks, links }]);
      setTasks(nxt.tasks);
      setLinks(nxt.links);
      setMsg(null);
      return f.slice(0, -1);
    });
  }, [tasks, links]);

  // Keyboard Undo / Redo (Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z)
  useEffect(() => {
    if (!canPlan) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || editingRowId) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redoAction(); else undoAction();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redoAction();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canPlan, editingRowId, undoAction, redoAction]);

  const pending = useMemo(() => planDiff({ rows: seeded, links: base.links }, { rows: tasks, links }), [seeded, base.links, tasks, links]);

  const today = data.ref_date;
  const wpw = data.settings?.workdays_per_week ?? 5;
  const hpd = data.settings?.hours_per_day ?? 8;
  const holidaySet = useMemo(() => new Set(holidays), [holidays]);
  const onlyProject = only == null ? null : data.projects.find(p => p.slot === only) ?? null;
  const onlyPlan = onlyProject?.project_id ? plans[onlyProject.project_id] : undefined;

  const members = useMemo(() => team ?? [], [team]);
  const nameOf = useMemo(() => new Map(members.map(m => [m.id, m.name])), [members]);
  const colorOf = useMemo(() => new Map(members.map((m, i) => [m.id, LANE_COLORS[i % LANE_COLORS.length]])), [members]);
  const pcIndex = useMemo(() => new Map(members.map((m, i) => [m.id, i % LANE_COLORS.length])), [members]);
  const demoIds = useMemo(() => new Set(data.projects.filter(p => p.demo && p.project_id).map(p => p.project_id!)), [data.projects]);

  // Critical Path & Slack (when viewing a single project with Critical or Slack enabled)
  const analysis = useMemo(() => {
    if (!(critical || slackOn) || only == null) {
      return { slack: new Map<string, number>(), criticalTasks: new Set<string>(), criticalLinks: new Set<string>(), cycle: false };
    }
    return analyzeSchedule(tasks, links, { wpw, holidays: holidaySet });
  }, [critical, slackOn, only, tasks, links, wpw, holidaySet]);

  // Person loads & bottlenecks (one plan task counts once; demo counts only when viewed alone)
  const loads = useMemo<Loads>(() => personLoads(
    tasks
      .filter((t, i, all) =>
        t.type === 'task' && t.task_id && t.assigned?.length && !t.unscheduled
        && t.start_date instanceof Date && t.end_date instanceof Date
        && all.findIndex(x => x.task_id === t.task_id) === i
        && (!demoIds.has(t.project_id ?? '') || all.every(x => x.type !== 'task' || demoIds.has(x.project_id ?? ''))),
      )
      .map<LoadItem>(t => ({
        id: String(t.id), project: t.project, text: t.text,
        start: isoDay(t.start_date)!, finish: lastDay(t.end_date)!,
        alloc: Number(t.alloc) || 0,
        people: t.assigned!.map(id => ({ id, share: t.shares?.[id] ?? null })),
        segments: t.segments,
      })),
    wpw, holidaySet,
  ), [tasks, wpw, holidaySet, demoIds]);

  const bnecks = useMemo(() => bottlenecks(loads, hpd, today, wpw, holidaySet).filter(b => nameOf.has(b.person)), [loads, hpd, today, wpw, holidaySet, nameOf]);
  useEffect(() => { setBnFocus(f => (f != null && f >= bnecks.length ? null : f)); }, [bnecks.length]);
  const focusItems = useMemo(() => new Set(bnFocus != null ? bnecks[bnFocus]?.items ?? [] : []), [bnFocus, bnecks]);
  const labelOf = (id: string) => { const t = tasks.find(x => String(x.id) === id); return t ? taskDisplayLabel(t) : id; };
  const picText = (t: GanttRow) => (t.assigned?.length ? t.assigned.map(id => nameOf.get(id) ?? '?').join(', ') : t.pic ?? '');

  // Signals & Health status per task
  const signalsByTask = useMemo(() => {
    const m = new Map<string, Signal[]>();
    for (const [pid, pg] of Object.entries(plans)) {
      for (const sg of sigLocal[pid] ?? ((pg as { signals?: Signal[] } | undefined)?.signals ?? [])) {
        m.set(sg.task_id, [...(m.get(sg.task_id) ?? []), sg]);
      }
    }
    return m;
  }, [plans, sigLocal]);

  const overloaded = useMemo(() => new Set(bnecks.flatMap(b => b.items)), [bnecks]);
  const health = useMemo(() => {
    const m = new Map<string, HealthInfo>();
    for (const t of tasks) {
      if (t.type !== 'task') continue;
      const bl = baselineMap.get(String(t.id));
      const ds = t.unscheduled || !(Number(t.alloc) > 0)
        ? { status: null, days: 0 }
        : deadlineStatus({
            start: isoDay(t.start_date), finish: lastDay(t.end_date),
            deadline: bl?.finish ?? null, progress: Number(t.progress) || 0,
            done: t.kind === 'done', today, wpw, holidays: holidaySet,
          });
      m.set(String(t.id), { status: ds.status, days: ds.days, signals: t.task_id ? signalsByTask.get(t.task_id) ?? [] : [], over: overloaded.has(String(t.id)) });
    }
    return m;
  }, [tasks, baselineMap, wpw, holidaySet, signalsByTask, overloaded, today]);

  const actionSet = useMemo(() => {
    if (!actionOnly) return null;
    const out = new Set<string>();
    for (const t of tasks) {
      const h = health.get(String(t.id));
      if (h && (h.signals.length || h.over || h.status === 'lewat' || h.status === 'mepet')) {
        out.add(String(t.id));
        if (t.parent) out.add(String(t.parent));
      }
    }
    return out;
  }, [actionOnly, tasks, health]);

  const shownSet = useMemo(() => shownIds(tasks, q, picFilter, nameOf), [tasks, q, picFilter, nameOf]);

  const displayRows = useMemo(() => buildDisplayRows({
    tasks, group, members, nameOf, colorOf, workTypes: data.work_types, demoIds, shownSet, actionSet, collapsed,
  }), [tasks, group, members, nameOf, colorOf, data.work_types, demoIds, shownSet, actionSet, collapsed]);

  const bounds = useMemo(() => timelineBounds(tasks, base.baselines, today), [tasks, base.baselines, today]);

  // ── Task editing with live auto-scheduling propagation ──
  const handleEditTask = useCallback((rowId: string, patch: Partial<GanttRow>, opts?: { propagate?: boolean; manualMove?: boolean }) => {
    let nextTasks = tasks.map(t => {
      if (String(t.id) !== rowId) return t;
      const merged: GanttRow = { ...t, ...patch };
      if ('segments' in patch && patch.segments === undefined) delete merged.segments;
      return merged;
    });
    if (opts?.propagate !== false) {
      const res = propagateFromTasks(nextTasks, links, [rowId], { wpw, holidays: holidaySet });
      nextTasks = res.rows;
    }
    commitChange(nextTasks, links);
    setMsg(null);
  }, [tasks, links, wpw, holidaySet, commitChange]);

  const handleAddLink = useCallback((sourceId: string, targetId: string, type: GanttLink['type']) => {
    const s = tasks.find(x => String(x.id) === sourceId);
    const t = tasks.find(x => String(x.id) === targetId);
    if (!s?.task_id || !t?.task_id || s.project_id !== t.project_id) {
      setMsg({ kind: 'error', text: 'Link hanya antar tipe pekerjaan yang punya plan Weave, di proyek yang sama.' });
      return;
    }
    if (links.some(l => String(l.source) === sourceId && String(l.target) === targetId)) {
      setMsg({ kind: 'error', text: 'Link antara kedua tipe tersebut sudah ada.' });
      return;
    }
    const newLink: GanttLink = { id: `new-${Date.now()}`, source: sourceId, target: targetId, type, lag: 0 };
    const nextLinks = [...links, newLink];
    const res = propagateFromTasks(tasks, nextLinks, [sourceId], { wpw, holidays: holidaySet });
    if (res.cycles.length) {
      setMsg({ kind: 'error', text: 'Link ini membentuk lingkaran ketergantungan; dibatalkan.' });
      return;
    }
    commitChange(res.rows, nextLinks);
    setMsg({ kind: 'ok', text: res.movedIds.length ? `Link ditambahkan · ${res.movedIds.length} tipe ikut bergeser.` : 'Link ditambahkan. Klik Simpan untuk menyimpan.' });
  }, [tasks, links, wpw, holidaySet, commitChange]);

  const handleDeleteLink = useCallback((linkId: string) => {
    commitChange(tasks, links.filter(l => String(l.id) !== String(linkId)));
    setMsg({ kind: 'ok', text: 'Link dihapus. Klik Simpan untuk menyimpan.' });
  }, [tasks, links, commitChange]);

  // Effort-driven PIC assignment (drag card from LoadBar)
  const handleAssignPic = useCallback((rowId: string, person: string) => {
    const t = tasks.find(x => String(x.id) === rowId);
    if (!t) return;
    const who = nameOf.get(person) ?? person;
    if (t.assigned?.includes(person)) { setMsg({ kind: 'error', text: `${who} sudah PIC ${taskDisplayLabel(t)}.` }); return; }
    const nextAssigned = [...new Set([...(t.assigned ?? []), person])].sort();
    let patch: Partial<GanttRow> = { assigned: nextAssigned };
    let note = '';
    const s = isoDay(t.start_date), f = lastDay(t.end_date);
    if (effortOn && !t.unscheduled && s && f) {
      const fromDays = workDaysOf(s, f, t.segments, wpw, holidaySet).length;
      const newDays = effortDays(fromDays, (t.assigned ?? []).length, nextAssigned.length, Number(t.alloc) || 0, Number(t.alloc) || 0);
      if (newDays !== fromDays) {
        const r = withTotalDays(s, f, t.segments, newDays, wpw, holidaySet);
        patch = {
          ...patch,
          start_date: day(r.start),
          end_date: day(addDays(r.finish, 1)),
          finish: r.finish,
          segments: r.segs.length >= 2 ? r.segs : undefined,
        };
        note = `: ${nextAssigned.length} PIC, ${newDays} hari kerja (dari ${fromDays}), selesai ${fmtDate(r.finish)}`;
      }
    }
    handleEditTask(rowId, patch, { propagate: true });
    setMsg({ kind: 'ok', text: `${who} → ${taskDisplayLabel(t)}${note}. Periksa beban, lalu Simpan.` });
  }, [tasks, nameOf, effortOn, wpw, holidaySet, handleEditTask]);

  // Scissors cut
  const handleCutRow = useCallback((rowId: string, at: string) => {
    const t = tasks.find(x => String(x.id) === rowId);
    const s0 = t && isoDay(t.start_date), f0 = t && lastDay(t.end_date);
    if (!t || !s0 || !f0) return;
    const r = cutAt(s0, f0, t.segments, at, cutDays, wpw, holidaySet);
    if (!r) { setMsg({ kind: 'error', text: 'Klik di dalam bar, setelah hari pertamanya.' }); return; }
    handleEditTask(rowId, {
      start_date: day(r.start),
      end_date: day(addDays(r.finish, 1)),
      finish: r.finish,
      segments: r.segs.length >= 2 ? r.segs : undefined,
    }, { propagate: true });
    const nextStart = (r.segs ?? []).map(x => x.start).filter(x => x >= at).sort()[0];
    if (nextStart) ganttRef.current?.playCutAnimation(rowId, at, nextStart);
    setMsg({ kind: 'ok', text: `${taskDisplayLabel(t)}: dijeda ${cutDays} hari kerja mulai ${fmtDate(at)}; selesai ${fmtDate(f0)} → ${fmtDate(r.finish)}. Ubah atau hapus jedanya di editor (klik dua kali), lalu Simpan.` });
  }, [tasks, cutDays, wpw, holidaySet, handleEditTask]);

  // Full auto-schedule ("Jadwalkan otomatis")
  const solve = () => {
    const r = solveSchedule(tasks, links, { wpw, holidays: holidaySet });
    if (r.cycles.length) {
      setMsg({ kind: 'error', text: 'Ada link yang membentuk lingkaran; tidak bisa dijadwalkan.' });
      return;
    }
    if (r.movedIds.length) commitChange(r.rows, links);
    setMsg({
      kind: 'ok',
      text: r.movedIds.length
        ? `${r.movedIds.length} tipe dijadwalkan ulang mengikuti link, constraint dan kalender${r.conflicts.length ? ` · ${r.conflicts.length} konflik constraint (constraint dipertahankan)` : ''}. Periksa, lalu Simpan.`
        : 'Plan sudah sesuai link, constraint dan kalender; tidak ada yang bergeser.',
    });
  };

  // Scroll helpers
  const skipToday = useRef(false);
  const goToday = useCallback(() => { ganttRef.current?.scrollToDate(today, 120); }, [today]);
  useEffect(() => {
    if (pane !== 'gantt') return;
    if (skipToday.current) { skipToday.current = false; return; }
    const id = setTimeout(goToday, 60);
    return () => clearTimeout(id);
  }, [pane, group, onlyProjects, zoom, goToday]);

  const fit = () => {
    const vis = tasks.filter(r => r.type === 'task' && !r.unscheduled && r.start_date && r.end_date && (!shownSet || shownSet.has(String(r.id))));
    if (!vis.length) return;
    const s = vis.map(r => isoDay(r.start_date)!).sort()[0];
    const e = vis.map(r => lastDay(r.end_date)!).sort().pop()!;
    const width = ganttRef.current?.getTimelineWidth() ?? 900;
    skipToday.current = true;
    setZoom(fitLevel(s, e, width - 40));
    setTimeout(() => ganttRef.current?.scrollToDate(s, 20), 60);
  };

  const focusBottleneck = (i: number | null, targetId?: string, atIso?: string) => {
    setBnFocus(i);
    const b = i == null ? null : bnecks[i];
    if (!b) return;
    const rowId = targetId ?? b.items[0];
    if (!rowId) return;
    if ((shownSet && !shownSet.has(rowId)) || (actionSet && !actionSet.has(rowId))) {
      setMsg({ kind: 'error', text: `${labelOf(rowId)} sedang tersembunyi oleh filter aktif.` });
      return;
    }
    ganttRef.current?.scrollToRow(rowId, atIso ?? b.start);
  };

  // RPC actions
  async function signalCall(fn: 'ph_plan_signal_set' | 'ph_plan_signal_clear', args: Record<string, unknown>): Promise<string | null> {
    const { data: pg, error } = await supabase.rpc(fn, args);
    if (error) return error.message;
    const res = pg as PlanGet & { signals?: Signal[]; project?: { id: string } };
    const pid = res.project?.id
      ?? Object.keys(plans).find(k => (plans[k]?.tasks ?? []).some(x => x.task_id === (args.p_task as string)))
      ?? Object.keys(plans).find(k => [...(sigLocal[k] ?? (plans[k] as { signals?: Signal[] } | undefined)?.signals ?? [])].some(x => x.id === args.p_id));
    if (pid) setSigLocal(m => ({ ...m, [pid]: res.signals ?? [] }));
    return null;
  }

  const reset = () => { setTasks(seeded); setLinks(base.links); setPast([]); setFuture([]); setMsg(null); };

  async function save() {
    setBusy(true); setMsg(null);
    const done: string[] = [], failed: string[] = [];
    for (const pc of pending) {
      const version = plans[pc.project_id]?.plan?.version;
      const args: Record<string, unknown> = {
        p_project: pc.project_id, p_version: version,
        p_changes: { tasks: pc.tasks, links: pc.links },
      };
      if (division !== 'electrical_automation') args.p_discipline = division;
      const { error } = await supabase.rpc('ph_plan_apply', args);
      if (error) failed.push(`${pc.project}: ${error.message}`); else done.push(pc.project);
    }
    await onSaved();
    setBusy(false);
    setMsg(failed.length ? { kind: 'error', text: failed.join(' · ') } : { kind: 'ok', text: `Tersimpan: ${done.join(', ')}.` });
  }

  async function call(fn: 'ph_plan_undo' | 'ph_plan_baseline_take' | 'ph_demo_reset', okText: string) {
    if (!onlyProject?.project_id || !onlyPlan?.plan) return;
    setBusy(true); setMsg(null);
    const args: Record<string, unknown> = fn === 'ph_demo_reset'
      ? { p_project: onlyProject.project_id }
      : { p_project: onlyProject.project_id, p_version: onlyPlan.plan.version };
    if (fn !== 'ph_demo_reset' && division !== 'electrical_automation') args.p_discipline = division;
    const { error } = await supabase.rpc(fn, args);
    await onSaved();
    setBusy(false);
    setMsg(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: okText });
  }

  const lastEdit = (onlyPlan?.changes ?? []).find(c => c.reason === 'edit' || c.reason === 'undo');
  const layers = [critical && only != null, slackOn && only != null, progLine, deadlinesOn, lockOn, colorBy === 'pic', hoursPanel, loadOn, curveOn && only != null].filter(Boolean).length;
  const tools = [actionOnly, cutOn].filter(Boolean).length;
  const canUndoSaved = !!lastEdit && lastEdit.reason === 'edit';

  const editingTask = useMemo(() => {
    if (!editingRowId) return null;
    const t = tasks.find(x => String(x.id) === editingRowId);
    if (!t || t.type !== 'task') return null;
    const bl = baselineMap.get(String(t.id));
    return { ...t, deadline: bl ? day(addDays(bl.finish, 1)) : undefined };
  }, [editingRowId, tasks, baselineMap]);

  return (
    <div className="ph-rg-wrap">
      {/* 1. Scope bar: view tabs, project, PIC, search */}
      <div className="ph-scope ph-rg-scope" role="toolbar" aria-label="Pilihan">
        <span className="ph-rg-seg" role="tablist" aria-label="Tampilan">
          {([['gantt', 'Gantt'], ['avail', 'Ketersediaan'], ['pert', 'PERT']] as const).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={pane === k} className="ph-chip" aria-pressed={pane === k} onClick={() => setPane(k)}>{l}</button>
          ))}
        </span>
        <Menu
          label="Proyek"
          value={onlyProjects.length === 0 ? (pane === 'pert' ? 'pilih satu' : 'Semua') : onlyProjects.length === 1 ? (onlyProject?.name ?? '1 dipilih') : `${onlyProjects.length} proyek`}
          active={onlyProjects.length > 0}
        >
          <Choices multi search items={data.projects.map(p => ({ value: p.slot, label: p.name, hint: p.code ?? undefined }))}
            chosen={onlyProjects} onChange={v => { if (!pending.length) setOnlyProjects(v); }} />
          {pending.length > 0 && <p className="ph-menu-note">Simpan atau batalkan perubahan dulu.</p>}
        </Menu>
        <Menu
          label="PIC"
          value={picFilter.length === 0 ? 'Semua' : picFilter.length === 1 ? (picFilter[0] === 'none' ? 'Belum ditugaskan' : nameOf.get(picFilter[0]) ?? '?') : `${picFilter.length} PIC`}
          active={picFilter.length > 0}
        >
          <Choices multi search items={[...members.map(m => ({ value: m.id, label: m.name })), { value: 'none', label: 'Belum ditugaskan' }]}
            chosen={picFilter} onChange={setPicFilter} />
        </Menu>
        <label className="ph-rg-search"><Search size={14} aria-hidden="true" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Cari tugas, proyek atau PIC" aria-label="Cari tugas" /></label>
      </div>

      {/* 2. Chart toolbar */}
      {pane === 'gantt' && (
        <div className="ph-rg-bar" role="toolbar" aria-label="Gantt">
          <Menu label="Zoom" value={ZOOM_LEVELS.find(z => z.name === zoom)?.label}>
            <Choices multi={false} clear={false} items={ZOOM_LEVELS.map(z => ({ value: z.name, label: z.label }))} chosen={[zoom]}
              onChange={v => { if (v[0]) setZoom(v[0] as ZoomLevel); }} />
            <div className="row"><button className="ph-chip" onClick={fit} title="Pilih zoom yang memuat semua pekerjaan yang tampil"><Maximize2 size={13} />Pas</button></div>
          </Menu>
          <button className="ph-chip" onClick={goToday}>Hari ini</button>
          <Menu label="Kelompok" value={GROUP_LABEL[group]}>
            <Choices multi={false} clear={false} items={(['proyek', 'tim', 'tipe', 'status'] as GroupMode[]).map(g => ({
              value: g, label: GROUP_LABEL[g],
              hint: g === 'tim' ? 'satu lajur per orang' : g === 'tipe' ? 'lintas proyek' : g === 'status' ? 'dengan kolom status' : undefined,
            }))} chosen={[group]} onChange={v => { if (v[0] && !pending.length) setGroup(v[0] as GroupMode); }} />
            {pending.length > 0 && <p className="ph-menu-note">Simpan atau batalkan perubahan dulu.</p>}
          </Menu>
          <Menu label="Lapisan" value={layers ? `${layers} aktif` : undefined} active={layers > 0} wide>
            <h4>Di bar</h4>
            <Switch on={baseline} onChange={setBaseline} label="Baseline" hint="garis abu-abu di bawah bar" />
            <Switch on={critical && only != null} disabled={only == null} onChange={setCritical} label="Jalur kritis" hint={only == null ? 'pilih satu proyek' : 'dengan kolom slack'} />
            <Switch on={slackOn && only != null} disabled={only == null} onChange={setSlackOn} label="Slack" hint={only == null ? 'pilih satu proyek' : 'bar putus-putus setelah tiap tipe'} />
            <Switch on={progLine} onChange={setProgLine} label="Garis progress" hint="belok kiri = tertinggal" />
            <Switch on={deadlinesOn} onChange={setDeadlinesOn} label="Tenggat" hint="finish baseline; lewat = diarsir" />
            <Switch on={lockOn} disabled={!deadlinesOn || !canPlan} onChange={setLockOn} label="Kunci tenggat" hint="bar berhenti di tenggatnya" />
            <Switch on={colorBy === 'pic'} onChange={v => setColorBy(v ? 'pic' : 'status')} label="Warna per PIC" hint="bukan per status" />
            <h4>Label bar</h4>
            <Choices multi={false} clear={false} items={(Object.keys(LABEL_POS) as LabelPos[]).map(k => ({ value: k, label: LABEL_POS[k] }))} chosen={[labelPos]}
              onChange={v => { if (v[0]) setLabelPos(v[0] as LabelPos); }} />
            <h4>Panel</h4>
            <Switch on={hoursPanel} onChange={setHoursPanel} label="Panel jam" hint="kanan: alokasi, tercatat, sisa, %" />
            <Switch on={loadOn} disabled={!members.length} onChange={v => { setLoadOn(v); setBnFocus(null); }} label="Beban orang" hint="bawah: jam per orang per hari, bentrok" />
            <Switch on={curveOn && only != null} disabled={only == null} onChange={setCurveOn} label="Kurva S" hint={only == null ? 'pilih satu proyek' : 'rencana, nilai hasil, tercatat'} />
          </Menu>
          <Menu label="Alat" value={tools ? `${tools} aktif` : undefined} active={tools > 0} wide>
            <Switch on={actionOnly} onChange={setActionOnly} label="Hanya yang perlu aksi" hint="sinyal, lewat/mepet tenggat, PIC bentrok" />
            {canPlan && <Switch on={effortOn} onChange={setEffortOn} label="Durasi ikut PIC" hint="tambah PIC → lebih pendek" />}
            {canPlan && <Switch on={cutOn} onChange={setCutOn} label="Gunting" hint="klik bar untuk menjedanya" />}
            {canPlan && cutOn && <label className="f">Lama jeda<select value={cutDays} onChange={e => setCutDays(Number(e.target.value))}>
              {[1, 2, 3, 5, 10, 15, 20].map(n => <option key={n} value={n}>{n} hari kerja</option>)}</select></label>}
          </Menu>
          {canPlan && (
            <span className="ph-rg-seg" style={{ marginLeft: 'auto' }}>
              <button className="ph-iconbtn" onClick={undoAction} disabled={!past.length} aria-label="Batalkan langkah" title="Batalkan langkah (Ctrl+Z)"><Undo2 size={15} /></button>
              <button className="ph-iconbtn" onClick={redoAction} disabled={!future.length} aria-label="Ulangi langkah" title="Ulangi langkah (Ctrl+Y)"><Redo2 size={15} /></button>
              <button className="ph-chip" disabled={busy} onClick={solve}
                title="Hitung ulang semua tanggal plan Weave dari link, constraint dan kalender kerja (hari libur). Dilihat dulu, disimpan dengan Simpan.">Jadwalkan otomatis</button>
              {onlyPlan?.plan && <>
                <button className="ph-chip" disabled={busy || pending.length > 0 || !canUndoSaved} onClick={() => call('ph_plan_undo', 'Simpanan terakhir dibatalkan.')}
                  title={lastEdit ? `Simpanan terakhir: ${lastEdit.by ?? ''}, ${new Date(lastEdit.at).toLocaleString('id-ID')}` : 'Belum ada perubahan tersimpan'}><RotateCcw size={14} />Batalkan simpanan</button>
                <button className="ph-chip" disabled={busy || pending.length > 0}
                  onClick={() => { if (window.confirm(`Jadikan plan ${onlyProject?.name} saat ini sebagai baseline baru? Baseline lama tetap disimpan.`)) call('ph_plan_baseline_take', 'Baseline baru disimpan.'); }}
                  title="Plan saat ini menjadi baseline (garis abu-abu) untuk dibandingkan nanti"><Flag size={14} />Jadikan baseline</button>
                {onlyProject?.demo && <button className="ph-chip" disabled={busy || pending.length > 0}
                  onClick={() => { if (window.confirm(`Kembalikan ${onlyProject.name} menjadi salinan plan aslinya? Semua perubahan di demo hilang.`)) call('ph_demo_reset', 'Demo diulang: salinan plan aslinya lagi.'); }}
                  title="Proyek demo: kembali ke salinan plan aslinya"><RotateCcw size={14} />Ulang demo</button>}
              </>}
            </span>
          )}
        </div>
      )}

      {/* Unsaved preview bar */}
      {pending.length > 0 && (
        <div className="ph-note warn ph-rg-pending" role="status">
          <div>
            <b>Belum disimpan.</b>{' '}
            {pending.map(pc => {
              const shift = pc.finishBefore && pc.finishAfter ? workdaysBetween(pc.finishBefore, pc.finishAfter, wpw, holidaySet) : 0;
              return (
                <span key={pc.project_id} className="ph-rg-pc">
                  {pc.project}: {[pc.moved ? `${pc.moved} tipe bergeser` : '', pc.parts ? `${pc.parts} jeda berubah` : '', pc.people ? `${pc.people} PIC berubah` : '', pc.hours ? `${pc.hours} jam alokasi berubah` : '', pc.links.length ? `${pc.links.length} link berubah` : ''].filter(Boolean).join(', ')}
                  {pc.finishBefore !== pc.finishAfter && <> · selesai {fmtDate(pc.finishBefore)} → {fmtDate(pc.finishAfter)}{' '}
                    <b className={shift > 0 ? 'ph-rg-late' : ''}>({shift > 0 ? '+' : ''}{shift} hari kerja)</b></>}
                </span>
              );
            })}
          </div>
          <span className="ph-rg-seg">
            <button className="ph-btn ph-btn-primary ph-btn-sm" onClick={save} disabled={busy}><Save size={14} />{busy ? 'Menyimpan…' : 'Simpan'}</button>
            <button className="ph-chip" onClick={reset} disabled={busy}>Batal</button>
          </span>
        </div>
      )}

      {msg && <div className={`ph-note ${msg.kind === 'error' ? 'error' : ''}`} role={msg.kind === 'error' ? 'alert' : 'status'}>{msg.text}</div>}

      {/* Alternate views: Ketersediaan & PERT */}
      {pane === 'avail' && <Availability members={members} colorOf={colorOf} loads={loads} hpd={hpd} wpw={wpw} holidays={holidaySet} today={today} labelOf={labelOf} division={division} />}
      {pane === 'pert' && (only == null ? <p className="ph-note">Pilih satu proyek untuk melihat PERT-nya.</p> : (
        <Pert projectName={onlyProject?.name ?? ''} wpw={wpw} holidays={holidaySet}
          nodes={tasks.filter(t => t.type === 'task' && !t.unscheduled && t.start_date && t.end_date).map(t => ({
            id: String(t.id), text: t.text.replace(/^\d+\.\s*/, ''),
            start: isoDay(t.start_date)!, finish: lastDay(t.end_date)!, segments: t.segments,
            pic: picText(t), kind: t.kind, planned: t.source === 'plan',
          }))}
          links={links} onOpen={id => setEditingRowId(id)} />
      ))}

      {/* Team LoadBar above Gantt */}
      {pane === 'gantt' && loadOn && (
        <LoadBar members={members} colorOf={colorOf} loads={loads} hpd={hpd} today={today} canPlan={canPlan}
          bottlenecks={bnecks} focus={bnFocus} onFocus={i => focusBottleneck(i)}
          onShow={(id, idx, at) => focusBottleneck(idx, id, at)} labelOf={labelOf} />
      )}

      {/* Custom Open-Source Gantt */}
      {pane === 'gantt' && (
        <div className={`ph-rg${loadOn ? ' ph-rg-tall' : ''}`}>
          <CustomGantt
            ref={ganttRef}
            displayRows={displayRows}
            allTasks={tasks}
            links={links}
            baselines={baselineMap}
            rangeStart={bounds.start}
            rangeEnd={bounds.end}
            zoom={zoom}
            today={today}
            wpw={wpw}
            holidays={holidaySet}
            holidayNames={holidayNames ?? {}}
            hpd={hpd}
            canPlan={canPlan}
            group={group}
            members={members}
            nameOf={nameOf}
            colorOf={colorOf}
            pcIndex={pcIndex}
            loads={loads}
            health={health}
            slack={analysis.slack}
            criticalTasks={analysis.criticalTasks}
            criticalLinks={analysis.criticalLinks}
            focusItems={focusItems}
            baselineOn={baseline}
            criticalOn={critical && only != null}
            slackOn={slackOn && only != null}
            progLineOn={progLine}
            deadlinesOn={deadlinesOn}
            lockOn={lockOn}
            colorBy={colorBy}
            labelPos={labelPos}
            hoursPanel={hoursPanel}
            loadOn={loadOn}
            actionOnly={actionOnly}
            cutOn={cutOn}
            cutDays={cutDays}
            onToggleGroup={gid => setCollapsed(prev => { const n = new Set(prev); if (n.has(gid)) n.delete(gid); else n.add(gid); return n; })}
            onExpandGroup={gid => setCollapsed(prev => { if (!prev.has(gid)) return prev; const n = new Set(prev); n.delete(gid); return n; })}
            onEditTask={handleEditTask}
            onAddLink={handleAddLink}
            onDeleteLink={handleDeleteLink}
            onOpenEditor={id => setEditingRowId(id)}
            onCutRow={handleCutRow}
            onAssignPic={handleAssignPic}
            onMessage={setMsg}
          />
        </div>
      )}

      {/* Task Editor Modal */}
      {editingTask && (
        <TaskEditor
          data={editingTask as never}
          members={members}
          colorOf={colorOf}
          loads={loads}
          hpd={hpd}
          wpw={wpw}
          holidays={holidaySet}
          canPlan={canPlan}
          effortOn={effortOn}
          signals={[]}
          signalsOf={tid => signalsByTask.get(tid) ?? []}
          onSignalSet={(id, k, n) => signalCall('ph_plan_signal_set', { p_task: id, p_kind: k, p_note: n })}
          onSignalClear={id => signalCall('ph_plan_signal_clear', { p_id: id })}
          onCancel={() => setEditingRowId(null)}
          onSave={patch => {
            const p = patch as Partial<GanttRow>;
            handleEditTask(String(editingTask.id), p, { propagate: true });
            setEditingRowId(null);
          }}
        />
      )}

      {/* Optional S-Curve */}
      {pane === 'gantt' && curveOn && onlyProject?.project_id && (
        <SCurve projectId={onlyProject.project_id} projectName={onlyProject.name} wpw={wpw} holidays={holidaySet} today={today} division={division}
          items={tasks.filter(t => t.type === 'task' && !t.unscheduled && t.start_date && t.end_date)
            .map(t => ({ start: isoDay(t.start_date)!, finish: lastDay(t.end_date)!, alloc: Number(t.alloc) || 0, segments: t.segments }))} />
      )}

      {/* Legend */}
      {pane === 'gantt' && (
        <div className="ph-rg-legend">
          <span><i className="ph-g-run" />berjalan</span>
          <span><i className="ph-g-next" />akan mulai</span>
          <span><i className="ph-g-late" />lewat plan finish, belum selesai</span>
          <span><i className="ph-g-done" />selesai</span>
          <span><i className="ph-g-mpp-key" />garis putus: tanggal MS Project (belum ada plan Weave)</span>
          <span><i className="ph-g-base-key" />baseline</span>
          {deadlinesOn && <span><i className="ph-rg-overrun-key" />lewat tenggat (finish baseline)</span>}
          {progLine && <span><i className="ph-rg-progline-key" />garis progress: belok kiri = tertinggal</span>}
          {slackOn && only != null && <span><i className="ph-rg-slack-key" />slack</span>}
          {tasks.some(t => (t.segments?.length ?? 0) >= 2) && <span><i className="ph-rg-pause-key" />jeda (tipe dibagi)</span>}
          {loadOn && <span><i className="ph-rg-over-key" />beban orang: merah = hari dengan rencana lebih dari {nfL.format(hpd)} j</span>}
          {canPlan && <span className="ph-muted">Geser bar, ubah sel langsung, atau tarik titik ujung untuk link: tipe berikutnya ikut bergeser. Klik dua kali untuk editor lengkap.</span>}
        </div>
      )}
    </div>
  );
}
