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
import { Flag, Maximize2, Redo2, RotateCcw, Save, Search, Undo2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { fmtDate, type PhData } from '@/lib/projectHours/explorer';
import { buildGantt, isoDay, laneOf, lastDay, planDiff, workdaysBetween, type GanttLink, type GanttRow, type PlanGet, type TeamMember } from '@/lib/projectHours/rencana';
import { fitLevel, hoursCells, progressDate, shownIds } from '@/lib/projectHours/rencanaView';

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
    if (c.action === 'update' && i >= 0) out[i] = { ...out[i], ...c.data };
    else if (c.action === 'create') out.push(c.data as T);
    else if (c.action === 'delete' && i >= 0) out = out.filter((_, k) => k !== i);
  }
  return out;
}

type Props = { data: PhData; plans: Record<string, PlanGet | undefined>; canPlan: boolean; holidays: string[]; team: TeamMember[] | null; onSaved: () => Promise<void> };

export default function RencanaGantt({ data, plans, canPlan, holidays, team, onSaved }: Props) {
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
  // One project, or all. The critical path is measured against the end of everything on the chart, so it only means
  // "this project's finish" when one project is shown.
  const [only, setOnly] = useState<number | null>(null);
  const shown = useMemo(() => (only == null ? data : { ...data, projects: data.projects.filter(p => p.slot === only) }), [data, only]);
  const base = useMemo(() => buildGantt(shown, plans, { flat: group !== 'proyek' }), [shown, plans, group]);
  useEffect(() => { if (only == null) { setCritical(false); setSlackOn(false); } }, [only]);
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
  useEffect(() => { setTasks(seeded); setLinks(base.links); }, [seeded, base.links]);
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
  const undo = {
    canUndo: !!gi && gi.getUndoStack().length > 0, canRedo: !!gi && gi.getRedoStack().length > 0,
    undo: () => { gi?.undo(); bump(n => n + 1); }, redo: () => { gi?.redo(); bump(n => n + 1); },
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
  const view = useMemo<Row[]>(() => tasks.map(t => ({ ...t, lane: laneOf(t, members) || NO_LANE, tipe: t.slot ? `tipe${t.slot}` : NO_LANE })), [tasks, members]);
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
  const filter = useMemo(() => (shownSet ? (t: Row) => Boolean(t.$group_id || t.$virtual || shownSet.has(String(t.id))) : null), [shownSet]);
  const pcIndex = useMemo(() => new Map(members.map((m, i) => [m.id, i % LANE_COLORS.length])), [members]);

  const columns = useMemo(() => [
    { name: 'text', label: 'Pekerjaan', tree: true, width: '*', min_width: 220, template: (t: Row) => {
      if (!t.$group_id && !t.$virtual) return esc(t.text);
      // A lane: avatar (Tim), name and its totals
      // The chart gives lane rows ids of its own: find the lane by its (unique) name.
      const [name, meta] = String(t.text).split(' — ');
      const k = laneKeys.get(name) ?? NO_LANE;
      const av = group === 'tim' ? `<span class="ph-av" style="background:${k === NO_LANE ? '#94a3b8' : colorOf.get(k) ?? '#64748b'}">${k === NO_LANE ? '–' : esc(initials(name))}</span>` : '';
      return `<span class="ph-lane">${av}<b>${esc(name)}</b>${meta ? `<span class="ph-lane-meta">${esc(meta)}</span>` : ''}</span>`;
    } },
    { name: 'pic', label: 'PIC', width: 84, template: (t: Row) => {
      if (t.$group_id || t.$virtual) return '';
      // Planned people in full colour; without a plan, the last person who logged hours (Weave), muted.
      return t.assigned?.length ? esc(picText(t)) : t.pic ? `<span class="ph-muted" title="Terakhir mencatat jam di Weave; belum ditugaskan di plan">${esc(t.pic)}</span>` : '';
    } },
    { name: 'start_date', label: 'Mulai', align: 'center', width: 74, template: (t: Row) => (t.unscheduled || t.$group_id ? '' : fmtDate(isoDay(t.start_date))) },
    { name: 'finish', label: 'Selesai', align: 'center', width: 74, template: (t: Row) => (t.unscheduled || t.$group_id ? '' : fmtDate(lastDay(t.end_date))) },
    { name: 'hours', label: 'Jam', align: 'right', width: 88, template: (t: GanttRow) => t.hours ?? '' },
    ...(critical ? [{ name: 'slack', label: 'Slack', align: 'center', width: 56,
      // Negative slack: the saved dates do not keep a link (or a constraint); "Jadwalkan otomatis" fixes it.
      template: (t: Row) => {
        if (t.type === 'project' || t.$group_id || !slack.has(String(t.id))) return '';
        const v = slack.get(String(t.id))!;
        return v < 0 ? `<span class="ph-rg-neg" title="Tanggal ini melanggar link/constraint sebanyak ${-v} hari kerja">${v} hr</span>` : `${v} hr`;
      } }] : []),
  ], [critical, slack, group, colorOf, nameOf, laneKeys]);   // eslint-disable-line react-hooks/exhaustive-deps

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
    correct_work_time: true,   // a bar dropped on a weekend or holiday snaps to the next working day
    duration_unit: 'day',
    columns,
    grid_width: critical ? 640 : 590,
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
    layout: hoursPanel ? LAYOUT_HOURS : LAYOUT_PLAIN,
    // The 8 work types are fixed: no delete button, no way to add rows.
    buttons_left: [],
    buttons_right: ['gantt_save_btn', 'gantt_cancel_btn'],
    lightbox: { sections: [
      { name: 'time', type: 'duration', map_to: 'auto' },
      { name: 'constraint', type: 'constraint' },
      // Who does the work type (v15): Automation people, saved with the plan.
      ...(members.length ? [{ name: 'people', type: 'checkbox', map_to: 'assigned', options: members.map(m => ({ key: m.id, label: m.name })) }] : []),
    ] },
  }), [columns, canPlan, critical, only, baseline, range, members, deadlinesOn, hoursPanel]);

  const templates = useMemo(() => ({
    task_class: (_s: Date, _e: Date, t: Row) => `ph-g-${t.$group_id ? 'project' : t.kind ?? 'none'}${t.source === 'mpp' && t.type !== 'project' ? ' ph-g-mpp' : ''}`
      + (colorBy === 'pic' && t.type === 'task' && !t.$group_id ? ` ph-pc ph-pc-${t.assigned?.length ? pcIndex.get(t.assigned[0]) ?? 'x' : 'x'}` : '')
      + (lockOn && t.deadline && t.task_id ? ' ph-rg-locked' : ''),
    grid_row_class: (_s: Date, _e: Date, t: Row) => (t.type === 'project' || t.$group_id ? 'ph-g-parent' : ''),
    timeline_cell_class: (_t: GanttRow, date: Date) => (isWorkTime({ date }) ? '' : 'ph-g-off'),
    // On the bar: who (in the Tim lanes the lane says who, so the project instead).
    task_text: (_s: Date, _e: Date, t: Row) => (labelPos === 'dalam' ? barLabel(t) : ''),
    rightside_text: (_s: Date, _e: Date, t: Row) => (labelPos === 'kanan' ? barLabel(t) : ''),
    leftside_text: (_s: Date, _e: Date, t: Row) => (labelPos === 'kiri' ? barLabel(t) : ''),
    lightbox_header: (_s: Date, _e: Date, t: GanttRow) => esc(t.text.startsWith(`${t.project} · `) ? t.text : `${t.project} · ${t.text}`),
    tooltip_text: (_s: Date, _e: Date, t: GanttRow) => t.type === 'project' ? `<b>${esc(t.text)}</b>` :
      `<b>${esc(t.text)}</b><br>${t.unscheduled ? 'Belum bertanggal' : `${fmtDate(isoDay(t.start_date))} – ${fmtDate(lastDay(t.end_date))}`}`
      + `<br>PIC: ${esc(picText(t as Row) || '–')}${(t as Row).assigned?.length ? '' : t.pic ? ' (log Weave)' : ''} · Jam ${esc(t.hours)} · progress ${Math.round((t.progress || 0) * 100)}%<br>Status: ${KIND_LABEL[t.kind] ?? ''}`
      + (t.source === 'plan' && t.constraint_type && !(t.anchor && t.constraint_type === 'snet' && isoDay(t.constraint_date) === t.anchor) && t.constraint_type !== 'asap'
        ? `<br>Constraint: ${CONSTRAINT_LABEL[t.constraint_type] ?? t.constraint_type} ${fmtDate(isoDay(t.constraint_date))}` : '')
      + ((t as Row).deadline && t.end_date instanceof Date
        ? `<br>Tenggat (finish baseline): ${fmtDate(lastDay((t as Row).deadline))}${+t.end_date > +(t as Row).deadline! ? ` · <b>lewat ${workdaysBetween(lastDay((t as Row).deadline)!, lastDay(t.end_date)!, wpw, holidaySet)} hari kerja</b>` : ''}` : '')
      + `<br><span style="opacity:.7">${t.source === 'plan' ? 'Plan Weave' : 'Tanggal MS Project (upload terakhir)'}</span>`,
  }), [isWorkTime, group, nameOf, colorBy, pcIndex, labelPos, lockOn, wpw, holidaySet]);   // eslint-disable-line react-hooks/exhaustive-deps

  // On the bar: who (in the Tim lanes the lane says who, so the project instead).
  function barLabel(t: Row) { return t.type === 'project' || t.$group_id || t.$virtual ? '' : esc(group === 'tim' ? t.project : picText(t)); }

  // ── Layers drawn on the timeline (as DHTMLX's samples do): progress line, deadline overrun, slack bars, drag position.
  // They read `flags` when the chart draws, so a toggle only needs a render.
  const lockAt = useRef(0);   // when the deadline lock last stopped a drag: its message outlives the save that follows
  const flags = useRef({ prog: false, deadlines: false, lock: false, slack: false, slackMap: new Map<string, number>(), dragId: '', today: new Date() });
  Object.assign(flags.current, { prog: progLine, deadlines: deadlinesOn, lock: lockOn, slack: slackOn, slackMap: slack, today: new Date(`${today}T00:00:00`) });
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
      g.attachEvent('onAfterTaskDrag', () => { flags.current.dragId = ''; setTimeout(() => g.render(), 0); return true; }),
      g.attachEvent('onGanttLayoutReady', () => { addLayers(); return true; }),
    ];
    return () => { ids.forEach(id => g.removeTaskLayer(id)); evs.forEach(e => g.detachEvent(e)); };
  }, [gi]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Templates (colour, labels, lock look) and layers only show after a render.
  useEffect(() => { (gi as unknown as GanttLayers | undefined)?.render(); }, [gi, progLine, deadlinesOn, slackOn, slack, lockOn, colorBy, labelPos]);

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

  const reset = () => { setTasks(seeded); setLinks(base.links); setMsg(null); };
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
  async function call(fn: 'ph_plan_undo' | 'ph_plan_baseline_take', okText: string) {
    if (!onlyProject?.project_id || !onlyPlan?.plan) return;
    setBusy(true); setMsg(null);
    const { error } = await supabase.rpc(fn, { p_project: onlyProject.project_id, p_version: onlyPlan.plan.version });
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
  const canUndoSaved = !!lastEdit && lastEdit.reason === 'edit';

  return (
    <div className="ph-rg-wrap">
      <div className="ph-rg-bar" role="toolbar" aria-label="Tampilan Gantt">
        <span className="ph-rg-seg" role="group" aria-label="Zoom">
          {ZOOM.map(z => <button key={z.name} className="ph-chip" aria-pressed={zoom.currentLevel === z.name} onClick={() => zoom.setLevel(z.name)}>{z.label}</button>)}
        </span>
        <button className="ph-chip" onClick={fit} title="Pilih zoom yang memuat semua pekerjaan yang tampil"><Maximize2 size={13} />Pas</button>
        <button className="ph-chip" onClick={goToday}>Hari ini</button>
        <span className="ph-rg-seg" role="group" aria-label="Kelompokkan">
          <span className="ph-muted" style={{ fontSize: 13 }}>Kelompok</span>
          {(['proyek', 'tim', 'tipe', 'status'] as Group[]).map(g => <button key={g} className="ph-chip" aria-pressed={group === g} onClick={() => setGroup(g)}
            title={g === 'tim' ? 'Satu lajur per orang Automation: siapa mengerjakan apa, dan sisa jamnya' : g === 'tipe' ? 'Satu lajur per tipe pekerjaan, lintas proyek' : undefined}>{GROUP_LABEL[g]}</button>)}
        </span>
        <span className="ph-rg-seg">
          <label className="ph-muted" htmlFor="rg-project" style={{ fontSize: 13 }}>Proyek</label>
          <select id="rg-project" className="ph-rg-select" value={only ?? ''} disabled={pending.length > 0}
            title={pending.length ? 'Simpan atau batalkan perubahan dulu' : undefined}
            onChange={e => setOnly(e.target.value ? Number(e.target.value) : null)}>
            <option value="">Semua</option>
            {data.projects.map(p => <option key={p.slot} value={p.slot}>{p.name}</option>)}
          </select>
        </span>
        <button className="ph-chip" aria-pressed={critical && only != null} disabled={only == null} onClick={() => setCritical(v => !v)}
          title={only == null ? 'Pilih satu proyek: jalur kritis dihitung terhadap tanggal selesai proyek itu' : 'Rantai tipe pekerjaan yang menentukan tanggal selesai proyek, dengan slack tiap tipe'}>Jalur kritis</button>
        <button className="ph-chip" aria-pressed={baseline} onClick={() => setBaseline(v => !v)}>Baseline</button>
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
            </>}
          </span>
        )}
      </div>
      <div className="ph-rg-bar ph-rg-bar2" role="toolbar" aria-label="Filter dan lapisan">
        <label className="ph-rg-search"><Search size={14} aria-hidden="true" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Cari tugas, proyek atau PIC" aria-label="Cari tugas" /></label>
        <span className="ph-rg-seg">
          <label className="ph-muted" htmlFor="rg-pic" style={{ fontSize: 13 }}>PIC</label>
          <select id="rg-pic" className="ph-rg-select" value={picF} onChange={e => setPicF(e.target.value)}>
            <option value="">Semua</option>
            {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            <option value="none">Belum ditugaskan</option>
          </select>
        </span>
        <span className="ph-rg-seg" role="group" aria-label="Warna bar">
          <span className="ph-muted" style={{ fontSize: 13 }}>Warna</span>
          <button className="ph-chip" aria-pressed={colorBy === 'status'} onClick={() => setColorBy('status')}>Status</button>
          <button className="ph-chip" aria-pressed={colorBy === 'pic'} onClick={() => setColorBy('pic')} title="Satu warna per orang (PIC pertama yang direncanakan)">PIC</button>
        </span>
        <span className="ph-rg-seg">
          <label className="ph-muted" htmlFor="rg-label" style={{ fontSize: 13 }}>Label</label>
          <select id="rg-label" className="ph-rg-select" value={labelPos} onChange={e => setLabelPos(e.target.value as LabelPos)}>
            {(Object.keys(LABEL_POS) as LabelPos[]).map(k => <option key={k} value={k}>{LABEL_POS[k]}</option>)}
          </select>
        </span>
        <button className="ph-chip" aria-pressed={progLine} onClick={() => setProgLine(v => !v)}
          title="Garis merah di hari ini yang membelok ke kiri untuk tipe yang progress-nya tertinggal dari waktunya">Garis progress</button>
        <button className="ph-chip" aria-pressed={deadlinesOn} onClick={() => setDeadlinesOn(v => !v)}
          title="Tenggat tiap tipe = selesai di baseline; bagian bar yang melewatinya diarsir merah">Tenggat</button>
        <button className="ph-chip" aria-pressed={lockOn} disabled={!deadlinesOn || !canPlan} onClick={() => setLockOn(v => !v)}
          title="Bar yang direncanakan tidak bisa digeser melewati tenggatnya">Kunci tenggat</button>
        <button className="ph-chip" aria-pressed={slackOn && only != null} disabled={only == null} onClick={() => setSlackOn(v => !v)}
          title={only == null ? 'Pilih satu proyek: slack dihitung terhadap tanggal selesai proyek itu' : 'Bar putus-putus: berapa hari kerja tiap tipe bisa mundur tanpa menggeser selesai proyek'}>Slack</button>
        <button className="ph-chip" aria-pressed={hoursPanel} disabled={pending.length > 0} onClick={() => setHoursPanel(v => !v)}
          title={pending.length ? 'Simpan atau batalkan perubahan dulu' : 'Panel kanan: alokasi, tercatat, sisa dan persen jam'}>Panel jam</button>
      </div>
      {pending.length > 0 && (
        <div className="ph-note warn ph-rg-pending" role="status">
          <div>
            <b>Belum disimpan.</b>{' '}
            {pending.map(pc => {
              const shift = pc.finishBefore && pc.finishAfter ? workdaysBetween(pc.finishBefore, pc.finishAfter, wpw, holidaySet) : 0;
              return (
                <span key={pc.project_id} className="ph-rg-pc">
                  {pc.project}: {[pc.moved ? `${pc.moved} tipe bergeser` : '', pc.people ? `${pc.people} PIC berubah` : '', pc.links.length ? `${pc.links.length} link berubah` : ''].filter(Boolean).join(', ')}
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
      <div className="ph-rg">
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
          locale="id"
          theme={dark ? 'dark' : 'terrace'}
          plugins={{ auto_scheduling: true, critical_path: true, marker: true, tooltip: true, undo: true, grouping: true }}
          data={{
            batchSave: (changes: BatchChanges) => {
              if (changes.tasks?.length) setTasks(t => merge(t, changes.tasks as never));
              if (changes.links?.length) setLinks(l => merge(l, changes.links as never));
              if (Date.now() - lockAt.current > 2000) setMsg(null);
            },
          }}
        />
      </div>
      <div className="ph-rg-legend">
        <span><i className="ph-g-run" />berjalan</span><span><i className="ph-g-next" />akan mulai</span>
        <span><i className="ph-g-late" />lewat plan finish, belum selesai</span><span><i className="ph-g-done" />selesai</span>
        <span><i className="ph-g-mpp-key" />garis putus: tanggal MS Project (belum ada plan Weave)</span>
        <span><i className="ph-g-base-key" />baseline</span>
        {deadlinesOn && <span><i className="ph-rg-overrun-key" />lewat tenggat (finish baseline)</span>}
        {progLine && <span><i className="ph-rg-progline-key" />garis progress: belok kiri = tertinggal</span>}
        {slackOn && only != null && <span><i className="ph-rg-slack-key" />slack</span>}
        {canPlan && <span className="ph-muted">Geser bar atau tarik link: tipe berikutnya ikut bergeser. Klik dua kali untuk constraint{members.length ? ' dan PIC' : ''}.</span>}
      </div>
    </div>
  );
}

// The pinned hours panel ("splitter panels", owner 8 Dec): allocated, logged, left, share used. Lanes (virtual rows) stay empty.
const nfH = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
const hcell = (t: Row) => (t.$group_id || t.$virtual ? null : hoursCells(t.alloc, t.actual));
const HOURS_COLUMNS = [
  { name: 'h_alloc', label: 'Alokasi', align: 'right', width: 72, template: (t: Row) => { const c = hcell(t); return c ? nfH.format(c.alloc) : ''; } },
  { name: 'h_actual', label: 'Tercatat', align: 'right', width: 74, template: (t: Row) => { const c = hcell(t); return c ? `<span class="${c.over ? 'ph-rg-neg' : ''}">${nfH.format(c.actual)}</span>` : ''; } },
  { name: 'h_left', label: 'Sisa', align: 'right', width: 64, template: (t: Row) => { const c = hcell(t); return c ? nfH.format(c.left) : ''; } },
  { name: 'h_pct', label: '%', align: 'right', width: 60, template: (t: Row) => { const c = hcell(t); return c && c.pct != null ? `<span class="${c.over ? 'ph-rg-neg' : ''}">${Math.round(c.pct * 100)}%</span>` : ''; } },
];
const LAYOUT_PLAIN = {
  css: 'gantt_container',
  rows: [
    { cols: [
      { view: 'grid', scrollX: 'scrollHor', scrollY: 'scrollVer' },
      { resizer: true, width: 1 },
      { view: 'timeline', scrollX: 'scrollHor', scrollY: 'scrollVer' },
      { view: 'scrollbar', id: 'scrollVer' },
    ] },
    { view: 'scrollbar', id: 'scrollHor', height: 20 },
  ],
};
const LAYOUT_HOURS = {
  css: 'gantt_container',
  rows: [
    { cols: [
      { view: 'grid', scrollX: 'scrollHor', scrollY: 'scrollVer' },
      { resizer: true, width: 1 },
      { view: 'timeline', scrollX: 'scrollHor', scrollY: 'scrollVer' },
      { resizer: true, width: 1 },
      { view: 'grid', id: 'hoursGrid', bind: 'task', width: 300, scrollY: 'scrollVer', config: { columns: HOURS_COLUMNS } },
      { view: 'scrollbar', id: 'scrollVer' },
    ] },
    { view: 'scrollbar', id: 'scrollHor', height: 20 },
  ],
};
// The chart methods the layers and the drag guard use (the wrapper's instance type does not list them all).
type GanttLayers = {
  addTaskLayer: (f: unknown) => string; removeTaskLayer: (id: string) => void; render: () => void;
  attachEvent: (n: string, f: (...a: unknown[]) => unknown) => string; detachEvent: (id: string) => void;
  getTaskPosition: (t: unknown, from?: unknown, to?: unknown) => { left: number; top: number; width: number; height: number; rowHeight?: number };
  posFromDate: (d: Date) => number; calculateEndDate: (start: unknown, duration: number) => Date; getState: () => { drag_mode?: string };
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
