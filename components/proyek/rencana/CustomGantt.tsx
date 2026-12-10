'use client';

// Custom open-source interactive Gantt chart for /proyek/rencana — zero external Gantt libraries.
// Features: resizable split grid, tree grouping & collapse, inline cell editing, 60fps pointer bar move/resize,
// drag-to-link dependency arrows (FS/SS/FF/SF), scissors split preview & cut, PIC card drag-drop, baselines,
// critical path & slack bars, progress line, deadline flags + overrun + lock, pinned right hours panel,
// and horizontally-aligned bottom person load histogram.
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { ChevronDown, ChevronRight, Scissors } from 'lucide-react';
import { addDays, fmtDate } from '@/lib/projectHours/explorer';
import { isoDay, lastDay, taskDisplayLabel, workdaysBetween, type GanttLink, type GanttRow, type TeamMember } from '@/lib/projectHours/rencana';
import { capacity, cellLoad, isWorkday, peak, type Loads } from '@/lib/projectHours/rencanaLoad';
import { finishFromStart, shiftWorkdays, taskWorkdays } from '@/lib/projectHours/rencanaSchedule';
import { moveTo, pausesOf, resizeTo, workDaysOf } from '@/lib/projectHours/rencanaSplit';
import { buildTimeline, dateToX, xToDate, type ZoomLevel } from '@/lib/projectHours/rencanaTimeline';
import { hoursCells, offDayReason, progressDate } from '@/lib/projectHours/rencanaView';
import { groupIdOfTask, initials, type DisplayRow, type GroupMode } from './layout';
import { SIGNAL_LABEL, type Signal } from './TaskEditor';

const ROW_H = 38;
const BAR_H = 20;
const BAR_TOP = 6;
const RES_ROW_H = 46;
const nfL = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });

export type LabelPos = 'dalam' | 'kanan' | 'kiri' | 'mati';
export type HealthInfo = { status: 'aman' | 'mepet' | 'lewat' | 'selesai' | null; days: number; signals: Signal[]; over: boolean };

const KIND_LABEL: Record<string, string> = { done: 'selesai', late: 'lewat plan finish', run: 'berjalan', next: 'akan mulai', none: 'tanpa tanggal' };
const CONSTRAINT_LABEL: Record<string, string> = {
  asap: 'Secepatnya', alap: 'Selambatnya', snet: 'Mulai tidak sebelum', snlt: 'Mulai tidak setelah',
  fnet: 'Selesai tidak sebelum', fnlt: 'Selesai tidak setelah', mso: 'Harus mulai pada', mfo: 'Harus selesai pada',
};
const LINK_LABEL: Record<string, string> = { '0': 'FS (Selesai → Mulai)', '1': 'SS (Mulai → Mulai)', '2': 'FF (Selesai → Selesai)', '3': 'SF (Mulai → Selesai)' };

export type CustomGanttHandle = {
  scrollToDate: (iso: string, offsetPx?: number) => void;
  scrollToRow: (rowId: string, atIso?: string) => void;
  getTimelineWidth: () => number;
  playCutAnimation: (rowId: string, atIso: string, untilIso: string) => void;
};

type Props = {
  displayRows: DisplayRow[];
  allTasks: GanttRow[];
  links: GanttLink[];
  baselines: Map<string, { start: string; finish: string }>;
  rangeStart: string;
  rangeEnd: string;
  zoom: ZoomLevel;
  today: string;
  wpw: number;
  holidays: Set<string>;
  holidayNames: Record<string, string>;
  hpd: number;
  canPlan: boolean;
  group: GroupMode;
  members: TeamMember[];
  nameOf: Map<string, string>;
  colorOf: Map<string, string>;
  pcIndex: Map<string, number>;
  loads: Loads;
  health: Map<string, HealthInfo>;
  slack: Map<string, number>;
  criticalTasks: Set<string>;
  criticalLinks: Set<string>;
  focusItems: Set<string>;
  baselineOn: boolean;
  criticalOn: boolean;
  slackOn: boolean;
  progLineOn: boolean;
  deadlinesOn: boolean;
  lockOn: boolean;
  colorBy: 'status' | 'pic';
  labelPos: LabelPos;
  hoursPanel: boolean;
  loadOn: boolean;
  actionOnly: boolean;
  cutOn: boolean;
  cutDays: number;
  onToggleGroup: (groupId: string) => void;
  onExpandGroup: (groupId: string) => void;
  onEditTask: (rowId: string, patch: Partial<GanttRow>, opts?: { propagate?: boolean; manualMove?: boolean }) => void;
  onAddLink: (sourceId: string, targetId: string, type: GanttLink['type']) => void;
  onDeleteLink: (linkId: string) => void;
  onOpenEditor: (rowId: string) => void;
  onCutRow: (rowId: string, atIso: string) => void;
  onAssignPic: (rowId: string, personId: string) => void;
  onMessage: (msg: { kind: 'error' | 'ok'; text: string }) => void;
};

type DragState = {
  rowId: string;
  mode: 'move' | 'resize-start' | 'resize-end';
  originX: number;
  origStart: string;
  origFinish: string;
  curStart: string;
  curFinish: string;
  moved: boolean;
  deadline: string | null;
  lockedHit: boolean;
};

type LinkDrag = {
  fromId: string;
  fromSide: 'start' | 'end';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  targetId: string | null;
  targetSide: 'start' | 'end' | null;
};

type InlineEdit = { rowId: string; col: 'start' | 'finish' | 'dur' | 'hours'; value: string };
type TooltipState = { row: GanttRow; x: number; y: number };
type CutHover = { rowId: string; rowIndex: number; atIso: string; x: number };

const toLocal = (iso: string) => new Date(`${iso}T00:00:00`);
const exclusiveEnd = (finIso: string) => toLocal(addDays(finIso, 1));

