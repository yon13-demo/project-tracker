'use client';

// The Rencana Gantt on DHTMLX Gantt PRO, evaluation build (@dhx/trial-react-gantt, 30-day trial from 3 Dec 2026).
// Auto scheduling with DHTMLX's own engine: links (FS/SS/FF/SF + lag), constraints, the company calendar (workdays +
// holidays); finished work types stay put. A planner's edits are previewed ("3 tipe bergeser · selesai +2 hari kerja")
// and saved per project with ph_plan_apply (schema v13); the last save can be undone. "Tim" groups the work types into one
// lane per Automation person (DHTMLX grouping, as its "Team lanes" sample); the PIC is planned in the dialog (v15). Browser-only: the page loads this
// file with next/dynamic and ssr: false.
import { useEffect, useMemo, useRef, useState } from 'react';
import ReactGantt, { useWorkTime, useZoom, type BatchChanges, type ReactGanttRef } from '@dhx/trial-react-gantt';
import '@dhx/trial-react-gantt/dist/react-gantt.css';
import { AlertTriangle, Flag, Maximize2, Redo2, RotateCcw, Save, Scissors, Search, Undo2, Users } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { fmtDate, type PhData } from '@/lib/projectHours/explorer';
import { buildGantt, isoDay, laneOf, lastDay, planDiff, workdaysBetween, type GanttLink, type GanttRow, type PlanGet, type TeamMember } from '@/lib/projectHours/rencana';
import { deadlineStatus, fitLevel, offDayReason, progressDate, shownIds } from '@/lib/projectHours/rencanaView';
import { bottlenecks, capacity, cellLoad, effortDays, isWorkday, peak, personLoads, type LoadItem, type Loads } from '@/lib/projectHours/rencanaLoad';
import { buildLayout } from './rencana/layout';
import LoadBar from './rencana/LoadBar';
import TaskEditor, { SIGNAL_LABEL, type Signal } from './rencana/TaskEditor';
import { Choices, Menu, Switch } from './Menu';
import { readScope, writeScope } from '@/lib/projectHours/scope';
import SCurve from './rencana/SCurve';
import Pert from './rencana/Pert';
import Availability from './rencana/Availability';
import { cutAt, moveTo, pausesOf, resizeTo, withTotalDays, workDaysOf } from '@/lib/projectHours/rencanaSplit';

type Group = 'proyek' | 'tim' | 'tipe' | 'status';
const GROUP_LABEL: Record<Group, string> = { proyek: 'Proyek', tim: 'Tim', tipe: 'Tipe', status: 'Health' };
// Rows as the Gantt hands them back: ours, plus its own fields (a group row carries $group_id), plus the lane keys.
type Row = GanttRow & { $group_id?: string; $virtual?: boolean; lane?: string; tipe?: string; deadline?: Date; duration?: number };
// Bar labels (owner, 8 Dec: optional, as DHTMLX's "task label position" demo)
type LabelPos = 'dalam' | 'kanan' | 'kiri' | 'mati';
const LABEL_POS: Record<LabelPos, string> = { dalam: 'Di dalam bar', kanan: 'Kanan bar', kiri: 'Kiri bar', mati: 'Tanpa label' };
const NO_LANE = '_none';   // a group key must not be empty (it becomes the lane row's id)
const LANE_COLORS = ['#2563eb', '#7c3aed', '#db2777', '#059669', '#0891b2', '#d97706', '#4f46e5', '#65a30d', '#dc2626', '#0d9488'];
const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('');
const KIND_LABEL: Record<string, string> = { done: 'selesai', late: 'lewat plan finish', run: 'berjalan', next: 'akan mulai', none: 'tanpa tanggal' };
const CONSTRAINT_LABEL: Record<string, string> = {
  asap: 'Secepatnya', alap: 'Selambatnya', snet: 'Mulai tidak sebelum', snlt: 'Mulai tidak setelah',
  fnet: 'Selesai tidak sebelum', fnlt: 'Selesai tidak setelah', mso: 'Harus mulai pada', mfo: 'Harus selesai pada',
};
// The library's ZoomLevel type wants a fixed-length tuple for scales; the shape below is what it reads.
const ZOOM = ([
  { name: 'hari', label: 'Hari', scale_height: 54, min_column_width: 56,
    scales: [{ unit: 'week', step: 1, format: 'mg %W, %M %Y' }, { unit: 'day', step: 1, format: '%D %j' }] },
  { name: 'minggu', label: 'Minggu', scale_height: 54, min_column_width: 34,
    scales: [{ unit: 'month', step: 1, format: '%F %Y' }, { unit: 'day', step: 1, format: '%j' }] },
  { name: 'bulan', label: 'Bulan', scale_height: 54, min_column_width: 70,
    scales: [{ unit: 'month', step: 1, format: '%F %Y' }, { unit: 'week', step: 1, format: 'mg %W' }] },
  { name: 'kuartal', label: 'Kuartal', scale_height: 54, min_column_width: 90,
    scales: [{ unit: 'year', step: 1, format: '%Y' }, { unit: 'month', step: 1, format: '%M' }] },
  { name: 'tahun', label: 'Tahun', scale_height: 54, min_column_width: 80,
    scales: [{ unit: 'year', step: 1, format: '%Y' }, { unit: 'quarter', step: 1, format: (d: Date) => `K${Math.floor(d.getMonth() / 3) + 1}` }] },
] as unknown) as Parameters<typeof useZoom>[1] & { name: string; label: string }[];

// Weave's light/dark setting lives on <html data-theme>; follow it so the chart switches with the rest of the page.
function useDocTheme() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const read = () => setDark(document.documentElement.getAttribute('data-theme') === 'dark');
    read();
    const mo = new MutationObserver(read);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);
  return dark;
}

function merge<T extends { id: string | number }>(list: T[], changes: { action: string; id: string | number; data: Partial<T> }[] | undefined): T[] {
  if (!changes?.length) return list;
  let out = [...list];
  for (const c of changes) {
    // Baselines come from the rows themselves; the copy inside a saved task is serialized (strings), and handing it back
    // makes the chart draw baselines it cannot place ("Invalid day index").
    if (c.data && 'baselines' in c.data) { const { baselines: _b, ...rest } = c.data as Record<string, unknown>; c.data = rest as Partial<T>; }
    // Dates come back serialized ("2026-12-03 00:00"); the chart wants Date objects.
    if (c.data) {
      const d = { ...(c.data as Record<string, unknown>) };
      for (const k of ['start_date', 'end_date', 'constraint_date']) if (typeof d[k] === 'string') d[k] = toDate(d[k] as string);
      // The PIC checkboxes hand back an array, or a comma list; always a sorted array of profile ids.
      if ('assigned' in d) d.assigned = (Array.isArray(d.assigned) ? d.assigned : String(d.assigned ?? '').split(',')).map(String).filter(Boolean).sort();
      c.data = d as Partial<T>;
    }
    const i = out.findIndex(x => String(x.id) === String(c.id));
    if (c.action === 'update' && i >= 0) {
      out[i] = { ...out[i], ...c.data };
      // The chart hands back the whole task: no parts in it = no longer split (the editor took the pauses out).
      if (!(c.data && 'segments' in (c.data as object))) delete (out[i] as { segments?: unknown }).segments;
    }
    else if (c.action === 'create') out.push(c.data as T);
    else if (c.action === 'delete' && i >= 0) out = out.filter((_, k) => k !== i);
  }
  return out;
}

type Props = { data: PhData; plans: Record<string, PlanGet | undefined>; canPlan: boolean; holidays: string[]; holidayNames?: Record<string, string>; team: TeamMember[] | null; onSaved: () => Promise<void> };