const CustomGantt = forwardRef<CustomGanttHandle, Props>(function CustomGantt(props, ref) {
  const {
    displayRows, allTasks, links, baselines, rangeStart, rangeEnd, zoom, today, wpw, holidays, holidayNames, hpd,
    canPlan, group, members, nameOf, colorOf, pcIndex, loads, health, slack, criticalTasks, criticalLinks, focusItems,
    baselineOn, criticalOn, slackOn, progLineOn, deadlinesOn, lockOn, colorBy, labelPos, hoursPanel, loadOn, actionOnly,
    cutOn, cutDays, onToggleGroup, onExpandGroup, onEditTask, onAddLink, onDeleteLink, onOpenEditor, onCutRow, onAssignPic, onMessage,
  } = props;

  const tl = useMemo(() => buildTimeline(rangeStart, rangeEnd, zoom), [rangeStart, rangeEnd, zoom]);
  const showStatusCol = group === 'status' || actionOnly;
  const showSlackCol = criticalOn;

  const baseGridW = 610 + (showStatusCol ? 164 : 0) + (showSlackCol ? 54 : 0);
  const [gridW, setGridW] = useState(baseGridW);
  const prevBaseW = useRef(baseGridW);
  useEffect(() => {
    const delta = baseGridW - prevBaseW.current;
    prevBaseW.current = baseGridW;
    if (delta) setGridW(w => Math.max(360, Math.min(980, w + delta)));
  }, [baseGridW]);

  const tlBodyRef = useRef<HTMLDivElement>(null);
  const tlHeadRef = useRef<HTMLDivElement>(null);
  const gridBodyRef = useRef<HTMLDivElement>(null);
  const hoursBodyRef = useRef<HTMLDivElement>(null);
  const resGridBodyRef = useRef<HTMLDivElement>(null);
  const resHeadRef = useRef<HTMLDivElement>(null);
  const resBodyRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const [drag, setDrag] = useState<DragState | null>(null);
  const [linkDrag, setLinkDrag] = useState<LinkDrag | null>(null);
  const [inlineEdit, setInlineEdit] = useState<InlineEdit | null>(null);
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [cutHover, setCutHover] = useState<CutHover | null>(null);
  const [dropRowId, setDropRowId] = useState<string | null>(null);
  const [flashRowId, setFlashRowId] = useState<string | null>(null);
  const [selectedLink, setSelectedLink] = useState<{ link: GanttLink; x: number; y: number } | null>(null);
  const [cutAnim, setCutAnim] = useState<{ rowId: string; left: number; top: number; width: number } | null>(null);
  const dragEndedAt = useRef(0);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingScrollRef = useRef<{ rowId: string; atIso?: string } | null>(null);

  const rowIndexMap = useMemo(() => {
    const m = new Map<string, number>();
    displayRows.forEach((r, i) => m.set(r.id, i));
    return m;
  }, [displayRows]);

  const rowIndexMapRef = useRef(rowIndexMap);
  rowIndexMapRef.current = rowIndexMap;
  const tlRef = useRef(tl);
  tlRef.current = tl;
  const allTasksRef = useRef(allTasks);
  allTasksRef.current = allTasks;
  const groupRef = useRef(group);
  groupRef.current = group;
  const membersRef = useRef(members);
  membersRef.current = members;

  // Synchronized scrolling: tlBody is canonical for both X (header + histogram) and Y (grid + hours)
  const syncFromTimeline = useCallback(() => {
    const tb = tlBodyRef.current;
    if (!tb) return;
    if (tlHeadRef.current) tlHeadRef.current.scrollLeft = tb.scrollLeft;
    if (resHeadRef.current) resHeadRef.current.scrollLeft = tb.scrollLeft;
    if (resBodyRef.current) resBodyRef.current.scrollLeft = tb.scrollLeft;
    if (gridBodyRef.current) gridBodyRef.current.scrollTop = tb.scrollTop;
    if (hoursBodyRef.current) hoursBodyRef.current.scrollTop = tb.scrollTop;
  }, []);

  const syncFromResBody = useCallback(() => {
    const rb = resBodyRef.current;
    if (!rb) return;
    if (resGridBodyRef.current) resGridBodyRef.current.scrollTop = rb.scrollTop;
  }, []);

  const forwardWheelY = useCallback((e: ReactWheelEvent) => {
    const tb = tlBodyRef.current;
    if (!tb) return;
    tb.scrollTop += e.deltaY;
    syncFromTimeline();
  }, [syncFromTimeline]);

  const forwardResWheel = useCallback((e: ReactWheelEvent) => {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && tlBodyRef.current) {
      tlBodyRef.current.scrollLeft += e.deltaX;
      syncFromTimeline();
    } else if (resBodyRef.current) {
      resBodyRef.current.scrollTop += e.deltaY;
      syncFromResBody();
    }
  }, [syncFromTimeline, syncFromResBody]);

  // Keep bottom histogram horizontally synced when toggled on or zoomed
  useEffect(() => { syncFromTimeline(); }, [loadOn, hoursPanel, zoom, syncFromTimeline]);

  const flashRow = useCallback((rowId: string) => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    setFlashRowId(null);
    requestAnimationFrame(() => {
      setFlashRowId(rowId);
      flashTimerRef.current = setTimeout(() => setFlashRowId(cur => (cur === rowId ? null : cur)), 1500);
    });
  }, []);

  const performScrollToRow = useCallback((rowId: string, atIso?: string, opts?: { vertical?: boolean }): boolean => {
    const idx = rowIndexMapRef.current.get(rowId);
    const tb = tlBodyRef.current;
    if (idx == null || !tb) return false;
    const curTl = tlRef.current;
    const task = allTasksRef.current.find(t => String(t.id) === rowId);
    if (opts?.vertical !== false) {
      const maxTop = Math.max(0, tb.scrollHeight - tb.clientHeight);
      tb.scrollTop = Math.max(0, Math.min(maxTop, idx * ROW_H - tb.clientHeight / 2 + ROW_H / 2));
    }
    const xIso = atIso ?? (task && !task.unscheduled ? isoDay(task.start_date) ?? lastDay(task.end_date) : null);
    if (xIso) {
      const maxLeft = Math.max(0, tb.scrollWidth - tb.clientWidth);
      const pad = Math.min(180, Math.round(tb.clientWidth * 0.22));
      tb.scrollLeft = Math.max(0, Math.min(maxLeft, dateToX(curTl.start, xIso, curTl.pxPerDay) - pad));
    }
    syncFromTimeline();
    requestAnimationFrame(() => syncFromTimeline());
    flashRow(rowId);
    return true;
  }, [syncFromTimeline, flashRow]);

  // Complete a deferred scroll once a collapsed group finishes expanding and re-rendering.
  useEffect(() => {
    const p = pendingScrollRef.current;
    if (!p) return;
    if (performScrollToRow(p.rowId, p.atIso)) {
      pendingScrollRef.current = null;
    }
  }, [displayRows, rowIndexMap, tl, performScrollToRow]);

  useImperativeHandle(ref, () => ({
    scrollToDate(iso: string, offsetPx = 120) {
      const tb = tlBodyRef.current;
      if (!tb) return;
      const curTl = tlRef.current;
      const x = dateToX(curTl.start, iso, curTl.pxPerDay);
      tb.scrollLeft = Math.max(0, Math.min(Math.max(0, tb.scrollWidth - tb.clientWidth), x - offsetPx));
      syncFromTimeline();
    },
    scrollToRow(rowId: string, atIso?: string) {
      const task = allTasksRef.current.find(t => String(t.id) === rowId);
      if (task) {
        const gid = groupIdOfTask(task, groupRef.current, membersRef.current);
        if (gid) onExpandGroup(gid);
      }
      if (!performScrollToRow(rowId, atIso)) {
        pendingScrollRef.current = { rowId, atIso };
      } else {
        pendingScrollRef.current = null;
      }
    },
    getTimelineWidth() {
      return tlBodyRef.current?.clientWidth ?? 900;
    },
    playCutAnimation(rowId: string, atIso: string, untilIso: string) {
      if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const idx = rowIndexMapRef.current.get(rowId);
      if (idx == null) return;
      const curTl = tlRef.current;
      const left = dateToX(curTl.start, atIso, curTl.pxPerDay);
      const width = Math.max(4, dateToX(curTl.start, untilIso, curTl.pxPerDay) - left);
      setCutAnim({ rowId, left, top: idx * ROW_H + BAR_TOP - 3, width });
      setTimeout(() => setCutAnim(null), 1150);
    },
  }), [onExpandGroup, performScrollToRow, syncFromTimeline]);

  // Off-day shading bands (for Hari & Minggu zooms)
  const offBands = useMemo(() => {
    if (zoom !== 'hari' && zoom !== 'minggu') return [];
    const bands: { key: string; left: number; width: number }[] = [];
    for (let i = 0; i < tl.totalDays; i++) {
      const d = addDays(tl.start, i);
      if (!isWorkday(d, wpw, holidays)) {
        bands.push({ key: d, left: i * tl.pxPerDay, width: tl.pxPerDay });
      }
    }
    return bands;
  }, [zoom, tl, wpw, holidays]);

  const todayX = dateToX(tl.start, today, tl.pxPerDay);
  const totalH = Math.max(displayRows.length * ROW_H, 160);

  // Splitter resize
  const startResizeGrid = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX, startW = gridW;
    const onMove = (ev: PointerEvent) => setGridW(Math.max(300, Math.min(980, startW + (ev.clientX - startX))));
    const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Helper: bar visual dates (respecting active drag preview)
  const barDates = useCallback((row: GanttRow) => {
    if (drag && drag.rowId === String(row.id)) return { start: drag.curStart, finish: drag.curFinish };
    return { start: isoDay(row.start_date), finish: lastDay(row.end_date) };
  }, [drag]);

  // ── Pointer drag: move or resize a planned bar ──
  const startBarDrag = (e: ReactPointerEvent, row: GanttRow, mode: DragState['mode']) => {
    if (!canPlan || row.source !== 'plan' || !row.task_id || row.unscheduled || row.kind === 'done' || cutOn) return;
    if (e.button !== 0) return;
    const s = isoDay(row.start_date), f = lastDay(row.end_date);
    if (!s || !f) return;
    e.stopPropagation();
    setTooltip(null);
    setSelectedLink(null);
    const bl = baselines.get(String(row.id));
    const dl = lockOn && bl ? bl.finish : null;
    const init: DragState = { rowId: String(row.id), mode, originX: e.clientX, origStart: s, origFinish: f, curStart: s, curFinish: f, moved: false, deadline: dl, lockedHit: false };
    setDrag(init);

    let latest = init;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - init.originX;
      const dayDelta = Math.round(dx / tl.pxPerDay);
      if (Math.abs(dx) < 3 && !latest.moved) return;
      let ns = init.origStart, nf = init.origFinish, hitLock = false;
      if (mode === 'move') {
        ns = addDays(init.origStart, dayDelta);
        nf = addDays(init.origFinish, dayDelta);
        if (dl && init.origStart <= dl && nf > dl) {
          const clampDelta = Math.round((Date.parse(`${dl}T00:00:00Z`) - Date.parse(`${init.origFinish}T00:00:00Z`)) / 864e5);
          ns = addDays(init.origStart, clampDelta);
          nf = dl;
          hitLock = true;
        }
      } else if (mode === 'resize-end') {
        nf = addDays(init.origFinish, dayDelta);
        if (nf < init.origStart) nf = init.origStart;
        if (dl && init.origStart <= dl && nf > dl) { nf = dl; hitLock = true; }
      } else {
        ns = addDays(init.origStart, dayDelta);
        if (ns > init.origFinish) ns = init.origFinish;
      }
      latest = { ...init, curStart: ns, curFinish: nf, moved: ns !== init.origStart || nf !== init.origFinish || latest.moved, lockedHit: hitLock };
      setDrag(latest);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDrag(null);
      if (latest.lockedHit && dl) {
        onMessage({ kind: 'error', text: `${taskDisplayLabel(row)}: terkunci di tenggatnya (${fmtDate(dl)}).` });
      }
      if (latest.moved && (latest.curStart !== latest.origStart || latest.curFinish !== latest.origFinish)) {
        dragEndedAt.current = Date.now();
        let nextStart = latest.curStart, nextFinish = latest.curFinish, nextSegs = row.segments;
        if ((row.segments?.length ?? 0) >= 2) {
          const fit = mode === 'move'
            ? moveTo(latest.origStart, latest.origFinish, row.segments!, latest.curStart, wpw, holidays)
            : resizeTo(latest.origStart, latest.origFinish, row.segments!, latest.curFinish, wpw, holidays);
          nextStart = fit.start;
          nextFinish = fit.finish;
          nextSegs = fit.segs.length >= 2 ? fit.segs : undefined;
        }
        onEditTask(
          String(row.id),
          {
            start_date: toLocal(nextStart),
            end_date: exclusiveEnd(nextFinish),
            finish: nextFinish,
            segments: nextSegs,
            ...(mode === 'move' ? { constraint_type: 'snet', constraint_date: toLocal(nextStart) } : {}),
          },
          { propagate: true, manualMove: mode === 'move' },
        );
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // ── Pointer drag: create dependency link from bar connector port ──
  const startLinkDrag = (e: ReactPointerEvent, row: GanttRow, side: 'start' | 'end', x: number, y: number) => {
    if (!canPlan || row.source !== 'plan' || !row.task_id) return;
    e.stopPropagation();
    e.preventDefault();
    setTooltip(null);
    setSelectedLink(null);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const init: LinkDrag = { fromId: String(row.id), fromSide: side, x1: x, y1: y, x2: x, y2: y, targetId: null, targetSide: null };
    let latest = init;
    setLinkDrag(init);

    const onMove = (ev: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const cx = ev.clientX - rect.left;
      const cy = ev.clientY - rect.top;
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const port = el?.closest?.('[data-link-port]') as HTMLElement | null;
      const barEl = el?.closest?.('[data-bar-id]') as HTMLElement | null;
      let targetId: string | null = null;
      let targetSide: 'start' | 'end' | null = null;
      if (port) {
        targetId = port.dataset.barId ?? null;
        targetSide = (port.dataset.linkPort as 'start' | 'end') ?? null;
      } else if (barEl && barEl.dataset.barId && barEl.dataset.barId !== init.fromId) {
        targetId = barEl.dataset.barId;
        targetSide = 'start';
      }
      if (targetId === init.fromId) { targetId = null; targetSide = null; }
      latest = { ...init, x2: cx, y2: cy, targetId, targetSide };
      setLinkDrag(latest);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setLinkDrag(null);
      if (latest.targetId && latest.targetId !== latest.fromId) {
        const sSide = latest.fromSide, tSide = latest.targetSide ?? 'start';
        const lType: GanttLink['type'] = sSide === 'end' && tSide === 'start' ? '0' : sSide === 'start' && tSide === 'start' ? '1' : sSide === 'end' && tSide === 'end' ? '2' : '3';
        onAddLink(latest.fromId, latest.targetId, lType);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // ── Inline grid editing ──
  const openInline = (row: GanttRow, col: InlineEdit['col']) => {
    if (!canPlan || row.source !== 'plan' || !row.task_id) return;
    if (col !== 'hours' && (row.unscheduled || row.kind === 'done')) return;
    if (col === 'dur' && (row.segments?.length ?? 0) >= 2) {
      onMessage({ kind: 'error', text: 'Tipe ini dibagi (ada jeda): ubah lamanya lewat editor tugas (klik dua kali).' });
      return;
    }
    const val = col === 'start' ? (isoDay(row.start_date) ?? '')
      : col === 'finish' ? (lastDay(row.end_date) ?? '')
      : col === 'dur' ? String(taskWorkdays(row, wpw, holidays))
      : String(Number(row.alloc) || 0);
    setInlineEdit({ rowId: String(row.id), col, value: val });
  };

  const commitInline = (ed: InlineEdit) => {
    setInlineEdit(null);
    const row = allTasks.find(t => String(t.id) === ed.rowId);
    if (!row) return;
    const s0 = isoDay(row.start_date), f0 = lastDay(row.end_date);
    if (ed.col === 'start') {
      if (!/^\d{4}-\d\d-\d\d$/.test(ed.value) || ed.value === s0) return;
      const dur = taskWorkdays(row, wpw, holidays);
      if ((row.segments?.length ?? 0) >= 2 && s0 && f0) {
        const moved = moveTo(s0, f0, row.segments!, ed.value, wpw, holidays);
        onEditTask(ed.rowId, { start_date: toLocal(moved.start), end_date: exclusiveEnd(moved.finish), finish: moved.finish, segments: moved.segs.length >= 2 ? moved.segs : undefined, constraint_type: 'snet', constraint_date: toLocal(moved.start) }, { propagate: true, manualMove: true });
      } else {
        const nf = finishFromStart(ed.value, dur, wpw, holidays);
        onEditTask(ed.rowId, { start_date: toLocal(ed.value), end_date: exclusiveEnd(nf), finish: nf, constraint_type: 'snet', constraint_date: toLocal(ed.value) }, { propagate: true, manualMove: true });
      }
    } else if (ed.col === 'finish') {
      if (!/^\d{4}-\d\d-\d\d$/.test(ed.value) || !s0 || ed.value < s0 || ed.value === f0) return;
      if ((row.segments?.length ?? 0) >= 2 && f0) {
        const fit = resizeTo(s0, f0, row.segments!, ed.value, wpw, holidays);
        onEditTask(ed.rowId, { start_date: toLocal(fit.start), end_date: exclusiveEnd(fit.finish), finish: fit.finish, segments: fit.segs.length >= 2 ? fit.segs : undefined }, { propagate: true });
      } else {
        onEditTask(ed.rowId, { end_date: exclusiveEnd(ed.value), finish: ed.value }, { propagate: true });
      }
    } else if (ed.col === 'dur') {
      const n = Number(ed.value);
      if (!Number.isInteger(n) || n < 1 || n > 2000 || !s0) return;
      if (n === taskWorkdays(row, wpw, holidays)) return;
      const nf = finishFromStart(s0, n, wpw, holidays);
      onEditTask(ed.rowId, { end_date: exclusiveEnd(nf), finish: nf }, { propagate: true });
    } else if (ed.col === 'hours') {
      const n = Number(ed.value);
      if (ed.value.trim() === '' || !(n >= 0) || n > 100000) return;
      const rounded = Math.round(n * 10) / 10;
      if (Math.abs(rounded - (Number(row.alloc) || 0)) < 1e-9) return;
      onEditTask(ed.rowId, { alloc: rounded, hours: `${Math.round(Number(row.actual) || 0)} / ${nfL.format(rounded)} h` }, { propagate: false });
    }
  };

  // ── HTML5 drag-drop PIC card onto row ──
  const onRowDragOver = (e: ReactDragEvent, row: GanttRow) => {
    if (!canPlan || !row.task_id || !e.dataTransfer.types.includes('text/x-ph-person')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDropRowId(String(row.id));
  };
  const onRowDrop = (e: ReactDragEvent, row: GanttRow) => {
    const pid = e.dataTransfer.getData('text/x-ph-person');
    setDropRowId(null);
    if (!canPlan || !row.task_id || !pid) return;
    e.preventDefault();
    onAssignPic(String(row.id), pid);
  };

  // ── Scissors hover & click ──
  const onBarMouseMove = (e: ReactMouseEvent, row: GanttRow, rowIdx: number) => {
    if (drag || linkDrag) return;
    if (cutOn && canPlan && row.source === 'plan' && row.task_id && !row.unscheduled && row.kind !== 'done') {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return;
      const rx = e.clientX - rect.left;
      const atIso = xToDate(tl.start, rx, tl.pxPerDay);
      const s = isoDay(row.start_date), f = lastDay(row.end_date);
      if (s && f) {
        const wdays = workDaysOf(s, f, row.segments, wpw, holidays);
        if (wdays.length >= 2 && atIso > wdays[0] && atIso <= wdays[wdays.length - 1]) {
          setCutHover({ rowId: String(row.id), rowIndex: rowIdx, atIso, x: dateToX(tl.start, atIso, tl.pxPerDay) });
        } else {
          setCutHover(null);
        }
      }
      return;
    }
    setTooltip({ row, x: e.clientX, y: e.clientY });
  };

  // ── Dependency arrow geometry ──
  const linkPaths = useMemo(() => {
    const out: { link: GanttLink; d: string; critical: boolean; midX: number; midY: number }[] = [];
    for (const l of links) {
      const si = rowIndexMap.get(String(l.source));
      const ti = rowIndexMap.get(String(l.target));
      if (si == null || ti == null) continue;
      const sDisp = displayRows[si], tDisp = displayRows[ti];
      if (sDisp.kind !== 'task' || tDisp.kind !== 'task') continue;
      const sd = barDates(sDisp.row), td = barDates(tDisp.row);
      if (!sd.start || !sd.finish || !td.start || !td.finish) continue;
      const sx = l.type === '1' || l.type === '3' ? dateToX(tl.start, sd.start, tl.pxPerDay) : dateToX(tl.start, addDays(sd.finish, 1), tl.pxPerDay);
      const tx = l.type === '2' || l.type === '3' ? dateToX(tl.start, addDays(td.finish, 1), tl.pxPerDay) : dateToX(tl.start, td.start, tl.pxPerDay);
      const sy = si * ROW_H + BAR_TOP + BAR_H / 2;
      const ty = ti * ROW_H + BAR_TOP + BAR_H / 2;
      const outDir = l.type === '1' || l.type === '3' ? -1 : 1;
      const inDir = l.type === '2' || l.type === '3' ? 1 : -1;
      const stub = 12;
      const x1 = sx + outDir * stub;
      const x2 = tx + inDir * stub;
      let path: string;
      if ((outDir > 0 && inDir < 0 && x1 <= x2) || (outDir < 0 && inDir > 0 && x1 >= x2)) {
        const mx = (x1 + x2) / 2;
        path = `M ${sx} ${sy} H ${mx} V ${ty} H ${tx}`;
      } else {
        const midY = sy < ty ? sy + ROW_H / 2 : sy - ROW_H / 2;
        path = `M ${sx} ${sy} H ${x1} V ${midY} H ${x2} V ${ty} H ${tx}`;
      }
      out.push({ link: l, d: path, critical: criticalOn && criticalLinks.has(String(l.id)), midX: (sx + tx) / 2, midY: (sy + ty) / 2 });
    }
    return out;
  }, [links, rowIndexMap, displayRows, barDates, tl, criticalOn, criticalLinks]);

  // ── Progress line polyline segments ──
  const progSegments = useMemo(() => {
    if (!progLineOn) return [];
    const todayDate = toLocal(today);
    const segs: { x1: number; y1: number; x2: number; y2: number; x3: number; y3: number; cls: string; key: string }[] = [];
    displayRows.forEach((dr, i) => {
      const yTop = i * ROW_H, yMid = yTop + ROW_H / 2, yBot = yTop + ROW_H;
      let bx = todayX;
      let cls = '';
      if (dr.kind === 'task') {
        const r = dr.row;
        const { start, finish } = barDates(r);
        if (!r.unscheduled && (Number(r.alloc) || 0) > 0 && start && finish && r.kind !== 'done') {
          const pd = progressDate(toLocal(start), exclusiveEnd(finish), Number(r.progress) || 0, todayDate);
          if (pd) {
            const pDays = (pd.getTime() - Date.parse(`${tl.start}T00:00:00`)) / 864e5;
            bx = pDays * tl.pxPerDay;
            cls = bx < todayX - 1 ? 'behind' : bx > todayX + 1 ? 'ahead' : '';
          }
        }
      }
      segs.push({ key: dr.id, x1: todayX, y1: yTop, x2: bx, y2: yMid, x3: todayX, y3: yBot, cls });
    });
    return segs;
  }, [progLineOn, displayRows, barDates, today, todayX, tl]);

  const picText = (t: GanttRow) => (t.assigned?.length ? t.assigned.map(id => nameOf.get(id) ?? '?').join(', ') : t.pic ?? '');
  const barLabel = (t: GanttRow) => (group === 'tim' ? t.project : picText(t));

  // Helper: off-day start/finish reasons
  const offOf = (t: GanttRow) => {
    if (t.unscheduled) return { s: null as string | null, f: null as string | null };
    const { start, finish } = barDates(t);
    return { s: offDayReason(start, wpw, holidays, holidayNames), f: offDayReason(finish, wpw, holidays, holidayNames) };
  };

  return (
    <div className={`ph-cg${cutOn && canPlan ? ' ph-cg-cut' : ''}${canPlan ? ' ph-cg-edit' : ''}`} onClick={() => setSelectedLink(null)}>
      {/* ── MAIN TOP SPLIT: Left Grid | Splitter | Timeline | Optional Hours Panel ── */}
      <div className="ph-cg-main">
        {/* LEFT GRID */}
        <div className="ph-cg-grid" style={{ width: gridW }}>
          <div className="ph-cg-ghead">
            <div className="ph-cg-col col-text">Pekerjaan</div>
            <div className="ph-cg-col col-pic">PIC</div>
            <div className="ph-cg-col col-dt">Mulai</div>
            <div className="ph-cg-col col-dt">Selesai</div>
            <div className="ph-cg-col col-dur">Durasi</div>
            <div className="ph-cg-col col-hrs">Jam</div>
            {showStatusCol && <div className="ph-cg-col col-st">Status</div>}
            {showSlackCol && <div className="ph-cg-col col-sl">Slack</div>}
          </div>
          <div className="ph-cg-gbody" ref={gridBodyRef} onWheel={forwardWheelY}>
            <div style={{ minHeight: totalH }}>
              {displayRows.map(dr => {
                if (dr.kind === 'group') {
                  return (
                    <div key={dr.id} className="ph-cg-row is-group" style={{ height: ROW_H }} onClick={() => onToggleGroup(dr.id)}>
                      <div className="ph-cg-col col-text">
                        <button type="button" className="ph-cg-twisty" aria-label={dr.collapsed ? 'Buka grup' : 'Tutup grup'}>
                          {dr.collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                        </button>
                        <span className="ph-lane">
                          {dr.avatar && <span className="ph-av" style={{ background: dr.avatar.color }}>{dr.avatar.text}</span>}
                          <b>{dr.title}</b>
                          {dr.isDemo && <span className="ph-demo-tag" title="Proyek demo untuk mencoba Rencana; tidak tampil di TV">DEMO</span>}
                          {dr.meta && <span className="ph-lane-meta">{dr.meta}</span>}
                        </span>
                      </div>
                      <div className="ph-cg-col col-pic" />
                      <div className="ph-cg-col col-dt">{dr.start ? fmtDate(dr.start) : ''}</div>
                      <div className="ph-cg-col col-dt">{dr.finish ? fmtDate(dr.finish) : ''}</div>
                      <div className="ph-cg-col col-dur" />
                      <div className="ph-cg-col col-hrs">{dr.alloc > 0 ? `${Math.round(dr.actual)} / ${nfL.format(dr.alloc)} h` : ''}</div>
                      {showStatusCol && <div className="ph-cg-col col-st" />}
                      {showSlackCol && <div className="ph-cg-col col-sl" />}
                    </div>
                  );
                }

                const t = dr.row;
                const tid = String(t.id);
                const { start, finish } = barDates(t);
                const off = offOf(t);
                const dur = start && finish && !t.unscheduled ? taskWorkdays({ ...t, start_date: toLocal(start), end_date: exclusiveEnd(finish) }, wpw, holidays) : 0;
                const h = health.get(tid);
                const sl = slack.get(tid);
                const editable = canPlan && t.source === 'plan' && !!t.task_id;
                const dateEditable = editable && !t.unscheduled && t.kind !== 'done';
                const isEditing = (c: InlineEdit['col']) => inlineEdit?.rowId === tid && inlineEdit.col === c;
                const isDrop = dropRowId === tid;
                const isFlash = flashRowId === tid;

                return (
                  <div
                    key={tid}
                    className={`ph-cg-row${isDrop ? ' ph-rg-drop' : ''}${isFlash ? ' ph-rg-flash' : ''}`}
                    style={{ height: ROW_H }}
                    onDoubleClick={() => onOpenEditor(tid)}
                    onDragOver={e => onRowDragOver(e, t)}
                    onDragLeave={() => setDropRowId(cur => (cur === tid ? null : cur))}
                    onDrop={e => onRowDrop(e, t)}
                  >
                    <div className="ph-cg-col col-text is-child" title={`${t.text} — klik untuk gulir ke bar`} onClick={() => performScrollToRow(tid, undefined, { vertical: false })}>{t.text}</div>
                    <div className="ph-cg-col col-pic" onClick={() => performScrollToRow(tid, undefined, { vertical: false })}>
                      {t.assigned?.length ? (
                        <span className="ph-pics" title={picText(t)} aria-label={`PIC: ${picText(t)}`}>
                          {t.assigned.slice(0, 3).map(id => (
                            <span key={id} className="ph-av" style={{ background: colorOf.get(id) ?? '#64748b' }}>{initials(nameOf.get(id) ?? '?')}</span>
                          ))}
                          {t.assigned.length > 3 && <span className="ph-av ph-av-more">+{t.assigned.length - 3}</span>}
                        </span>
                      ) : t.pic ? (
                        <span className="ph-pics" title={`Terakhir mencatat jam di Weave (${t.pic}); belum ditugaskan di plan`}>
                          <span className="ph-av ph-av-log">{initials(t.pic)}</span>
                        </span>
                      ) : null}
                    </div>
                    <div className={`ph-cg-col col-dt${dateEditable ? ' is-ed' : ''}`} onClick={() => dateEditable && !isEditing('start') && openInline(t, 'start')}>
                      {isEditing('start') ? (
                        <input type="date" className="ph-ie" autoFocus value={inlineEdit!.value}
                          onChange={e => setInlineEdit({ ...inlineEdit!, value: e.target.value })}
                          onBlur={() => commitInline(inlineEdit!)}
                          onKeyDown={e => { if (e.key === 'Enter') commitInline(inlineEdit!); if (e.key === 'Escape') setInlineEdit(null); }} />
                      ) : !t.unscheduled && start ? (
                        <>{fmtDate(start)}{off.s && <span className="ph-off" title={`Mulai di hari tidak kerja: ${off.s}`}>●</span>}</>
                      ) : ''}
                    </div>
                    <div className={`ph-cg-col col-dt${dateEditable ? ' is-ed' : ''}`} onClick={() => dateEditable && !isEditing('finish') && openInline(t, 'finish')}>
                      {isEditing('finish') ? (
                        <input type="date" className="ph-ie" autoFocus value={inlineEdit!.value} min={start ?? undefined}
                          onChange={e => setInlineEdit({ ...inlineEdit!, value: e.target.value })}
                          onBlur={() => commitInline(inlineEdit!)}
                          onKeyDown={e => { if (e.key === 'Enter') commitInline(inlineEdit!); if (e.key === 'Escape') setInlineEdit(null); }} />
                      ) : !t.unscheduled && finish ? (
                        <>{fmtDate(finish)}{off.f && <span className="ph-off" title={`Selesai di hari tidak kerja: ${off.f}`}>●</span>}</>
                      ) : ''}
                    </div>
                    <div className={`ph-cg-col col-dur${dateEditable ? ' is-ed' : ''}`} onClick={() => dateEditable && !isEditing('dur') && openInline(t, 'dur')}>
                      {isEditing('dur') ? (
                        <input type="number" className="ph-ie" min={1} max={2000} step={1} autoFocus value={inlineEdit!.value}
                          onChange={e => setInlineEdit({ ...inlineEdit!, value: e.target.value })}
                          onBlur={() => commitInline(inlineEdit!)}
                          onKeyDown={e => { if (e.key === 'Enter') commitInline(inlineEdit!); if (e.key === 'Escape') setInlineEdit(null); }} />
                      ) : dur > 0 ? `${dur} hr` : ''}
                    </div>
                    <div className={`ph-cg-col col-hrs${editable ? ' is-ed' : ''}`} onClick={() => editable && !isEditing('hours') && openInline(t, 'hours')}>
                      {isEditing('hours') ? (
                        <input type="number" className="ph-ie" min={0} max={100000} step={0.5} autoFocus value={inlineEdit!.value}
                          onChange={e => setInlineEdit({ ...inlineEdit!, value: e.target.value })}
                          onBlur={() => commitInline(inlineEdit!)}
                          onKeyDown={e => { if (e.key === 'Enter') commitInline(inlineEdit!); if (e.key === 'Escape') setInlineEdit(null); }} />
                      ) : t.alloc != null ? `${Math.round(Number(t.actual) || 0)} / ${nfL.format(Number(t.alloc) || 0)} h` : t.hours ?? ''}
                    </div>
                    {showStatusCol && (
                      <div className="ph-cg-col col-st">
                        {h && (
                          <span className="ph-his">
                            {h.status === 'lewat' && <span className="ph-hi ph-hi-lewat" title={`Tergelincir ${h.days} hari kerja`}>{h.days ? `+${h.days} hr` : 'lewat'}</span>}
                            {h.status === 'mepet' && <span className="ph-hi ph-hi-mepet" title={`Sisa ${h.days} hari kerja sebelum plan finish`}>mepet</span>}
                            {h.status === 'aman' && <span className="ph-hi ph-hi-aman">aman</span>}
                            {h.status === 'selesai' && <span className="ph-hi ph-hi-aman">selesai</span>}
                            {h.over && <span className="ph-hi ph-hi-over" title="PIC bentrok">beban</span>}
                            {h.signals.map(sg => (
                              <span key={sg.id} className={`ph-sig ph-sig-${sg.kind}`} title={`${SIGNAL_LABEL[sg.kind] ?? sg.kind}${sg.note ? `: ${sg.note}` : ''}`}>
                                {(SIGNAL_LABEL[sg.kind] ?? sg.kind).split(' ')[0]}
                              </span>
                            ))}
                          </span>
                        )}
                      </div>
                    )}
                    {showSlackCol && (
                      <div className="ph-cg-col col-sl">
                        {sl != null && (
                          <span className={sl < 0 ? 'ph-rg-neg' : ''} title={sl < 0 ? `Tanggal melanggar link/constraint ${-sl} hari kerja` : `Slack ${sl} hari kerja`}>
                            {sl} hr
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* VERTICAL SPLITTER */}
        <div className="ph-cg-splitter" onPointerDown={startResizeGrid} role="separator" aria-orientation="vertical" title="Geser lebar kolom" />

        {/* RIGHT TIMELINE */}
        <div className="ph-cg-tl">
          {/* 2-TIER STICKY SCALE HEADER */}
          <div className="ph-cg-thead" ref={tlHeadRef}>
            <div className="ph-cg-scale-wrap" style={{ width: tl.totalWidth }}>
              <div className="ph-cg-scale-row top">
                {tl.topCells.map(c => (
                  <div key={c.key} className="ph-cg-scell" style={{ left: c.left, width: c.width }}>{c.label}</div>
                ))}
              </div>
              <div className="ph-cg-scale-row bot">
                {tl.bottomCells.map(c => {
                  const isOff = (zoom === 'hari' || zoom === 'minggu') && !isWorkday(c.start, wpw, holidays);
                  const isTod = c.start <= today && today < c.end;
                  return (
                    <div key={c.key} className={`ph-cg-scell${isOff ? ' is-off' : ''}${isTod ? ' is-today' : ''}`} style={{ left: c.left, width: c.width }}>
                      {c.label}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* TIMELINE BODY (Canonical Scroll Container) */}
          <div className="ph-cg-tbody" ref={tlBodyRef} onScroll={syncFromTimeline} onMouseLeave={() => { setTooltip(null); setCutHover(null); }}>
            <div className="ph-cg-canvas" ref={canvasRef} style={{ width: tl.totalWidth, height: totalH }}>
              {/* Vertical grid lines (bottom cells) */}
              {tl.bottomCells.map(c => (
                <div key={c.key} className="ph-cg-vline" style={{ left: c.left, width: c.width }} />
              ))}

              {/* Off-day shading (weekends + holidays) */}
              {offBands.map(b => (
                <div key={b.key} className="ph-cg-offband" style={{ left: b.left, width: b.width }} />
              ))}

              {/* Row stripes + drag-drop targets */}
              {displayRows.map((dr, i) => (
                <div
                  key={`bg-${dr.id}`}
                  className={`ph-cg-trow${dr.kind === 'group' ? ' is-group' : ''}${dropRowId === dr.id ? ' ph-rg-drop' : ''}${flashRowId === dr.id ? ' ph-rg-flash' : ''}`}
                  style={{ top: i * ROW_H, height: ROW_H }}
                  onDragOver={dr.kind === 'task' ? e => onRowDragOver(e, dr.row) : undefined}
                  onDragLeave={dr.kind === 'task' ? () => setDropRowId(cur => (cur === dr.id ? null : cur)) : undefined}
                  onDrop={dr.kind === 'task' ? e => onRowDrop(e, dr.row) : undefined}
                />
              ))}

              {/* Today marker line */}
              {todayX >= 0 && todayX <= tl.totalWidth && (
                <div className="ph-cg-today" style={{ left: todayX }}>
                  <span>Hari ini</span>
                </div>
              )}

              {/* Active drag highlight band & floating dates pill */}
              {drag && (() => {
                const idx = rowIndexMap.get(drag.rowId);
                if (idx == null) return null;
                const lx = dateToX(tl.start, drag.curStart, tl.pxPerDay);
                const rw = Math.max(tl.pxPerDay, dateToX(tl.start, addDays(drag.curFinish, 1), tl.pxPerDay) - lx);
                return (
                  <div className="ph-rg-dragpos">
                    <div className="row" style={{ top: idx * ROW_H, height: ROW_H }} />
                    <div className="band" style={{ left: lx, width: rw }} />
                    <div className="lbl" style={{ left: lx, top: Math.max(2, idx * ROW_H - 18) }}>
                      {fmtDate(drag.curStart)} – {fmtDate(drag.curFinish)}
                    </div>
                  </div>
                );
              })()}

              {/* SVG Layer: Dependency Arrows + Live Link Drag + Progress Line */}
              <svg className="ph-cg-svg" width={tl.totalWidth} height={totalH}>
                <defs>
                  <marker id="ph-cg-arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0,1 L7,4 L0,7 z" fill="var(--ph-muted)" />
                  </marker>
                  <marker id="ph-cg-arr-crit" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0,1 L7,4 L0,7 z" fill="var(--ph-red)" />
                  </marker>
                </defs>
                {linkPaths.map(lp => (
                  <g
                    key={lp.link.id}
                    className={`ph-cg-link${lp.critical ? ' is-crit' : ''}${canPlan ? ' is-edit' : ''}`}
                    onClick={e => {
                      if (!canPlan) return;
                      e.stopPropagation();
                      const rect = canvasRef.current?.getBoundingClientRect();
                      setSelectedLink({ link: lp.link, x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) });
                    }}
                  >
                    <path d={lp.d} className="hit" />
                    <path d={lp.d} className="vis" markerEnd={lp.critical ? 'url(#ph-cg-arr-crit)' : 'url(#ph-cg-arr)'} />
                  </g>
                ))}
                {linkDrag && (
                  <line x1={linkDrag.x1} y1={linkDrag.y1} x2={linkDrag.x2} y2={linkDrag.y2} className="ph-cg-link-draft" />
                )}
                {progLineOn && progSegments.map(s => (
                  <polyline key={s.key} points={`${s.x1},${s.y1} ${s.x2},${s.y2} ${s.x3},${s.y3}`} className={`ph-cg-prog ${s.cls}`} />
                ))}
              </svg>

              {/* Bars, Baselines, Slack, Deadlines, Split Pauses */}
              {displayRows.map((dr, idx) => {
                const top = idx * ROW_H;

                if (dr.kind === 'group') {
                  if (!dr.start || !dr.finish) return null;
                  const bx = dateToX(tl.start, dr.start, tl.pxPerDay);
                  const bw = Math.max(8, dateToX(tl.start, addDays(dr.finish, 1), tl.pxPerDay) - bx);
                  return (
                    <div key={`bar-${dr.id}`} className="ph-cg-sumbar" style={{ left: bx, top: top + 12, width: bw }}>
                      <i style={{ width: `${Math.round(Math.min(1, Math.max(0, dr.progress)) * 100)}%` }} />
                    </div>
                  );
                }

                const t = dr.row;
                const tid = String(t.id);
                const { start, finish } = barDates(t);
                if (t.unscheduled || !start || !finish) return null;
                const bx = dateToX(tl.start, start, tl.pxPerDay);
                const bw = Math.max(10, dateToX(tl.start, addDays(finish, 1), tl.pxPerDay) - bx);
                const bl = baselines.get(tid);
                const off = offOf(t);
                const editable = canPlan && t.source === 'plan' && !!t.task_id && t.kind !== 'done';
                const isCrit = criticalOn && criticalTasks.has(tid);
                const slVal = slack.get(tid) ?? 0;
                const pcCls = colorBy === 'pic' ? ` ph-pc ph-pc-${t.assigned?.length ? pcIndex.get(t.assigned[0]) ?? 'x' : 'x'}` : '';
                const barCls = `ph-cg-bar ph-g-${t.kind ?? 'none'}${t.source === 'mpp' ? ' ph-g-mpp' : ''}${pcCls}`
                  + (lockOn && bl && t.task_id ? ' ph-rg-locked' : '')
                  + (focusItems.has(tid) ? ' ph-rg-focus' : '')
                  + (isCrit ? ' is-crit' : '')
                  + (off.s ? ' ph-rg-off-s' : '') + (off.f ? ' ph-rg-off-f' : '')
                  + (editable && !cutOn ? ' is-drag' : '')
                  + (dropRowId === tid ? ' ph-rg-drop' : '');
                const lbl = barLabel(t);
                const segs = t.segments && t.segments.length >= 2 && !(drag && drag.rowId === tid) ? pausesOf(t.segments) : [];

                // Deadline overrun shading
                const overrunLeft = deadlinesOn && bl && finish > bl.finish ? dateToX(tl.start, start > bl.finish ? start : addDays(bl.finish, 1), tl.pxPerDay) : null;
                const overrunRight = overrunLeft != null ? bx + bw : null;

                // Slack bar extension
                const slackEndIso = slackOn && slVal > 0 && !drag ? shiftWorkdays(finish, slVal, wpw, holidays) : null;
                const slackW = slackEndIso ? dateToX(tl.start, addDays(slackEndIso, 1), tl.pxPerDay) - (bx + bw) : 0;

                return (
                  <div key={`wrap-${tid}`}>
                    {/* Baseline bar underneath */}
                    {baselineOn && bl && (
                      <div
                        className="ph-cg-baseline"
                        style={{
                          left: dateToX(tl.start, bl.start, tl.pxPerDay),
                          top: top + BAR_TOP + BAR_H + 3,
                          width: Math.max(4, dateToX(tl.start, addDays(bl.finish, 1), tl.pxPerDay) - dateToX(tl.start, bl.start, tl.pxPerDay)),
                        }}
                        title={`Baseline: ${fmtDate(bl.start)} – ${fmtDate(bl.finish)}`}
                      />
                    )}

                    {/* Deadline vertical marker flag */}
                    {deadlinesOn && bl && (
                      <div
                        className="ph-cg-deadline"
                        style={{ left: dateToX(tl.start, addDays(bl.finish, 1), tl.pxPerDay), top: top + 3, height: ROW_H - 6 }}
                        title={`Tenggat (baseline finish): ${fmtDate(bl.finish)}`}
                      />
                    )}

                    {/* Slack dashed bar */}
                    {slackOn && slackW >= 6 && (
                      <div className="ph-rg-slack" style={{ left: bx + bw, top: top + BAR_TOP, width: slackW, height: BAR_H }}>
                        <span>+{slVal} hr</span>
                      </div>
                    )}

                    {/* Left-side label */}
                    {labelPos === 'kiri' && lbl && (
                      <div className="ph-cg-side-lbl left" style={{ left: bx - 8, top: top + BAR_TOP, height: BAR_H }}>{lbl}</div>
                    )}

                    {/* Main Task Bar */}
                    <div
                      data-bar-id={tid}
                      className={barCls}
                      style={{ left: bx, top: top + BAR_TOP, width: bw, height: BAR_H }}
                      onPointerDown={e => startBarDrag(e, t, 'move')}
                      onMouseMove={e => onBarMouseMove(e, t, idx)}
                      onMouseLeave={() => { setTooltip(null); setCutHover(null); }}
                      onClick={e => {
                        if (Date.now() - dragEndedAt.current < 260) return;
                        if (cutOn && canPlan && t.source === 'plan' && t.task_id && t.kind !== 'done') {
                          e.stopPropagation();
                          const rect = canvasRef.current?.getBoundingClientRect();
                          if (rect) onCutRow(tid, xToDate(tl.start, e.clientX - rect.left, tl.pxPerDay));
                        }
                      }}
                      onDoubleClick={e => { e.stopPropagation(); onOpenEditor(tid); }}
                    >
                      {/* Progress inner fill */}
                      <div className="ph-cg-progfill" style={{ width: `${Math.round(Math.min(1, Math.max(0, Number(t.progress) || 0)) * 100)}%` }} />

                      {/* Split pause bridges */}
                      {segs.map((ps, pi) => {
                        const pl = dateToX(tl.start, ps.start, tl.pxPerDay) - bx;
                        const pw = Math.max(4, dateToX(tl.start, addDays(ps.finish, 1), tl.pxPerDay) - bx - pl);
                        return (
                          <div key={pi} className="ph-rg-pause" style={{ left: pl, top: -1, width: pw, height: BAR_H + 2 }} title={`Jeda ${fmtDate(ps.start)} – ${fmtDate(ps.finish)}`} />
                        );
                      })}

                      {/* In-bar label */}
                      {labelPos === 'dalam' && lbl && <span className="ph-cg-blbl">{lbl}</span>}

                      {/* Resize handles */}
                      {editable && !cutOn && (
                        <>
                          <div className="ph-cg-rz left" onPointerDown={e => startBarDrag(e, t, 'resize-start')} />
                          <div className="ph-cg-rz right" onPointerDown={e => startBarDrag(e, t, 'resize-end')} />
                        </>
                      )}

                      {/* Link connector ports */}
                      {canPlan && t.source === 'plan' && !!t.task_id && !cutOn && (
                        <>
                          <div
                            data-link-port="start"
                            data-bar-id={tid}
                            className={`ph-cg-port left${linkDrag?.targetId === tid && linkDrag.targetSide === 'start' ? ' is-hit' : ''}`}
                            title="Tarik untuk membuat link dari Awal"
                            onPointerDown={e => startLinkDrag(e, t, 'start', bx, top + BAR_TOP + BAR_H / 2)}
                          />
                          <div
                            data-link-port="end"
                            data-bar-id={tid}
                            className={`ph-cg-port right${linkDrag?.targetId === tid && linkDrag.targetSide === 'end' ? ' is-hit' : ''}`}
                            title="Tarik untuk membuat link dari Selesai"
                            onPointerDown={e => startLinkDrag(e, t, 'end', bx + bw, top + BAR_TOP + BAR_H / 2)}
                          />
                        </>
                      )}
                    </div>

                    {/* Deadline overrun hatch */}
                    {overrunLeft != null && overrunRight != null && overrunRight > overrunLeft && (
                      <div className="ph-rg-overrun" style={{ left: overrunLeft, top: top + BAR_TOP, width: overrunRight - overrunLeft, height: BAR_H }} />
                    )}

                    {/* Right-side label */}
                    {labelPos === 'kanan' && lbl && (
                      <div className="ph-cg-side-lbl right" style={{ left: bx + bw + 8, top: top + BAR_TOP, height: BAR_H }}>{lbl}</div>
                    )}
                  </div>
                );
              })}

              {/* Scissors hover preview */}
              {cutHover && cutOn && canPlan && (
                <div
                  className="ph-cut-prev"
                  style={{ display: 'block', transform: `translate(${Math.round(cutHover.x)}px, ${cutHover.rowIndex * ROW_H + BAR_TOP - 6}px)`, height: BAR_H + 12 }}
                >
                  <i className="ln" />
                  <b className="ic"><Scissors size={12} /></b>
                  <span className="lb">jeda {cutDays} hr · {fmtDate(cutHover.atIso)}</span>
                </div>
              )}

              {/* Cut opening animation */}
              {cutAnim && (
                <div className="ph-cut-open ph-cg-cut-anim" style={{ left: cutAnim.left, top: cutAnim.top, width: cutAnim.width, height: BAR_H + 6 }} />
              )}

              {/* Link delete popover */}
              {selectedLink && canPlan && (
                <div className="ph-cg-linkpop" style={{ left: Math.max(8, selectedLink.x - 80), top: Math.max(8, selectedLink.y + 10) }} onClick={e => e.stopPropagation()}>
                  <span>{LINK_LABEL[selectedLink.link.type] ?? 'Link'}{selectedLink.link.lag ? ` (${selectedLink.link.lag > 0 ? '+' : ''}${selectedLink.link.lag} hr)` : ''}</span>
                  <button type="button" className="ph-chip ph-cg-delbtn" onClick={() => { onDeleteLink(selectedLink.link.id); setSelectedLink(null); }}>Hapus link</button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* OPTIONAL PINNED RIGHT HOURS PANEL */}
        {hoursPanel && (
          <div className="ph-cg-hours">
            <div className="ph-cg-hhead">
              <div>Alokasi</div><div>Tercatat</div><div>Sisa</div><div>%</div>
            </div>
            <div className="ph-cg-hbody" ref={hoursBodyRef} onWheel={forwardWheelY}>
              <div style={{ minHeight: totalH }}>
                {displayRows.map(dr => {
                  const c = dr.kind === 'group' ? hoursCells(dr.alloc, dr.actual) : hoursCells(dr.row.alloc, dr.row.actual);
                  return (
                    <div key={`hr-${dr.id}`} className={`ph-cg-hrow${dr.kind === 'group' ? ' is-group' : ''}`} style={{ height: ROW_H }}>
                      <div>{c ? nfL.format(c.alloc) : ''}</div>
                      <div className={c?.over ? 'ph-rg-neg' : ''}>{c ? nfL.format(c.actual) : ''}</div>
                      <div>{c ? nfL.format(c.left) : ''}</div>
                      <div className={c?.over ? 'ph-rg-neg' : ''}>{c && c.pct != null ? `${Math.round(c.pct * 100)}%` : ''}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── OPTIONAL BOTTOM PERSON LOAD HISTOGRAM (Aligned Horizontally with Timeline) ── */}
      {loadOn && (
        <div className="ph-cg-res">
          <div className="ph-cg-rgrid" style={{ width: gridW }}>
            <div className="ph-cg-rhead">
              <div className="col-who">Orang</div>
              <div className="col-num">Puncak</div>
              <div className="col-num">Bentrok</div>
            </div>
            <div className="ph-cg-rgbody" ref={resGridBodyRef} onWheel={forwardResWheel}>
              {members.map(m => {
                const pk = peak(loads, m.id, today);
                const overDays = [...(loads.get(m.id) ?? [])].filter(([d, c]) => d >= today && c.hours > hpd + 1e-9).length;
                return (
                  <div key={m.id} className="ph-cg-rrow" style={{ height: RES_ROW_H }}>
                    <div className="col-who">
                      <span className="ph-lane">
                        <span className="ph-av" style={{ background: colorOf.get(m.id) ?? '#64748b' }}>{initials(m.name)}</span>
                        <b>{m.name}</b>
                      </span>
                    </div>
                    <div className="col-num">{pk ? <span className={pk > hpd ? 'ph-rg-neg' : ''}>{nfL.format(pk)} j</span> : <span className="ph-muted">–</span>}</div>
                    <div className="col-num">{overDays ? <span className="ph-rg-neg">{overDays} hari</span> : <span className="ph-muted">0</span>}</div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="ph-cg-rsep" />

          <div className="ph-cg-rchart">
            <div className="ph-cg-rchead" ref={resHeadRef}>
              <div style={{ width: tl.totalWidth, height: 30, position: 'relative' }}>
                {tl.bottomCells.map(c => (
                  <div key={`rh-${c.key}`} className="ph-cg-scell" style={{ left: c.left, width: c.width }}>{c.label}</div>
                ))}
              </div>
            </div>
            <div className="ph-cg-rcbody" ref={resBodyRef} onScroll={syncFromResBody} onWheel={forwardResWheel}>
              <div style={{ width: tl.totalWidth, height: members.length * RES_ROW_H, position: 'relative' }}>
                {todayX >= 0 && todayX <= tl.totalWidth && <div className="ph-cg-today-thin" style={{ left: todayX }} />}
                {members.map((m, mi) => {
                  const capY = Math.round((1 - hpd / (hpd * 2)) * (RES_ROW_H - 6)) + 3;
                  return (
                    <div key={`rc-${m.id}`} className="ph-cg-histr" style={{ top: mi * RES_ROW_H, height: RES_ROW_H }}>
                      <div className="ph-cg-capline" style={{ top: capY }} />
                      {tl.bottomCells.map(c => {
                        const workDays = capacity(c.start, c.end, wpw, holidays, 1);
                        if (!workDays) return null;
                        const cl = cellLoad(loads, m.id, c.start, c.end);
                        if (!cl.hours) return null;
                        const avg = cl.hours / workDays;
                        let over = false;
                        for (const [d, x] of loads.get(m.id) ?? []) {
                          if (d >= c.start && d < c.end && x.hours > hpd + 1e-9 && isWorkday(d, wpw, holidays)) { over = true; break; }
                        }
                        const pctH = Math.min(1, avg / (hpd * 2));
                        const barPx = Math.max(3, Math.round(pctH * (RES_ROW_H - 6)));
                        const tip = `${m.name} (${fmtDate(c.start)}): ${nfL.format(cl.hours)} j dari ${nfL.format(workDays * hpd)} j`;
                        return (
                          <div key={c.key} className={`ph-cg-hbar${over ? ' is-over' : ''}`} style={{ left: c.left + 1, width: Math.max(2, c.width - 2), height: barPx }} title={tip}>
                            {c.width >= 24 && !['kuartal', 'tahun'].includes(zoom) && <span>{nfL.format(cl.hours)}</span>}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {hoursPanel && <div className="ph-cg-rhpad" />}
        </div>
      )}

      {/* ── FLOATING HOVER TOOLTIP ── */}
      {tooltip && !drag && !linkDrag && (() => {
        const t = tooltip.row;
        const { start, finish } = barDates(t);
        const bl = baselines.get(String(t.id));
        const off = offOf(t);
        const ct = t.constraint_type;
        const cDate = isoDay(t.constraint_date);
        const showCt = t.source === 'plan' && ct && ct !== 'asap' && !(t.anchor && ct === 'snet' && cDate === t.anchor);
        const slip = bl && finish && finish > bl.finish ? workdaysBetween(bl.finish, finish, wpw, holidays) : 0;
        const left = typeof window !== 'undefined' ? Math.min(window.innerWidth - 320, tooltip.x + 14) : tooltip.x + 14;
        const top = typeof window !== 'undefined' ? Math.min(window.innerHeight - 200, tooltip.y + 14) : tooltip.y + 14;
        return (
          <div className="ph-cg-tip" style={{ left: Math.max(12, left), top: Math.max(12, top) }}>
            <b>{t.text}</b>
            <div>{t.unscheduled || !start || !finish ? 'Belum bertanggal' : `${fmtDate(start)} – ${fmtDate(finish)}`}</div>
            <div>PIC: {picText(t) || '–'}{!t.assigned?.length && t.pic ? ' (log Weave)' : ''} · Jam {t.hours} · progress {Math.round((t.progress || 0) * 100)}% (Log Harian)</div>
            {t.mpp && (
              <div>MS Project: {Math.round(t.mpp.pct * 100)}% per {fmtDate(t.mpp.date)}{t.mpp.prev != null ? ` (minggu lalu ${Math.round(t.mpp.prev * 100)}%)` : ''}</div>
            )}
            <div>Status: {KIND_LABEL[t.kind] ?? ''}</div>
            {showCt && <div>Constraint: {CONSTRAINT_LABEL[ct] ?? ct} {cDate ? fmtDate(cDate) : ''}</div>}
            {bl && (
              <div>
                Tenggat (finish baseline): {fmtDate(bl.finish)}
                {slip > 0 && <> · <b>lewat {slip} hari kerja</b></>}
              </div>
            )}
            {off.s && <div><span className="ph-off">●</span> Mulai di hari tidak kerja: {off.s}</div>}
            {off.f && <div><span className="ph-off">●</span> Selesai di hari tidak kerja: {off.f}</div>}
            <div className="src">{t.source === 'plan' ? 'Plan Weave' : 'Tanggal MS Project (upload terakhir)'}</div>
          </div>
        );
      })()}
    </div>
  );
});

export default CustomGantt;