export default function RencanaGantt({ data, plans, canPlan, holidays, holidayNames, team, onSaved }: Props) {
  const ref = useRef<ReactGanttRef>(null);
  const dark = useDocTheme();
  const [group, setGroup] = useState<Group>('proyek');
  const [critical, setCritical] = useState(false);
  const [baseline, setBaseline] = useState(true);
  // Batch 1 (GANTT_RESEARCH.md §8): search, PIC filter, colour by PIC, label position, progress line, deadlines (+ lock),
  // slack bars, the pinned hours panel. All off by default, so the chart stays calm.
  const [q, setQ] = useState('');
  const [picF, setPicF] = useState('');
  const [colorBy, setColorBy] = useState<'status' | 'pic'>('status');
  const [labelPos, setLabelPos] = useState<LabelPos>('dalam');
  const [progLine, setProgLine] = useState(false);
  const [deadlinesOn, setDeadlinesOn] = useState(false);
  const [lockOn, setLockOn] = useState(false);
  const [slackOn, setSlackOn] = useState(false);
  const [hoursPanel, setHoursPanel] = useState(false);
  // Batch 2: the person load panel under the chart, the team cards to drag onto a row, the bottleneck finder.
  const [loadOn, setLoadOn] = useState(false);
  const [bnFocus, setBnFocus] = useState<number | null>(null);
  // #17 (owner 8 Dec: "it should shrink"): adding a PIC shortens a type, removing one lengthens it. On by default.
  const [effortOn, setEffortOn] = useState(true);
  // #13: only the rows that need someone to act (a signal, late or tight against the deadline, an overloaded PIC).
  const [actionOnly, setActionOnly] = useState(false);
  const [curveOn, setCurveOn] = useState(false);   // #14: the S-curve of the project chosen
  // Views next to the Gantt (owner 8 Dec: availability is not combined with the main chart): Ketersediaan (#15), PERT (#19).
  const [pane, setPane] = useState<'gantt' | 'avail' | 'pert'>('gantt');
  // #18: scissors — a click on a planned bar pauses it there for `cutDays` working days (a proposal until Simpan).
  const [cutOn, setCutOn] = useState(false);
  const [cutDays, setCutDays] = useState(5);
  // Signals as the last set/clear returned them, per project: no reload, so unsaved chart edits stay.
  const [sigLocal, setSigLocal] = useState<Record<string, Signal[]>>({});
  // One project, or all. The critical path is measured against the end of everything on the chart, so it only means
  // "this project's finish" when one project is shown.
  const [only, setOnly] = useState<number | null>(null);
  const shown = useMemo(() => (only == null ? data : { ...data, projects: data.projects.filter(p => p.slot === only) }), [data, only]);
  const base = useMemo(() => buildGantt(shown, plans, { flat: group !== 'proyek' }), [shown, plans, group]);
  useEffect(() => { if (only == null) { setCritical(false); setSlackOn(false); } }, [only]);
  // The selection shared with the Explorer: one project there = this project here; a PIC by name.
  const scopeRead = useRef(false);
  useEffect(() => {
    if (scopeRead.current || !(team ?? []).length && team !== null) return;
    scopeRead.current = true;
    const sc = readScope();
    if (!sc) return;
    if (sc.project.length === 1 && data.projects.some(p => p.slot === sc.project[0])) setOnly(sc.project[0]);
    const m = sc.pic.length === 1 ? (team ?? []).find(t => t.name.toLowerCase() === sc.pic[0].toLowerCase()) : undefined;
    if (m) setPicF(m.id);
  }, [team, data.projects]);
  useEffect(() => {
    if (!scopeRead.current) return;
    const sc = readScope();
    const pic = picF && picF !== 'none' ? (team ?? []).find(t => t.id === picF)?.name : undefined;
    writeScope({ project: only != null ? [only] : [], type: sc?.type ?? [], pic: pic ? [pic] : [], from: sc?.from ?? '', to: sc?.to ?? '' });
  }, [only, picF, team]);
  useEffect(() => { if (!deadlinesOn) setLockOn(false); }, [deadlinesOn]);
  // Each row carries its own baseline (task.baselines), so it survives every reload of the rows. Dates as Date objects:
  // a row handed back after an edit is not parsed again.
  const seeded = useMemo(() => {
    const by = new Map(base.baselines.map(b => [b.task_id, b]));
    return base.rows.map(r => {
      const row: GanttRow & { baselines?: unknown[] } = { ...r,
        ...(r.start_date ? { start_date: day(String(r.start_date)), end_date: day(String(r.end_date)) } : {}),
        ...(r.constraint_date ? { constraint_date: day(String(r.constraint_date)) } : {}) };
      const b = by.get(r.id);
      if (b) {
        row.baselines = [{ id: b.id, task_id: r.id, start_date: day(b.start_date), end_date: day(b.end_date) }];
        (row as Row).deadline = day(b.end_date);   // the deadline is the baseline's finish (end of that day)
      }
      return row;
    });
  }, [base]);
  const [tasks, setTasks] = useState<GanttRow[]>(seeded);
  const [links, setLinks] = useState<GanttLink[]>(base.links);
  useEffect(() => { setTasks(seeded); setLinks(base.links); forget({ tasks: seeded, links: base.links }); }, [seeded, base.links]);   // eslint-disable-line react-hooks/exhaustive-deps
  // the history: every change to the rows or links is a step, except the ones undo, redo and a reset make
  function forget(now: Snap) { Object.assign(hist.current, { past: [], future: [], last: now, at: 0, quietUntil: Date.now() + 600 }); setHistV(v => v + 1); }
  function step(from: Snap[], to: Snap[]) {
    const H = hist.current, snap = from.pop();
    if (!snap || !H.last) return;
    to.push(H.last);
    H.last = snap; H.quietUntil = Date.now() + 600; H.at = 0;
    setTasks(snap.tasks); setLinks(snap.links); setMsg(null); setHistV(v => v + 1);
  }
  useEffect(() => {
    const H = hist.current, now = { tasks, links };
    if (!H.last) { H.last = now; return; }
    if (H.last.tasks === tasks && H.last.links === links) return;
    if (Date.now() < H.quietUntil) { H.last = now; return; }      // the chart settling after an undo, redo or reset
    if (Date.now() - H.at > 400) { H.past.push(H.last); if (H.past.length > 60) H.past.shift(); H.future = []; setHistV(v => v + 1); }
    H.last = now; H.at = Date.now();
  }, [tasks, links]);
  const pending = useMemo(() => planDiff({ rows: seeded, links: base.links }, { rows: tasks, links }), [seeded, base.links, tasks, links]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  const zoom = useZoom(ref, ZOOM);
  // useUndoRedo's flags did not follow edits in this setup; read the undo stacks on every render instead (each edit
  // re-renders through batchSave).
  const [, bump] = useState(0);
  const gi = ref.current?.instance;
  // The levels run Hari … Tahun; the chart still opens on Minggu, as before.
  const zoomInit = useRef(false);
  useEffect(() => { if (!zoomInit.current && gi && zoom.currentLevel && zoom.currentLevel !== 'minggu') { zoomInit.current = true; zoom.setLevel('minggu'); } else if (gi) zoomInit.current = true; }, [gi, zoom.currentLevel]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Undo / redo of the unsaved steps, kept by Weave (owner 9 Dec: redo did nothing). The chart's own stacks cannot do it:
  // every change comes back into the chart as new rows, which the chart counts as a new action and so forgets its redo;
  // and the grid editors, the scissors and a dropped PIC never reached its stack. Here a step is the rows and links before
  // a change; changes within 400 ms are one step (a drag and the successors it pushes). Load, Batal and Simpan clear it.
  type Snap = { tasks: GanttRow[]; links: GanttLink[] };
  const hist = useRef<{ past: Snap[]; future: Snap[]; last: Snap | null; at: number; quietUntil: number }>({ past: [], future: [], last: null, at: 0, quietUntil: 0 });
  const [histV, setHistV] = useState(0);
  const undo = {
    canUndo: hist.current.past.length > 0, canRedo: hist.current.future.length > 0, v: histV,
    undo: () => step(hist.current.past, hist.current.future),
    redo: () => step(hist.current.future, hist.current.past),
  };
  const { isWorkTime } = useWorkTime(ref);
  const today = data.ref_date;
  const wpw = data.settings?.workdays_per_week ?? 5;
  const holidaySet = useMemo(() => new Set(holidays), [holidays]);
  const onlyProject = only == null ? null : data.projects.find(p => p.slot === only) ?? null;
  const onlyPlan = onlyProject?.project_id ? plans[onlyProject.project_id] : undefined;

  // Slack (total, working days) and the critical path from the engine, for the project shown.
  const [slack, setSlack] = useState<Map<string, number>>(new Map());
  useEffect(() => {
    const g = ref.current?.instance as unknown as { ext?: { autoScheduling?: { analyze: (o: unknown) => { analytics: { status: string; slack?: { task: string | number; total: number }[] } } } } } | undefined;
    if (!(critical || slackOn) || only == null || !g?.ext?.autoScheduling) { setSlack(new Map()); return; }
    const id = setTimeout(() => {
      try {
        const a = g.ext!.autoScheduling!.analyze({ analytics: { slack: true, criticalPath: true } });
        setSlack(new Map((a.analytics.slack ?? []).map(s => [String(s.task), Math.round(s.total * 10) / 10])));
      } catch { setSlack(new Map()); }
    }, 50);
    return () => clearTimeout(id);
  }, [critical, slackOn, tasks, links, only]);

  // The lanes. Tim: every Automation person (also the ones with nothing planned: free capacity), then names from the
  // Weave log that are not on the team, then "Belum ditugaskan". Each lane says how many types and how many hours are left.
  const members = team ?? [];
  const nameOf = useMemo(() => new Map(members.map(m => [m.id, m.name])), [members]);
  const colorOf = useMemo(() => new Map(members.map((m, i) => [m.id, LANE_COLORS[i % LANE_COLORS.length]])), [members]);
  // `owner` = the planned PICs for the load panel (DHTMLX reads it as the resource property; `assigned` stays ours).
  const view = useMemo<Row[]>(() => tasks.map(t => ({ ...t, lane: laneOf(t, members) || NO_LANE, tipe: t.slot ? `tipe${t.slot}` : NO_LANE,
    owner: [...(t.assigned ?? [])] })), [tasks, members]);

  // ── Person load (#10, #12): the planned hours of each PIC per working day, from the rows as they are now (unsaved
  // moves and PICs included), against hours/day.
  const hpd = data.settings?.hours_per_day ?? 8;
  // each row carries its PICs' shares (v26), so the load follows an unsaved split too
  // One plan task counts once: two workbook rows can point at the same Weave project (Montreal #1 and #2 are one project
  // in Weave), and the same plan would otherwise load its people twice.
  // A demo project (v25) copies a real plan and its people: it counts only when it is the project shown, else everyone
  // in it would be loaded twice.
  const demoIds = useMemo(() => new Set(data.projects.filter(p => p.demo && p.project_id).map(p => p.project_id!)), [data.projects]);
  const loads = useMemo<Loads>(() => personLoads(tasks.filter((t, i, all) => t.type === 'task' && t.task_id && t.assigned?.length && !t.unscheduled
      && t.start_date instanceof Date && t.end_date instanceof Date && all.findIndex(x => x.task_id === t.task_id) === i
      && (!demoIds.has(t.project_id ?? '') || all.every(x => x.type !== 'task' || demoIds.has(x.project_id ?? ''))))
    .map<LoadItem>(t => ({ id: String(t.id), project: t.project, text: t.text, start: isoDay(t.start_date)!, finish: lastDay(t.end_date)!,
      alloc: Number(t.alloc) || 0, people: t.assigned!.map(id => ({ id, share: t.shares?.[id] ?? null })), segments: t.segments })),
  wpw, holidaySet), [tasks, wpw, holidaySet, demoIds]);
  const bnecks = useMemo(() => bottlenecks(loads, hpd, today, wpw, holidaySet).filter(b => nameOf.has(b.person)), [loads, hpd, today, wpw, holidaySet, nameOf]);
  useEffect(() => { setBnFocus(f => (f != null && f >= bnecks.length ? null : f)); }, [bnecks.length]);
  const focusItems = useMemo(() => new Set(bnFocus != null ? bnecks[bnFocus]?.items ?? [] : []), [bnFocus, bnecks]);
  const labelOf = (id: string) => { const t = tasks.find(x => String(x.id) === id); return t ? `${t.project} · ${t.text.replace(/^\d+\.\s*/, '')}` : id; };
  const loadRef = useRef({ loads, hpd, wpw, holidays: holidaySet, today, zoom: '' });
  // A start or finish on a day Weave does not work (a holiday, a weekend): the date stays as planned (MS Project counts
  // every day; people sometimes start anyway) and the grid, the bar and the tooltip say so (owner 9 Dec 2026).
  const offRef = useRef({ wpw, holidays: holidaySet, names: holidayNames ?? {} });
  Object.assign(offRef.current, { wpw, holidays: holidaySet, names: holidayNames ?? {} });
  const offOf = (t: Row) => {
    if (t.unscheduled || t.$group_id || t.type === 'project') return { s: null, f: null };
    const O = offRef.current;
    return { s: offDayReason(isoDay(t.start_date), O.wpw, O.holidays, O.names), f: offDayReason(lastDay(t.end_date), O.wpw, O.holidays, O.names) };
  };
  const offMark = (why: string | null, what: string) => (why ? ` <span class="ph-off" title="${what} di hari tidak kerja: ${esc(why)}" aria-label="${what} di hari tidak kerja: ${esc(why)}">●</span>` : '');

  // ── Health (#13): signals per work type, the deadline status, an overloaded PIC; "Perlu aksi" keeps only those rows.
  const signalsByTask = useMemo(() => {
    const m = new Map<string, Signal[]>();
    for (const [pid, pg] of Object.entries(plans)) for (const sg of sigLocal[pid] ?? ((pg as { signals?: Signal[] } | undefined)?.signals ?? []))
      m.set(sg.task_id, [...(m.get(sg.task_id) ?? []), sg]);
    return m;
  }, [plans, sigLocal]);
  const overloaded = useMemo(() => new Set(bnecks.flatMap(b => b.items)), [bnecks]);
  const health = useMemo(() => {
    const m = new Map<string, { status: 'aman' | 'mepet' | 'lewat' | 'selesai' | null; days: number; signals: Signal[]; over: boolean }>();
    for (const t of view) {
      if (t.type !== 'task' || t.$group_id || t.$virtual) continue;
      // a type with no hours planned is not work to watch (as the progress line)
      const ds = t.unscheduled || !(Number(t.alloc) > 0) ? { status: null, days: 0 } : deadlineStatus({ start: isoDay(t.start_date), finish: lastDay(t.end_date),
        deadline: t.deadline ? lastDay(t.deadline) : null, progress: Number(t.progress) || 0, done: t.kind === 'done', today, wpw, holidays: holidaySet });
      m.set(String(t.id), { status: ds.status, days: ds.days, signals: t.task_id ? signalsByTask.get(t.task_id) ?? [] : [], over: overloaded.has(String(t.id)) });
    }
    return m;
  }, [view, wpw, holidaySet, signalsByTask, overloaded, today]);
  const actionSet = useMemo(() => {
    if (!actionOnly) return null;
    const out = new Set<string>();
    for (const t of view) {
      const h = health.get(String(t.id));
      if (h && (h.signals.length || h.over || h.status === 'lewat' || h.status === 'mepet')) { out.add(String(t.id)); if (t.parent) out.add(String(t.parent)); }
    }
    return out;
  }, [actionOnly, view, health]);
  const groupTasks = useMemo(() => {
    if (group === 'proyek') return false;
    const stat = (rows: Row[], unit = 'tipe') => {
      const left = rows.filter(r => r.kind !== 'done').reduce((a, r) => a + Math.max(0, (r.alloc ?? 0) - (r.actual ?? 0)), 0);
      return `${rows.length} ${unit}${left ? ` · ${Math.round(left)} h sisa` : ''}`;
    };
    if (group === 'tim') {
      const keys = [...members.map(m => m.id), ...[...new Set(view.map(r => r.lane!))].filter(k => k.startsWith('log:')).sort(), NO_LANE];
      const label = (k: string) => laneName(k, nameOf);
      return { relation_property: 'lane', group_id: 'key', group_text: 'label',
        groups: keys.map(k => ({ key: k, label: `${label(k)} — ${stat(view.filter(r => r.lane === k))}` })) };
    }
    if (group === 'tipe') {
      const slots = [...new Set(view.map(r => r.slot).filter((x): x is number => !!x))].sort((a, b) => a - b);
      const nameOfSlot = (n: number) => data.work_types.find(w => w.slot === n)?.name ?? view.find(r => r.slot === n)?.text.split(' · ').pop() ?? `Tipe ${n}`;
      return { relation_property: 'tipe', group_id: 'key', group_text: 'label',
        groups: slots.map(n => ({ key: `tipe${n}`, label: `${n}. ${nameOfSlot(n)} — ${stat(view.filter(r => r.slot === n), 'proyek')}` })) };
    }
    const keys = [...new Set(view.map(t => t.health))].sort();
    return { relation_property: 'health', group_id: 'key', group_text: 'label', groups: keys.map(k => ({ key: k, label: `${k} — ${stat(view.filter(r => r.health === k))}` })) };
  }, [group, view, members, nameOf, data.work_types]);
  const laneKeys = useMemo(() => new Map([...members.map(m => m.id), ...view.map(r => r.lane!)].map(k => [laneName(k, nameOf), k])), [members, view, nameOf]);
  const picText = (t: Row) => t.assigned?.length ? t.assigned.map(id => nameOf.get(id) ?? '?').join(', ') : t.pic ?? '';
  const shownSet = useMemo(() => shownIds(view, q, picF, nameOf), [view, q, picF, nameOf]);
  const filter = useMemo(() => (shownSet || actionSet
    ? (t: Row) => Boolean(t.$group_id || t.$virtual || ((!shownSet || shownSet.has(String(t.id))) && (!actionSet || actionSet.has(String(t.id))))) : null),
  [shownSet, actionSet]);
  const pcIndex = useMemo(() => new Map(members.map((m, i) => [m.id, i % LANE_COLORS.length])), [members]);

  // The load panel's grid: a person, their highest planned day from today, and how many days are over hours/day.
  const resColumns = useMemo(() => [
    { name: 'text', label: 'Orang', width: '*', min_width: 160, template: (r: { id: string; text: string }) =>
      `<span class="ph-lane"><span class="ph-av" style="background:${colorOfRef.current.get(String(r.id)) ?? '#64748b'}">${esc(initials(r.text))}</span><b>${esc(r.text)}</b></span>` },
    { name: 'peak', label: 'Puncak', align: 'right', width: 74, template: (r: { id: string }) => {
      const L = loadRef.current, p = peak(L.loads, String(r.id), L.today);
      return p ? `<span class="${p > L.hpd ? 'ph-rg-neg' : ''}">${nfL.format(p)} j</span>` : '<span class="ph-muted">–</span>';
    } },
    { name: 'over', label: 'Bentrok', align: 'right', width: 74, template: (r: { id: string }) => {
      const L = loadRef.current;
      const n = [...(L.loads.get(String(r.id)) ?? [])].filter(([d, c]) => d >= L.today && c.hours > L.hpd + 1e-9).length;
      return n ? `<span class="ph-rg-neg">${n} hari</span>` : '<span class="ph-muted">0</span>';
    } },
  ], []);   // eslint-disable-line react-hooks/exhaustive-deps
  const colorOfRef = useRef(colorOf);
  colorOfRef.current = colorOf;
  const layout = useMemo(() => buildLayout({ hours: hoursPanel, load: loadOn, resColumns }), [hoursPanel, loadOn, resColumns]);

  const columns = useMemo(() => [
    { name: 'text', label: 'Pekerjaan', tree: true, width: '*', min_width: 220, template: (t: Row) => {
      if (!t.$group_id && !t.$virtual) return t.type === 'project' && demoIds.has(t.project_id ?? '') ? `${esc(t.text)} <span class="ph-demo-tag" title="Proyek demo untuk mencoba Rencana; tidak tampil di TV">DEMO</span>` : esc(t.text);
      // A lane: avatar (Tim), name and its totals
      // The chart gives lane rows ids of its own: find the lane by its (unique) name.
      const [name, meta] = String(t.text).split(' — ');
      const k = laneKeys.get(name) ?? NO_LANE;
      const av = group === 'tim' ? `<span class="ph-av" style="background:${k === NO_LANE ? '#94a3b8' : colorOf.get(k) ?? '#64748b'}">${k === NO_LANE ? '–' : esc(initials(name))}</span>` : '';
      return `<span class="ph-lane">${av}<b>${esc(name)}</b>${meta ? `<span class="ph-lane-meta">${esc(meta)}</span>` : ''}</span>`;
    } },
    { name: 'pic', label: 'PIC', width: 84, template: (t: Row) => {
      if (t.$group_id || t.$virtual) return '';
      // Initials in each person's colour (owner 9 Dec: names took the column's width); the names on hover. Planned people
      // in full colour; without a plan, the last person who logged hours (Weave), muted.
      if (t.assigned?.length) {
        const shown = t.assigned.slice(0, 3), more = t.assigned.length - shown.length;
        return `<span class="ph-pics" title="${esc(picText(t))}" aria-label="PIC: ${esc(picText(t))}">${shown.map(id => {
          const n = nameOf.get(id) ?? '?';
          return `<span class="ph-av" style="background:${colorOf.get(id) ?? '#64748b'}">${esc(initials(n))}</span>`;
        }).join('')}${more > 0 ? `<span class="ph-av ph-av-more">+${more}</span>` : ''}</span>`;
      }
      return t.pic ? `<span class="ph-pics" title="Terakhir mencatat jam di Weave (${esc(t.pic)}); belum ditugaskan di plan" aria-label="Log Weave: ${esc(t.pic)}"><span class="ph-av ph-av-log">${esc(initials(t.pic))}</span></span>` : '';
    } },
    // Planners edit in the grid (owner 9 Dec): a click on Mulai or Selesai opens a date picker, Durasi and Jam a number.
    // The edit goes through the chart like a drag (successors follow, Simpan saves); see the editors below.
    { name: 'start_date', label: 'Mulai', align: 'center', width: 90, ...(canPlan ? { editor: { type: 'ph_start', map_to: 'auto' } } : {}),
      template: (t: Row) => (t.unscheduled || t.$group_id ? '' : fmtDate(isoDay(t.start_date)) + offMark(offOf(t).s, 'Mulai')) },
    { name: 'finish', label: 'Selesai', align: 'center', width: 90, ...(canPlan ? { editor: { type: 'ph_finish', map_to: 'auto' } } : {}),
      template: (t: Row) => (t.unscheduled || t.$group_id ? '' : fmtDate(lastDay(t.end_date)) + offMark(offOf(t).f, 'Selesai')) },
    { name: 'dur', label: 'Durasi', align: 'right', width: 64, ...(canPlan ? { editor: { type: 'ph_days', map_to: 'auto' } } : {}),
      template: (t: Row) => (t.unscheduled || t.$group_id || t.type === 'project' || t.duration == null ? '' : `${Math.round(Number(t.duration))} hr`) },
    { name: 'hours', label: 'Jam', align: 'right', width: 88, ...(canPlan ? { editor: { type: 'ph_hours', map_to: 'auto' } } : {}),
      template: (t: Row) => (t.type === 'task' && !t.$group_id && t.alloc != null ? `${Math.round(Number(t.actual) || 0)} / ${nfL.format(Number(t.alloc) || 0)} h` : t.hours ?? '') },
    ...(group === 'status' || actionOnly ? [{ name: 'health', label: 'Status', width: 178, template: (t: Row) => {
      const h = healthRef.current.get(String(t.id));
      if (!h) return '';
      const st = h.status === 'lewat' ? `<span class="ph-hi ph-hi-lewat" title="Tergelincir ${h.days} hari kerja: plan melewati finish baseline, atau perkiraan dari laju progress melewati plan finish">${h.days ? `+${h.days} hr` : 'lewat'}</span>`
        : h.status === 'mepet' ? `<span class="ph-hi ph-hi-mepet" title="Perkiraan dari laju progress: sisa ${h.days} hari kerja sebelum plan finish">mepet</span>`
        : h.status === 'aman' ? `<span class="ph-hi ph-hi-aman" title="Perkiraan dari laju progress: ${h.days} hari kerja sebelum plan finish">aman</span>`
        : h.status === 'selesai' ? '<span class="ph-hi ph-hi-aman">selesai</span>' : '';
      const sg = h.signals.map(x => `<span class="ph-sig ph-sig-${x.kind}" title="${esc(`${SIGNAL_LABEL[x.kind] ?? x.kind}${x.note ? `: ${x.note}` : ''}`)}">${esc((SIGNAL_LABEL[x.kind] ?? x.kind).split(' ')[0])}</span>`).join('');
      return `<span class="ph-his">${st}${h.over ? '<span class="ph-hi ph-hi-over" title="PIC-nya bentrok: rencana lebih dari jam kerja per hari">beban</span>' : ''}${sg}</span>`;
    } }] : []),
    ...(critical ? [{ name: 'slack', label: 'Slack', align: 'center', width: 56,
      // Negative slack: the saved dates do not keep a link (or a constraint); "Jadwalkan otomatis" fixes it.
      template: (t: Row) => {
        if (t.type === 'project' || t.$group_id || !slack.has(String(t.id))) return '';
        const v = slack.get(String(t.id))!;
        return v < 0 ? `<span class="ph-rg-neg" title="Tanggal ini melanggar link/constraint sebanyak ${-v} hari kerja">${v} hr</span>` : `${v} hr`;
      } }] : []),
  ], [critical, slack, group, colorOf, nameOf, laneKeys, actionOnly, canPlan, demoIds]);   // eslint-disable-line react-hooks/exhaustive-deps
  const healthRef = useRef(health);
  healthRef.current = health;

  // An explicit range from the earliest to the latest date of any bar or baseline, with a margin: the chart never has
  // to draw a date outside its scale (DHTMLX asserts "Invalid day index" then), and moved bars still fit.
  const range = useMemo(() => {
    const ds = [...base.rows.flatMap(r => [r.start_date, r.end_date]), ...base.baselines.flatMap(b => [b.start_date, b.end_date]), today]
      .filter((x): x is string => typeof x === 'string').sort();
    const at = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00`) + n * 864e5);
    const fin = base.rows.map(r => r.end_date).filter((x): x is string => typeof x === 'string').sort().pop() ?? today;
    return { start: at(ds[0], -14), end: at(ds[ds.length - 1], 90), finish: at(fin, 0) };
  }, [base, today]);

  const config = useMemo(() => ({
    date_format: '%Y-%m-%d',
    start_date: range.start,
    end_date: range.end,
    work_time: true,
    // Dates stay where the plan puts them, also on a weekend or holiday (MS Project's files count every day, and people
    // sometimes start anyway): no snapping on load or on a drop; the grid and the bar mark such a day instead.
    correct_work_time: false,
    duration_unit: 'day',
    columns,
    grid_width: 686 + (critical ? 50 : 0) + (group === 'status' || actionOnly ? 178 : 0),
    row_height: 38,
    bar_height: 20,
    open_tree_initially: true,
    readonly: !canPlan,
    drag_progress: false,
    drag_links: canPlan,
    // DHTMLX's engine, as MS Project: links push their successors, constraints hold, a bar moved by hand gets
    // "Mulai tidak sebelum" its new start, a finished type (progress 100%) never moves. Loading never reschedules:
    // it is Weave's saved plan. Gaps a planner left between linked types are kept.
    auto_scheduling: { enabled: true, apply_constraints: true, schedule_on_parse: false, gap_behavior: 'preserve' as const,
      use_progress: true, resolve_constraint_conflicts: 'keep' as const },
    highlight_critical_path: critical && only != null,
    project_end: range.finish,
    // Baseline as a thin bar under each bar, in the same row. A plain `true` drops the library's defaults (no bars drawn).
    baselines: baseline ? { datastore: 'baselines', render_mode: 'taskRow', dataprocessor_baselines: false, row_height: 16, bar_height: 6 } : false,
    show_unscheduled: true,
    show_tasks_outside_timescale: true,
    deadlines: deadlinesOn,   // the deadline flag of each row (task.deadline = the baseline's finish)
    // Always a layout, so switching the hours panel off restores the plain one: the wrapper re-initialises the same chart
    // when the layout's shape changes (zoom, layers and data stay).
    layout,
    // The load panel reads the planned PICs from `owner` directly (no assignment store: our `assigned` stays as it is).
    resource_property: 'owner',
    process_resource_assignments: false,
    resource_render_empty_cells: true,
    // The 8 work types are fixed: no delete button, no way to add rows.
    buttons_left: [],
    buttons_right: ['gantt_save_btn', 'gantt_cancel_btn'],
    lightbox: { sections: [
      { name: 'time', type: 'duration', map_to: 'auto' },
      { name: 'constraint', type: 'constraint' },
      // Who does the work type (v15): Automation people, saved with the plan.
      ...(members.length ? [{ name: 'people', type: 'checkbox', map_to: 'assigned', options: members.map(m => ({ key: m.id, label: m.name })) }] : []),
    ] },
  }), [columns, canPlan, critical, only, baseline, range, members, deadlinesOn, layout, group, actionOnly]);

  const templates = useMemo(() => ({
    task_class: (_s: Date, _e: Date, t: Row) => `ph-g-${t.$group_id ? 'project' : t.kind ?? 'none'}${t.source === 'mpp' && t.type !== 'project' ? ' ph-g-mpp' : ''}`
      + (colorBy === 'pic' && t.type === 'task' && !t.$group_id ? ` ph-pc ph-pc-${t.assigned?.length ? pcIndex.get(t.assigned[0]) ?? 'x' : 'x'}` : '')
      + (lockOn && t.deadline && t.task_id ? ' ph-rg-locked' : '')
      + (focusItems.has(String(t.id)) ? ' ph-rg-focus' : '')
      + (offOf(t).s ? ' ph-rg-off-s' : '') + (offOf(t).f ? ' ph-rg-off-f' : ''),
    grid_row_class: (_s: Date, _e: Date, t: Row) => (t.type === 'project' || t.$group_id ? 'ph-g-parent' : ''),
    timeline_cell_class: (_t: GanttRow, date: Date) => (isWorkTime({ date }) ? '' : 'ph-g-off'),
    // On the bar: who (in the Tim lanes the lane says who, so the project instead).
    task_text: (_s: Date, _e: Date, t: Row) => (labelPos === 'dalam' ? barLabel(t) : ''),
    rightside_text: (_s: Date, _e: Date, t: Row) => (labelPos === 'kanan' ? barLabel(t) : ''),
    leftside_text: (_s: Date, _e: Date, t: Row) => (labelPos === 'kiri' ? barLabel(t) : ''),
    lightbox_header: (_s: Date, _e: Date, t: GanttRow) => esc(t.text.startsWith(`${t.project} · `) ? t.text : `${t.project} · ${t.text}`),
    tooltip_text: (_s: Date, _e: Date, t: GanttRow) => t.type === 'project' ? `<b>${esc(t.text)}</b>` :
      `<b>${esc(t.text)}</b><br>${t.unscheduled ? 'Belum bertanggal' : `${fmtDate(isoDay(t.start_date))} – ${fmtDate(lastDay(t.end_date))}`}`
      + `<br>PIC: ${esc(picText(t as Row) || '–')}${(t as Row).assigned?.length ? '' : t.pic ? ' (log Weave)' : ''} · Jam ${esc(t.hours)} · progress ${Math.round((t.progress || 0) * 100)}% (Log Harian)`
      + ((t as Row).mpp ? `<br>Rapat MS Project: ${Math.round((t as Row).mpp!.pct * 100)}% per ${fmtDate((t as Row).mpp!.date)}${(t as Row).mpp!.prev != null ? ` (minggu lalu ${Math.round((t as Row).mpp!.prev! * 100)}%)` : ''}` : '')
      + `<br>Status: ${KIND_LABEL[t.kind] ?? ''}`
      + (t.source === 'plan' && t.constraint_type && !(t.anchor && t.constraint_type === 'snet' && isoDay(t.constraint_date) === t.anchor) && t.constraint_type !== 'asap'
        ? `<br>Constraint: ${CONSTRAINT_LABEL[t.constraint_type] ?? t.constraint_type} ${fmtDate(isoDay(t.constraint_date))}` : '')
      + ((t as Row).deadline && t.end_date instanceof Date
        ? `<br>Tenggat (finish baseline): ${fmtDate(lastDay((t as Row).deadline))}${+t.end_date > +(t as Row).deadline! ? ` · <b>lewat ${workdaysBetween(lastDay((t as Row).deadline)!, lastDay(t.end_date)!, wpw, holidaySet)} hari kerja</b>` : ''}` : '')
      + (() => { const o = offOf(t as Row); return [o.s && `Mulai di hari tidak kerja: ${esc(o.s)}`, o.f && `Selesai di hari tidak kerja: ${esc(o.f)}`].filter(Boolean).map(x => `<br><span class="ph-off">●</span> ${x}`).join(''); })()
      + `<br><span style="opacity:.7">${t.source === 'plan' ? 'Plan Weave' : 'Tanggal MS Project (upload terakhir)'}</span>`,
    // The load panel: bar = planned hours per working day in the cell (average), line = hours/day; red where a day in
    // the cell is over it. Read from loadRef, so a move or a new PIC shows on the next render.
    histogram_cell_allocated: (s: Date, e: Date, r: { id: string }) => histo(r, s, e).avg,
    histogram_cell_capacity: (s: Date, e: Date) => (histo(null, s, e).work ? loadRef.current.hpd : 0),
    histogram_cell_class: (s: Date, e: Date, r: { id: string }) => (histo(r, s, e).over ? 'ph-rg-over' : ''),
    histogram_cell_label: (s: Date, e: Date, r: { id: string }) => {
      const h = histo(r, s, e);
      if (!h.hours) return '';
      return ['kuartal', 'tahun'].includes(loadRef.current.zoom) ? '' : `<span title="${esc(h.title)}">${nfL.format(h.hours)}</span>`;
    },
  }), [isWorkTime, group, nameOf, colorBy, pcIndex, labelPos, lockOn, wpw, holidaySet, focusItems]);   // eslint-disable-line react-hooks/exhaustive-deps

  // One cell of the load panel: hours, the average per working day, whether a day is over, and what is behind it.
  function histo(r: { id: string } | null, s: Date, e: Date) {
    const L = loadRef.current, from = isoDay(s)!, to = isoDay(e)!;
    const work = capacity(from, to, L.wpw, L.holidays, 1);
    if (!r) return { work, hours: 0, avg: 0, over: false, title: '' };
    const c = cellLoad(L.loads, String(r.id), from, to);
    let over = false;
    for (const [d, x] of L.loads.get(String(r.id)) ?? []) if (d >= from && d < to && x.hours > L.hpd + 1e-9 && isWorkday(d, L.wpw, L.holidays)) { over = true; break; }
    return { work, hours: c.hours, avg: work ? c.hours / work : 0, over,
      title: `${nfL.format(c.hours)} j direncanakan dari ${nfL.format(work * L.hpd)} j: ${c.items.map(i => `${labelOf(i.id)} ${nfL.format(i.hours)} j`).join(', ')}` };
  }

  // On the bar: who (in the Tim lanes the lane says who, so the project instead).
  function barLabel(t: Row) { return t.type === 'project' || t.$group_id || t.$virtual ? '' : esc(group === 'tim' ? t.project : picText(t)); }

  Object.assign(loadRef.current, { loads, hpd, wpw, holidays: holidaySet, today, zoom: zoom.currentLevel });
  useEffect(() => { if (loadOn) (gi as unknown as GanttLayers | undefined)?.render(); }, [gi, loadOn, loads]);

  // Team planner (#11): drop a person's card on a planned work type's row → that person becomes one of its PICs.
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = wrapRef.current, g = gi as unknown as (GanttLayers & { locate: (e: Event) => string | null; isTaskExists: (id: unknown) => boolean; getTask: (id: unknown) => Row }) | undefined;
    if (!el || !g || !canPlan) return;
    let over: string | null = null;
    const mark = (id: string | null) => {
      if (id === over) return;
      el.querySelectorAll('.ph-rg-drop').forEach(n => n.classList.remove('ph-rg-drop'));
      over = id;
      if (id) el.querySelectorAll(`[data-task-id="${CSS.escape(id)}"]`).forEach(n => n.classList.add('ph-rg-drop'));
    };
    const target = (e: DragEvent) => {
      const id = g.locate(e);
      if (id == null || !g.isTaskExists(id)) return null;
      const t = g.getTask(id) as Row;
      return t.type === 'task' && t.task_id && !t.$group_id && !t.$virtual ? String(id) : null;
    };
    const onOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes('text/x-ph-person')) return;
      const id = target(e);
      mark(id);
      if (id) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
    };
    const onDrop = (e: DragEvent) => {
      const person = e.dataTransfer?.getData('text/x-ph-person');
      const id = target(e);
      mark(null);
      if (!person || !id) return;
      e.preventDefault();
      assignRef.current(id, person);   // the current rows, not the ones this listener was made with
    };
    const onLeave = (e: DragEvent) => { if (!el.contains(e.relatedTarget as Node)) mark(null); };
    el.addEventListener('dragover', onOver); el.addEventListener('drop', onDrop); el.addEventListener('dragleave', onLeave);
    return () => { el.removeEventListener('dragover', onOver); el.removeEventListener('drop', onDrop); el.removeEventListener('dragleave', onLeave); };
  }, [gi, canPlan]);   // eslint-disable-line react-hooks/exhaustive-deps
  function assignPic(rowId: string, person: string) {
    const t = tasks.find(x => String(x.id) === rowId);
    if (!t) return;
    const who = nameOf.get(person) ?? person;
    if (t.assigned?.includes(person)) { setMsg({ kind: 'error', text: `${who} sudah PIC ${t.project} · ${t.text}.` }); return; }
    const next = [...new Set([...(t.assigned ?? []), person])].sort();
    const fx = effortOn ? effortMove(t, next.length) : null;
    applyToChart(rowId, { assigned: next, ...(fx?.patch ?? {}) });
    setTimeout(() => setMsg({ kind: 'ok', text: `${who} → ${t.project} · ${t.text}${fx ? `: ${next.length} PIC, ${fx.days} hari kerja (dari ${fx.from}), selesai ${fmtDate(fx.finish)}` : ''}. Periksa beban, lalu Simpan.` }), 0);
  }
  // Effort-driven: the new finish of a type whose PIC count changes (start stays, each person keeps their pace).
  function effortMove(t: GanttRow, n: number) {
    const s = isoDay(t.start_date), f = lastDay(t.end_date);
    if (t.unscheduled || !s || !f) return null;
    const from = workDaysOf(s, f, t.segments, wpw, holidaySet).length;
    const days = effortDays(from, (t.assigned ?? []).length, n, Number(t.alloc) || 0, Number(t.alloc) || 0);
    if (days === from) return null;
    const r = withTotalDays(s, f, t.segments, days, wpw, holidaySet);
    return { days, from, finish: r.finish, patch: barPatch(t, r) };
  }
  // A row's new dates (and parts) as the chart wants them: Date objects, the exclusive end, the duration in working days.
  function barPatch(t: GanttRow, r: { start: string; finish: string; segs: { start: string; finish: string }[] }) {
    const st = day(r.start), end = day(new Date(Date.parse(`${r.finish}T00:00:00Z`) + 864e5).toISOString().slice(0, 10));
    const g = gi as unknown as { calculateDuration?: (o: { start_date: Date; end_date: Date }) => number } | undefined;
    return { start_date: st, end_date: end, segments: r.segs.length >= 2 ? r.segs : undefined,
      ...(g?.calculateDuration ? { duration: g.calculateDuration({ start_date: st, end_date: end }) } : {}) } as Partial<GanttRow>;
  }
  const assignRef = useRef(assignPic);
  assignRef.current = assignPic;
  async function signalCall(fn: 'ph_plan_signal_set' | 'ph_plan_signal_clear', args: Record<string, unknown>): Promise<string | null> {
    const { data: pg, error } = await supabase.rpc(fn, args);
    if (error) return error.message;
    const res = pg as PlanGet & { signals?: Signal[]; project?: { id: string } };
    const pid = res.project?.id ?? Object.keys(plans).find(k => (plans[k]?.tasks ?? []).some(x => x.task_id === (args.p_task as string)))
      ?? Object.keys(plans).find(k => [...(sigLocal[k] ?? (plans[k] as { signals?: Signal[] } | undefined)?.signals ?? [])].some(x => x.id === args.p_id));
    if (pid) setSigLocal(m => ({ ...m, [pid]: res.signals ?? [] }));
    return null;
  }
  // A change made outside the chart (a dropped PIC, a cut) goes in through the chart, as the editor's do: the engine
  // pushes the successors, it lands on the undo stack, and batchSave brings it into our rows.
  function applyToChart(rowId: string, patch: Partial<GanttRow>) {
    const g = gi as unknown as { isTaskExists: (id: unknown) => boolean; getTask: (id: unknown) => Record<string, unknown>; updateTask: (id: unknown) => void } | undefined;
    if (g?.isTaskExists(rowId)) {
      const t = g.getTask(rowId);
      Object.assign(t, patch);
      if (!('segments' in patch) || patch.segments === undefined) { if ('segments' in patch) delete t.segments; }
      g.updateTask(rowId);
      bump(n => n + 1);
    } else setTasks(ts => ts.map(x => (String(x.id) === rowId ? { ...x, ...patch } : x)));
  }
  // Scissors (#18): pause a planned type at a day for cutDays working days; its finish moves on by as much.
  function cutRow(rowId: string, at: string) {
    const t = tasks.find(x => String(x.id) === rowId);
    const s0 = t && isoDay(t.start_date), f0 = t && lastDay(t.end_date);
    if (!t || !s0 || !f0) return;
    const r = cutAt(s0, f0, t.segments, at, cutDays, wpw, holidaySet);
    if (!r) { setMsg({ kind: 'error', text: 'Klik di dalam bar, setelah hari pertamanya.' }); return; }
    applyToChart(rowId, barPatch(t, r));
    const next = (r.segs ?? []).map(x => x.start).filter(x => x >= at).sort()[0];
    if (next) setTimeout(() => cutFx.current?.(rowId, at, next), 40);
    setTimeout(() => setMsg({ kind: 'ok', text: `${t.project} · ${t.text}: dijeda ${cutDays} hari kerja mulai ${fmtDate(at)}; selesai ${fmtDate(f0)} → ${fmtDate(r.finish)}. Ubah atau hapus jedanya di editor (klik dua kali), lalu Simpan.` }), 0);
  }
  const cutRef = useRef(cutRow);
  cutRef.current = cutRow;
  // A split type dragged or resized in the chart: its parts follow (a move shifts them all, a resize trims/extends the
  // last one), so what is saved is what the chart shows.
  function refitSplits(prev: GanttRow[], next: GanttRow[]): GanttRow[] {
    const before = new Map(prev.map(r => [String(r.id), r]));
    return next.map(r => {
      const o = before.get(String(r.id));
      if (!o || !(o.segments?.length ?? 0) || !(o.start_date instanceof Date) || !(r.start_date instanceof Date)) return r;
      if (JSON.stringify(r.segments ?? []) !== JSON.stringify(o.segments)) return r;   // the change brought its own parts (a cut, the editor)
      const s0 = isoDay(o.start_date)!, f0 = lastDay(o.end_date)!, s1 = isoDay(r.start_date)!, f1 = lastDay(r.end_date)!;
      if (s0 === s1 && f0 === f1) return r;
      const fit = s0 !== s1 ? moveTo(s0, f0, o.segments!, s1, wpw, holidaySet) : resizeTo(s0, f0, o.segments!, f1, wpw, holidaySet);
      return { ...r, ...barPatch(r, fit) };
    });
  }
  // "Lihat" on a bottleneck: down to its first work type (its group opened), across to its first day; its types marked.
  function focusBottleneck(i: number | null) {
    setBnFocus(i);
    const b = i == null ? null : bnecks[i];
    if (b) showRow(b.items[0], b.start);
  }
  // One row on screen: the row in the middle of the chart, its date (else the bar's start) near the left.
  function showRow(id: string | undefined, at?: string) {
    if (!gi || !id) return;
    setTimeout(() => {
      if (!gi.isTaskExists(id)) return;
      try { gi.showTask(id); } catch { /* a row hidden by a filter */ }
      const t = gi.getTask(id) as Row;
      const x = at ? day(at) : t.start_date instanceof Date ? t.start_date : null;
      if (x) gi.scrollTo(Math.max(0, gi.posFromDate(x) - 160), null);
      const el = document.querySelector(`.ph-rg .gantt_row[data-task-id="${CSS.escape(id)}"]`);
      if (el) { el.classList.remove('ph-rg-flash'); void (el as HTMLElement).offsetWidth; el.classList.add('ph-rg-flash'); setTimeout(() => el.classList.remove('ph-rg-flash'), 1500); }
    }, 60);
  }

  // ── Layers drawn on the timeline (as DHTMLX's samples do): progress line, deadline overrun, slack bars, drag position.
  // They read `flags` when the chart draws, so a toggle only needs a render.
  const scrollX = useRef(0);
  const lockAt = useRef(0);   // when the deadline lock last stopped a drag: its message outlives the save that follows
  const flags = useRef({ prog: false, deadlines: false, lock: false, slack: false, slackMap: new Map<string, number>(), dragId: '', today: new Date(), cut: false, dragEnd: 0, cutDays: 5 });
  Object.assign(flags.current, { prog: progLine, deadlines: deadlinesOn, lock: lockOn, slack: slackOn, slackMap: slack, today: new Date(`${today}T00:00:00`), cut: cutOn && canPlan, cutDays });
  // the pause that just opened, played once from the cut line (set by the chart effect below)
  const cutFx = useRef<((rowId: string, at: string, until: string) => void) | null>(null);
  useEffect(() => {
    const g = gi as unknown as GanttLayers | undefined;
    if (!g) return;
    const bar = (t: Row) => t.type === 'task' && !t.$group_id && !t.$virtual && !t.unscheduled && t.start_date instanceof Date && t.end_date instanceof Date;
    // A new layout (the hours panel) clears the chart's task layers: they are added again on onGanttLayoutReady.
    let ids: string[] = [];
    const addLayers = () => {
    ids = [];
    // Progress line: down each row at today, bending left to where a late bar's progress has reached (right for one ahead).
    ids.push(g.addTaskLayer({ renderer: { render: (t: Row) => {
      const f = flags.current;
      if (!f.prog || !bar(t) || !(Number(t.alloc) > 0)) return false;   // a type with no hours planned is not work to measure
      const pos = g.getTaskPosition(t, t.start_date, t.end_date), h = pos.rowHeight || 38, x = g.posFromDate(f.today);
      const pd = t.kind === 'done' ? null : progressDate(t.start_date as Date, t.end_date as Date, t.progress, f.today);
      const bx = pd ? g.posFromDate(pd) : x;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('class', 'ph-rg-progline'); svg.setAttribute('width', '100%'); svg.setAttribute('height', String(h));
      svg.style.top = `${pos.top}px`;
      const pl = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      pl.setAttribute('points', `${x},0 ${bx},${h / 2} ${x},${h}`);
      pl.setAttribute('class', bx < x - 1 ? 'behind' : bx > x + 1 ? 'ahead' : '');
      svg.appendChild(pl);
      return svg;
    } }, topmost: true }));
    // Deadline overrun: the part of a bar after its deadline (the baseline's finish), shaded.
    ids.push(g.addTaskLayer((t: Row) => {
      if (!flags.current.deadlines || !bar(t) || !t.deadline || +t.deadline >= +(t.end_date as Date)) return false;
      const from = +(t.start_date as Date) > +t.deadline ? t.start_date as Date : t.deadline;
      const over = g.getTaskPosition(t, from, t.end_date), pad = Math.round(((over.rowHeight || 38) - over.height) / 2);
      const el = document.createElement('div');
      el.className = 'ph-rg-overrun';
      Object.assign(el.style, { left: `${over.left}px`, top: `${over.top + pad}px`, width: `${over.width}px`, height: `${over.height}px` });
      return el;
    }));
    // Slack: a dashed bar after each type, as long as it can slip without moving the project's finish.
    ids.push(g.addTaskLayer((t: Row) => {
      const f = flags.current, v = f.slackMap.get(String(t.id));
      if (!f.slack || !bar(t) || !v || v <= 0 || g.getState().drag_mode) return false;
      const endS = g.calculateEndDate(t.end_date, v);
      const pos = g.getTaskPosition(t, t.end_date, endS), pad = Math.floor(((pos.rowHeight || 38) - pos.height) / 2);
      if (pos.width < 4) return false;
      const el = document.createElement('div');
      el.className = 'ph-rg-slack';
      Object.assign(el.style, { left: `${pos.left}px`, top: `${pos.top + pad}px`, width: `${pos.width}px`, height: `${pos.height}px` });
      el.innerHTML = `<span>+${v} hr</span>`;
      return el;
    }));
    // A split type (#18): each pause drawn as a gap in its bar, the parts joined by a thin line.
    ids.push(g.addTaskLayer((t: Row) => {
      if (!bar(t) || !(t.segments && t.segments.length >= 2) || g.getState().drag_id === String(t.id)) return false;
      const el = document.createElement('div');
      el.className = 'ph-rg-pauses';
      for (const ps of pausesOf(t.segments)) {
        const pos = g.getTaskPosition(t, day(ps.start), day(new Date(Date.parse(`${ps.finish}T00:00:00Z`) + 864e5).toISOString().slice(0, 10)));
        const pad = Math.round(((pos.rowHeight || 38) - pos.height) / 2);
        const gap = document.createElement('div');
        gap.className = 'ph-rg-pause';
        Object.assign(gap.style, { left: `${pos.left}px`, top: `${pos.top + pad}px`, width: `${pos.width}px`, height: `${pos.height}px` });
        gap.title = `Jeda ${fmtDate(ps.start)} – ${fmtDate(ps.finish)}`;
        el.appendChild(gap);
      }
      return el;
    }, ));
    // While a bar is dragged: its row and its days across the whole chart are highlighted, with the dates.
    ids.push(g.addTaskLayer((t: Row) => {
      if (flags.current.dragId !== String(t.id) || !bar(t)) return false;
      const pos = g.getTaskPosition(t, t.start_date, t.end_date);
      const el = document.createElement('div');
      el.className = 'ph-rg-dragpos';
      el.innerHTML = `<div class="row" style="top:${pos.top}px;height:${pos.rowHeight || 38}px"></div>`
        + `<div class="band" style="left:${pos.left}px;width:${pos.width}px"></div>`
        + `<div class="lbl" style="left:${pos.left}px;top:${Math.max(0, pos.top - 22)}px">${fmtDate(isoDay(t.start_date))} – ${fmtDate(lastDay(t.end_date))}</div>`;
      return el;
    }));
    };
    addLayers();
    // Scissors, as DHTMLX's split-tasks demo: over a planned bar, a dashed cut line with marching dashes and a scissors
    // badge sits on the day a click would cut (with the pause it would make); after the click the pause opens from there.
    const host = () => g.$task_data as HTMLElement | undefined;
    let prev: HTMLDivElement | null = null;
    const hidePrev = () => { if (prev) prev.style.display = 'none'; };
    const onMove = (ev: MouseEvent) => {
      const f = flags.current, H = host(), el = (ev.target as Element | null)?.closest?.('.gantt_task_line') as HTMLElement | null;
      if (!f.cut || f.dragId || !H || !el) return hidePrev();
      const id = el.getAttribute('data-task-id') ?? el.getAttribute('task_id');
      if (!id || !g.isTaskExists(id)) return hidePrev();
      const t = g.getTask(id) as Row;
      if (t.type !== 'task' || !t.task_id || t.source !== 'plan' || !(t.start_date instanceof Date) || !(t.end_date instanceof Date)) return hidePrev();
      const p0 = g.dateFromPos(g.utils.dom.getRelativeEventPosition(ev, H).x), d = new Date(p0.getFullYear(), p0.getMonth(), p0.getDate()), at = isoDay(d)!;
      const O = offRef.current, days = workDaysOf(isoDay(t.start_date)!, lastDay(t.end_date)!, t.segments, O.wpw, O.holidays);
      if (days.length < 2 || at <= days[0] || at > days[days.length - 1]) return hidePrev();
      const pos = g.getTaskPosition(t, t.start_date, t.end_date), pad = Math.floor(((pos.rowHeight || 38) - pos.height) / 2);   // top = the row's
      if (!prev || prev.parentElement !== H) {
        prev?.remove();
        prev = document.createElement('div');
        prev.className = 'ph-cut-prev';
        prev.setAttribute('aria-hidden', 'true');
        prev.innerHTML = '<i class="ln"></i><b class="ic"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/></svg></b><span class="lb"></span>';
        H.appendChild(prev);
      }
      prev.style.display = 'block';
      prev.style.transform = `translate(${Math.round(g.posFromDate(d))}px, ${Math.round(pos.top + pad) - 7}px)`;
      prev.style.height = `${Math.round(pos.height) + 14}px`;
      prev.querySelector('.lb')!.textContent = `jeda ${f.cutDays} hr · ${fmtDate(at)}`;
    };
    const wrap = wrapRef.current;
    wrap?.addEventListener('mousemove', onMove);
    wrap?.addEventListener('mouseleave', hidePrev);
    cutFx.current = (rowId, at, until) => {
      hidePrev();
      const H = host();
      if (!H || !g.isTaskExists(rowId) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const t = g.getTask(rowId) as Row, pos = g.getTaskPosition(t, day(at), day(until)), pad = Math.floor(((pos.rowHeight || 38) - pos.height) / 2);
      const gap = document.createElement('div');
      gap.className = 'ph-cut-open';
      gap.setAttribute('aria-hidden', 'true');
      Object.assign(gap.style, { left: `${pos.left}px`, top: `${pos.top + pad - 3}px`, width: `${Math.max(2, pos.width)}px`, height: `${pos.height + 6}px` });
      H.appendChild(gap);
      const ease = 'cubic-bezier(0.23, 1, 0.32, 1)';
      gap.animate([{ transform: 'scaleX(0)', opacity: 1 }, { transform: 'scaleX(1)', opacity: 1 }], { duration: 420, easing: ease, fill: 'forwards' })
        .finished.then(() => gap.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 700, delay: 500, easing: ease, fill: 'forwards' }).finished)
        .finally(() => gap.remove());
      // the work after the cut slides to its new place
      const el = H.querySelector(`.gantt_task_line[data-task-id="${CSS.escape(rowId)}"]`) as HTMLElement | null;
      el?.animate([{ clipPath: `inset(0 0 0 ${Math.max(0, pos.left - (g.getTaskPosition(t, t.start_date, t.end_date).left))}px)`, opacity: 0.6 }, { clipPath: 'inset(0 0 0 0)', opacity: 1 }], { duration: 420, easing: ease });
    };
    const evs = [
      g.attachEvent('onBeforeTaskDrag', (id: unknown) => { flags.current.dragId = String(id); return true; }),
      // Deadline lock (when on): a planned bar cannot be dragged past its deadline; it stops there.
      g.attachEvent('onTaskDrag', (_id: unknown, mode: unknown, task: unknown, original: unknown) => {
        const t = task as Row & { start_date: Date; end_date: Date; duration: number }, o = original as { start_date: Date; end_date: Date };
        if (!flags.current.lock || !t.deadline || !t.task_id) return;
        const dl = t.deadline;
        if (+o.start_date < +dl && +dl < +t.end_date) {
          t.end_date = new Date(dl);
          if (mode === 'move') t.start_date = g.calculateEndDate(t.end_date, -t.duration);
          lockAt.current = Date.now();
          setMsg({ kind: 'error', text: `${t.project} · ${t.text}: terkunci di tenggatnya (${fmtDate(lastDay(dl))}).` });
        }
      }),
      g.attachEvent('onAfterTaskDrag', () => { flags.current.dragId = ''; flags.current.dragEnd = Date.now(); setTimeout(() => g.render(), 0); return true; }),
      // Scissors: a click on a planned bar cuts it there (not the click that ends a drag).
      g.attachEvent('onTaskClick', (id: unknown, e: unknown) => {
        const f = flags.current, ev = e as MouseEvent & { target: Element };
        if (!f.cut || Date.now() - f.dragEnd < 300) return true;
        if (!ev.target?.closest?.('.gantt_task_line')) return true;
        const t = g.isTaskExists(id) ? g.getTask(id) as Row : null;
        if (!t || t.type !== 'task' || !t.task_id || t.source !== 'plan') return true;
        const x = g.utils.dom.getRelativeEventPosition(ev, g.$task_data).x;
        cutRef.current(String(id), isoDay(g.dateFromPos(x))!);
        return false;
      }),
      // A new layout (hours panel, load panel) starts at the chart's first date: keep the place the planner was looking at.
      g.attachEvent('onGanttScroll', (left: unknown) => { scrollX.current = Number(left) || 0; return true; }),
      g.attachEvent('onGanttLayoutReady', () => { addLayers(); const x = scrollX.current; setTimeout(() => g.scrollTo(x, null), 0); return true; }),
    ];
    return () => {
      ids.forEach(id => g.removeTaskLayer(id)); evs.forEach(e => g.detachEvent(e));
      wrap?.removeEventListener('mousemove', onMove); wrap?.removeEventListener('mouseleave', hidePrev); prev?.remove(); cutFx.current = null;
    };
  }, [gi]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (pane !== 'gantt' || !gi) return;
    // hidden, the chart measured nothing and drew no bars: size it, draw it, and go to today again
    const id = setTimeout(() => { const g = gi as unknown as { setSizes?: () => void; render: () => void }; g.setSizes?.(); g.render(); goToday(); }, 30);
    return () => clearTimeout(id);
  }, [pane, gi]);
  // Templates (colour, labels, lock look) and layers only show after a render.
  useEffect(() => { (gi as unknown as GanttLayers | undefined)?.render(); }, [gi, progLine, deadlinesOn, slackOn, slack, lockOn, colorBy, labelPos, focusItems, health]);

  // Zoom to fit: the finest level at which the shown work fits the timeline, scrolled to its start.
  const skipToday = useRef(false);
  function fit() {
    const g = gi;
    const vis = view.filter(r => r.type === 'task' && r.start_date && r.end_date && (!shownSet || shownSet.has(String(r.id))));
    if (!g || !vis.length) return;
    const s = vis.map(r => isoDay(r.start_date)!).sort()[0], e = vis.map(r => lastDay(r.end_date)!).sort().pop()!;
    const width = document.querySelector('.ph-rg .gantt_task')?.clientWidth ?? 900;
    skipToday.current = true;
    zoom.setLevel(fitLevel(s, e, width - 40));
    setTimeout(() => g.scrollTo(Math.max(0, g.posFromDate(day(s)) - 20), null), 150);
  }

  const calendars = useMemo(() => [{
    id: 'global',
    worktime: { hours: ['0:00-24:00'], days: { weekdays: [0, 1, 1, 1, 1, 1, wpw >= 6 ? 1 : 0], dates: Object.fromEntries(holidays.map(d => [d, false])) } },
  }], [wpw, holidays]);
  const resources = useMemo(() => members.map(m => ({ id: m.id, text: m.name })), [members]);
  const markers = useMemo(() => [{ id: 'today', start_date: new Date(`${today}T00:00:00`), text: 'Hari ini', css: 'ph-g-today' }], [today]);

  // Links only between planned work types of the same project; Indonesian labels for the lightbox.
  useEffect(() => {
    const g = ref.current?.instance as unknown as { attachEvent: (n: string, f: (...a: unknown[]) => unknown) => string; detachEvent: (id: string) => void;
      isTaskExists: (id: unknown) => boolean; getTask: (id: unknown) => Row; locale: { labels: Record<string, string> } } | undefined;
    if (!g) return;
    Object.assign(g.locale.labels, { section_time: 'Tanggal', section_constraint: 'Constraint', section_people: 'PIC', constraint_type: 'Jenis', constraint_date: 'Tanggal constraint',
      asap: CONSTRAINT_LABEL.asap, alap: CONSTRAINT_LABEL.alap, snet: CONSTRAINT_LABEL.snet, snlt: CONSTRAINT_LABEL.snlt,
      fnet: CONSTRAINT_LABEL.fnet, fnlt: CONSTRAINT_LABEL.fnlt, mso: CONSTRAINT_LABEL.mso, mfo: CONSTRAINT_LABEL.mfo });
    const ev = g.attachEvent('onBeforeLinkAdd', (_id: unknown, l: unknown) => {
      const link = l as { source: string; target: string };
      if (!g.isTaskExists(link.source) || !g.isTaskExists(link.target)) return false;
      const s = g.getTask(link.source), t = g.getTask(link.target);
      if (!s.task_id || !t.task_id || s.project_id !== t.project_id) {
        setMsg({ kind: 'error', text: 'Link hanya antar tipe pekerjaan yang punya plan Weave, di proyek yang sama.' });
        return false;
      }
      return true;
    });
    const noDelete = g.attachEvent('onBeforeTaskDelete', () => false);
    return () => { g.detachEvent(ev); g.detachEvent(noDelete); };
  }, [gi]);

  // The grid's editors (owner 9 Dec: "edit with a click on Mulai or Selesai, a date picker; also Jam and the duration").
  // Mulai moves the type and keeps its length; Selesai and Durasi change the length; Jam = the hours allocated. Only a
  // planned, unfinished work type (a finished one never moves; a split type's length comes from its parts).
  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const g = ref.current?.instance as any;
    if (!g?.config || !canPlan) return;
    const at = (v: string) => new Date(`${v}T00:00:00`);
    const input = (node: HTMLElement) => node.querySelector('input') as HTMLInputElement;
    const field = (kind: 'date' | 'number', label: string, step = '1') => ({
      show: (_id: unknown, _c: unknown, _cfg: unknown, ph: HTMLElement) => {
        ph.innerHTML = kind === 'date' ? `<input type="date" class="ph-ie" aria-label="${label}">`
          : `<input type="number" class="ph-ie" min="0" step="${step}" inputmode="decimal" aria-label="${label}">`;
      },
      hide: () => {},
      focus: (node: HTMLElement) => { const i = input(node); i.focus(); if (kind === 'date') { try { i.showPicker?.(); } catch { /* not allowed without a click */ } } else i.select(); },
      get_value: (_id: unknown, _c: unknown, node: HTMLElement) => input(node).value,
    });
    const edit = (id: string, fn: (t: Row) => void) => { const t = g.getTask(id) as Row; fn(t); g.updateTask(id); };
    Object.assign(g.config.editor_types, {
      ph_start: { ...field('date', 'Tanggal mulai'),
        set_value: (_v: unknown, id: string, _c: unknown, node: HTMLElement) => { input(node).value = isoDay(g.getTask(id).start_date) ?? ''; },
        is_changed: (v: string, id: string) => v !== isoDay(g.getTask(id).start_date),
        is_valid: (v: string) => /^\d{4}-\d\d-\d\d$/.test(v),
        save: (id: string, _c: unknown, node: HTMLElement) => edit(id, t => {
          const s = at(input(node).value);
          t.start_date = s; t.end_date = g.calculateEndDate({ start_date: s, duration: t.duration, task: t });
        }) },
      ph_finish: { ...field('date', 'Tanggal selesai'),
        set_value: (_v: unknown, id: string, _c: unknown, node: HTMLElement) => { input(node).value = lastDay(g.getTask(id).end_date) ?? ''; },
        is_changed: (v: string, id: string) => v !== lastDay(g.getTask(id).end_date),
        is_valid: (v: string, id: string) => /^\d{4}-\d\d-\d\d$/.test(v) && v >= (isoDay(g.getTask(id).start_date) ?? ''),
        save: (id: string, _c: unknown, node: HTMLElement) => edit(id, t => {
          const e = new Date(at(input(node).value).getTime() + 864e5);   // the chart's end is exclusive
          t.end_date = e; t.duration = Math.max(1, g.calculateDuration({ start_date: t.start_date, end_date: e, task: t }));
        }) },
      ph_days: { ...field('number', 'Durasi (hari kerja)'),
        set_value: (_v: unknown, id: string, _c: unknown, node: HTMLElement) => { input(node).value = String(Math.round(Number(g.getTask(id).duration) || 0)); },
        is_changed: (v: string, id: string) => Number(v) !== Math.round(Number(g.getTask(id).duration) || 0),
        is_valid: (v: string) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 2000,
        save: (id: string, _c: unknown, node: HTMLElement) => edit(id, t => {
          t.duration = Number(input(node).value);
          t.end_date = g.calculateEndDate({ start_date: t.start_date, duration: t.duration, task: t });
        }) },
      ph_hours: { ...field('number', 'Jam dialokasikan', '0.5'),
        set_value: (_v: unknown, id: string, _c: unknown, node: HTMLElement) => { input(node).value = String(Number(g.getTask(id).alloc) || 0); },
        is_changed: (v: string, id: string) => Number(v) !== (Number(g.getTask(id).alloc) || 0),
        is_valid: (v: string) => v.trim() !== '' && Number(v) >= 0 && Number(v) <= 100000,
        save: (id: string, _c: unknown, node: HTMLElement) => edit(id, t => { t.alloc = Math.round(Number(input(node).value) * 10) / 10; }) },
    });
    const ie = g.ext?.inlineEditors;
    if (!ie) return;
    const ev = ie.attachEvent('onBeforeEditStart', (st: { id: string; columnName: string }) => {
      if (!g.isTaskExists(st.id)) return false;
      const t = g.getTask(st.id) as Row;
      if (t.$group_id || t.$virtual || t.type !== 'task' || !t.task_id) return false;           // only a planned work type
      if (st.columnName === 'hours') return true;
      if (t.unscheduled || t.kind === 'done') return false;                                   // a finished type stays put
      if (st.columnName === 'dur' && (t.segments?.length ?? 0) >= 2) {
        setMsg({ kind: 'error', text: 'Tipe ini dibagi (ada jeda): ubah lamanya lewat editor tugas (klik dua kali).' });
        return false;
      }
      return true;
    });
    return () => { ie.detachEvent(ev); };
  }, [gi, canPlan]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll the chart (not the page) so today sits a little in from the left.
  const goToday = () => {
    const g = ref.current?.instance;
    if (!g) return;
    g.scrollTo(Math.max(0, g.posFromDate(new Date(`${today}T00:00:00`)) - 120), null);
  };
  useEffect(() => {
    if (skipToday.current) { skipToday.current = false; return; }
    const id = setTimeout(goToday, 300); return () => clearTimeout(id);
  }, [group, only, zoom.currentLevel]);   // eslint-disable-line react-hooks/exhaustive-deps

  const reset = () => { setTasks(seeded); setLinks(base.links); setMsg(null); forget({ tasks: seeded, links: base.links }); };
  async function save() {
    setBusy(true); setMsg(null);
    const done: string[] = [], failed: string[] = [];
    for (const pc of pending) {
      const version = plans[pc.project_id]?.plan?.version;
      const { error } = await supabase.rpc('ph_plan_apply', { p_project: pc.project_id, p_version: version,
        p_changes: { tasks: pc.tasks, links: pc.links } });
      if (error) failed.push(`${pc.project}: ${error.message}`); else done.push(pc.project);
    }
    await onSaved();
    setBusy(false);
    setMsg(failed.length ? { kind: 'error', text: failed.join(' · ') } : { kind: 'ok', text: `Tersimpan: ${done.join(', ')}.` });
  }
  async function call(fn: 'ph_plan_undo' | 'ph_plan_baseline_take' | 'ph_demo_reset', okText: string) {
    if (!onlyProject?.project_id || !onlyPlan?.plan) return;
    setBusy(true); setMsg(null);
    const { error } = await supabase.rpc(fn, fn === 'ph_demo_reset' ? { p_project: onlyProject.project_id }
      : { p_project: onlyProject.project_id, p_version: onlyPlan.plan.version });
    await onSaved();
    setBusy(false);
    setMsg(error ? { kind: 'error', text: error.message } : { kind: 'ok', text: okText });
  }
  // Schedule the whole chart again from its links, constraints and calendar (DHTMLX solve). Moves show as unsaved
  // changes with the usual preview; nothing is saved until Simpan.
  function solve() {
    const g = ref.current?.instance as unknown as { ext?: { autoScheduling?: { solve: () => { updates: unknown[]; conflicts: unknown[]; cycles: unknown[] } | null } } } | undefined;
    const r = g?.ext?.autoScheduling?.solve();
    if (!r) return;
    const moved = r.updates.filter(u => /t\d+$/.test(String((u as { id: unknown }).id))).length;   // work types, not project rows
    // After the chart's own change handler (which clears the message) has run.
    setTimeout(() => setMsg(r.cycles.length ? { kind: 'error', text: 'Ada link yang membentuk lingkaran; tidak bisa dijadwalkan.' }
      : { kind: 'ok', text: moved ? `${moved} tipe dijadwalkan ulang mengikuti link, constraint dan kalender${r.conflicts.length ? ` · ${r.conflicts.length} konflik constraint (constraint dipertahankan)` : ''}. Periksa, lalu Simpan.` : 'Plan sudah sesuai link, constraint dan kalender; tidak ada yang bergeser.' }), 400);
    bump(n => n + 1);
  }
  const lastEdit = (onlyPlan?.changes ?? []).find(c => c.reason === 'edit' || c.reason === 'undo');
  const layers = [critical && only != null, slackOn && only != null, progLine, deadlinesOn, lockOn, colorBy === 'pic', hoursPanel, loadOn, curveOn && only != null].filter(Boolean).length;
  const tools = [actionOnly, cutOn].filter(Boolean).length;
  const canUndoSaved = !!lastEdit && lastEdit.reason === 'edit';

  return (
    <div className="ph-rg-wrap">
      {/* 1. What is shown (owner 8 Dec: one selection, the same as the Explorer's): the view, the project, the PIC, a search */}
      <div className="ph-scope ph-rg-scope" role="toolbar" aria-label="Pilihan">
        <span className="ph-rg-seg" role="tablist" aria-label="Tampilan">
          {([['gantt', 'Gantt'], ['avail', 'Ketersediaan'], ['pert', 'PERT']] as const).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={pane === k} className="ph-chip" aria-pressed={pane === k} onClick={() => setPane(k)}>{l}</button>
          ))}
        </span>
        <Menu label="Proyek" value={onlyProject ? onlyProject.name : pane === 'pert' ? 'pilih satu' : 'Semua'} active={only != null}>
          <Choices multi={false} search items={data.projects.map(p => ({ value: p.slot, label: p.name, hint: p.code ?? undefined }))}
            chosen={only != null ? [only] : []} onChange={v => { if (!pending.length) setOnly(v[0] ?? null); }} />
          {pending.length > 0 && <p className="ph-menu-note">Simpan atau batalkan perubahan dulu.</p>}
        </Menu>
        <Menu label="PIC" value={picF ? (picF === 'none' ? 'Belum ditugaskan' : nameOf.get(picF) ?? '?') : 'Semua'} active={Boolean(picF)}>
          <Choices multi={false} search items={[...members.map(m => ({ value: m.id, label: m.name })), { value: 'none', label: 'Belum ditugaskan' }]}
            chosen={picF ? [picF] : []} onChange={v => setPicF(v[0] ?? '')} />
        </Menu>
        <label className="ph-rg-search"><Search size={14} aria-hidden="true" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Cari tugas, proyek atau PIC" aria-label="Cari tugas" /></label>
      </div>
      {/* 2. The chart: zoom, grouping, layers and tools in menus; saving on the right */}
      {pane === 'gantt' && (
        <div className="ph-rg-bar" role="toolbar" aria-label="Gantt">
          <Menu label="Zoom" value={ZOOM.find(z => z.name === zoom.currentLevel)?.label}>
            <Choices multi={false} clear={false} items={ZOOM.map(z => ({ value: z.name, label: z.label ?? z.name }))} chosen={zoom.currentLevel ? [zoom.currentLevel] : []}
              onChange={v => { if (v[0]) zoom.setLevel(v[0]); }} />
            <div className="row"><button className="ph-chip" onClick={fit} title="Pilih zoom yang memuat semua pekerjaan yang tampil"><Maximize2 size={13} />Pas</button></div>
          </Menu>
          <button className="ph-chip" onClick={goToday}>Hari ini</button>
          <Menu label="Kelompok" value={GROUP_LABEL[group]}>
            <Choices multi={false} clear={false} items={(['proyek', 'tim', 'tipe', 'status'] as Group[]).map(g => ({ value: g, label: GROUP_LABEL[g],
              hint: g === 'tim' ? 'satu lajur per orang' : g === 'tipe' ? 'lintas proyek' : g === 'status' ? 'dengan kolom status' : undefined }))}
              chosen={[group]} onChange={v => { if (v[0] && !pending.length) setGroup(v[0]); }} />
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
              onChange={v => { if (v[0]) setLabelPos(v[0]); }} />
            <h4>Panel</h4>
            <Switch on={hoursPanel} disabled={pending.length > 0} onChange={setHoursPanel} label="Panel jam" hint="kanan: alokasi, tercatat, sisa, %" />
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
              <button className="ph-iconbtn" onClick={undo.undo} disabled={!undo.canUndo} aria-label="Batalkan langkah" title="Batalkan langkah (belum disimpan)"><Undo2 size={15} /></button>
              <button className="ph-iconbtn" onClick={undo.redo} disabled={!undo.canRedo} aria-label="Ulangi langkah" title="Ulangi langkah"><Redo2 size={15} /></button>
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
      {pane === 'avail' && <Availability members={members} colorOf={colorOf} loads={loads} hpd={hpd} wpw={wpw} holidays={holidaySet} today={today} labelOf={labelOf} />}
      {pane === 'pert' && (only == null ? <p className="ph-note">Pilih satu proyek untuk melihat PERT-nya.</p> : (
        <Pert projectName={onlyProject?.name ?? ''} wpw={wpw} holidays={holidaySet}
          nodes={tasks.filter(t => t.type === 'task' && !t.unscheduled && t.start_date && t.end_date).map(t => ({ id: String(t.id), text: t.text.replace(/^\d+\.\s*/, ''),
            start: isoDay(t.start_date)!, finish: lastDay(t.end_date)!, segments: t.segments, pic: picText(t as Row), kind: t.kind, planned: t.source === 'plan' }))}
          links={links} onOpen={id => (gi as unknown as { showLightbox?: (id: string) => void } | undefined)?.showLightbox?.(id)} />
      ))}
      {pane === 'gantt' && loadOn && <LoadBar members={members} colorOf={colorOf} loads={loads} hpd={hpd} today={today} canPlan={canPlan}
        bottlenecks={bnecks} focus={bnFocus} onFocus={focusBottleneck} onShow={id => showRow(id, bnFocus != null ? bnecks[bnFocus]?.start : undefined)} labelOf={labelOf} />}
      <div className={`ph-rg${loadOn ? ' ph-rg-tall' : ''}${cutOn && canPlan ? ' ph-rg-cut' : ''}${canPlan ? ' ph-rg-edit' : ''}`} ref={wrapRef} hidden={pane !== 'gantt'}>
        <ReactGantt
          ref={ref}
          filter={filter}
          tasks={view}
          links={links}
          markers={markers}
          calendars={calendars}
          config={config}
          templates={templates}
          groupTasks={groupTasks}
          resources={resources}
          customLightbox={<TaskEditor members={members} colorOf={colorOf} loads={loads} hpd={hpd} wpw={wpw} holidays={holidaySet}
            canPlan={canPlan} effortOn={effortOn} signals={[]} onSignalSet={(id, k, n) => signalCall('ph_plan_signal_set', { p_task: id, p_kind: k, p_note: n })}
            onSignalClear={id => signalCall('ph_plan_signal_clear', { p_id: id })} signalsOf={(tid: string) => signalsByTask.get(tid) ?? []} />}
          locale="id"
          theme={dark ? 'dark' : 'terrace'}
          plugins={{ auto_scheduling: true, critical_path: true, marker: true, tooltip: true, undo: true, grouping: true }}
          data={{
            batchSave: (changes: BatchChanges) => {
              if (changes.tasks?.length) setTasks(t => refitSplits(t, merge(t, changes.tasks as never)));
              if (changes.links?.length) setLinks(l => merge(l, changes.links as never));
              if (Date.now() - lockAt.current > 2000) setMsg(null);
            },
          }}
        />
      </div>
      {pane === 'gantt' && curveOn && onlyProject?.project_id && (
        <SCurve projectId={onlyProject.project_id} projectName={onlyProject.name} wpw={wpw} holidays={holidaySet} today={today}
          // the chart shows only this project now: its rows, planned or with MS Project dates
          items={tasks.filter(t => t.type === 'task' && !t.unscheduled && t.start_date && t.end_date)
            .map(t => ({ start: isoDay(t.start_date)!, finish: lastDay(t.end_date)!, alloc: Number(t.alloc) || 0, segments: t.segments }))} />
      )}
      <div className="ph-rg-legend" hidden={pane !== 'gantt'}>
        <span><i className="ph-g-run" />berjalan</span><span><i className="ph-g-next" />akan mulai</span>
        <span><i className="ph-g-late" />lewat plan finish, belum selesai</span><span><i className="ph-g-done" />selesai</span>
        <span><i className="ph-g-mpp-key" />garis putus: tanggal MS Project (belum ada plan Weave)</span>
        <span><i className="ph-g-base-key" />baseline</span>
        {deadlinesOn && <span><i className="ph-rg-overrun-key" />lewat tenggat (finish baseline)</span>}
        {progLine && <span><i className="ph-rg-progline-key" />garis progress: belok kiri = tertinggal</span>}
        {slackOn && only != null && <span><i className="ph-rg-slack-key" />slack</span>}
        {tasks.some(t => (t.segments?.length ?? 0) >= 2) && <span><i className="ph-rg-pause-key" />jeda (tipe dibagi)</span>}
        {loadOn && <span><i className="ph-rg-over-key" />beban orang: merah = hari dengan rencana lebih dari {nfL.format(hpd)} j</span>}
        {canPlan && <span className="ph-muted">Geser bar atau tarik link: tipe berikutnya ikut bergeser. Klik dua kali untuk tanggal, jam, PIC, constraint dan sinyal.</span>}
      </div>
    </div>
  );
}

const nfL = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
// The chart methods the layers and the drag guard use (the wrapper's instance type does not list them all).
type GanttLayers = {
  addTaskLayer: (f: unknown) => string; removeTaskLayer: (id: string) => void; render: () => void;
  attachEvent: (n: string, f: (...a: unknown[]) => unknown) => string; detachEvent: (id: string) => void;
  getTaskPosition: (t: unknown, from?: unknown, to?: unknown) => { left: number; top: number; width: number; height: number; rowHeight?: number };
  posFromDate: (d: Date) => number; calculateEndDate: (start: unknown, duration: number) => Date; getState: () => { drag_mode?: string; drag_id?: string };
  isTaskExists: (id: unknown) => boolean; getTask: (id: unknown) => unknown; dateFromPos: (x: number) => Date; $task_data: HTMLElement;
  utils: { dom: { getRelativeEventPosition: (e: Event, el: HTMLElement) => { x: number; y: number } } };
  scrollTo: (x: number | null, y: number | null) => void;
};

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
// Date objects, not strings: a row handed back after an edit is not parsed again, and a string date there cannot be drawn.
const day = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`);
function toDate(s: string): Date | string {
  // An ISO time with a zone ("2026-12-06T17:00:00.000Z" = 7 Dec 00:00 in Jakarta) is a moment, not a calendar date.
  if (/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(s)) return new Date(s);
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(s);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0)) : s;
}
const laneName = (k: string, nameOf: Map<string, string>) => (k === NO_LANE ? 'Belum ditugaskan' : k.startsWith('log:') ? k.slice(4) : nameOf.get(k) ?? k);
