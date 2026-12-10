// Weave → MS Project (owner 8 Dec 2026: "my boss can see on his MPP the changes: the deadline, the duration, the PIC").
// The PM's own XML is changed in place, only where Weave differs: everything else in the file stays byte for byte, so it
// opens in MS Project as his schedule with Weave's dates, durations, deadlines, PICs and hours. He saves it as his next
// revision (.mpp). Per work type, on the MS Project tasks the import mapped to it (a summary = its working tasks; two
// types on one task, PLC + HMI in "Automation Programming", are written together):
//   dates     all its tasks shift by the same number of working days to Weave's start, the one that ends last is
//             stretched or shortened to Weave's finish; a moved task gets "Start No Earlier Than" its new start, as MS
//             Project does when a date is typed, so MS Project keeps it when it recalculates
//   deadline  Weave's deadline (the baseline finish) on the task that ends last
//   people    Weave's PICs replace the Automation people on its tasks (other resources stay); hours = Weave's allocated
//             hours, split by working days and by person; people missing in the file are added as resources
//   progress  % complete from Weave (approved progress)
//   tag       Text1 "Weave Tipe" = the type number(s), so the next import maps by number (MSPROJECT-CONVENTIONS rule 4)
//   columns   Weave's plan in columns of its own on every mapped task: Start10 "Weave Mulai", Finish10 "Weave Selesai",
//             Text10 "Weave PIC", Number10 "Weave Jam" (fields the PM's files do not use)
// A task already started in MS Project (it has an actual start) keeps its dates and assignments: MS Project ignores new
// dates there and drops its progress when people are added (checked in MS Project on 8 Dec). Weave's plan for it is in
// the Weave columns, and the preview says so.
// MSPDI is strict about the order of elements, so new elements go in MS Project's own order (taken from its files).
import { type MsFile, type MsTask } from './msproject';
import { type PhDiscipline } from './discipline';
import { isWorkday } from './rencanaLoad';

export type WeaveType = { slot: number; start: string | null; finish: string | null; hours: number;
  people: { name: string; full_name: string }[]; deadline: string | null; progress: number };
export type WriteProject = { label: string; root: number; tasksBySlot: Record<number, number[]>; weave: WeaveType[] };
// wpw / holidays: only for a file without a calendar; otherwise the file's own calendar counts the working days.
export type WriteOptions = { dates: boolean; deadline: boolean; people: boolean; progress: boolean; tag: boolean; columns?: boolean;
  wpw: number; holidays: Set<string>; automation: string[]; discipline?: PhDiscipline };   // automation: every person's names of this discipline (their assignments are Weave's)
export type WriteChange = { project: string; slots: number[]; uid: number; task: string; field: string; from: string; to: string };

const TASK_ORDER = ['UID', 'GUID', 'ID', 'Name', 'Active', 'Manual', 'Type', 'IsNull', 'CreateDate', 'Contact', 'WBS', 'OutlineNumber', 'OutlineLevel',
  'Priority', 'Start', 'Finish', 'Duration', 'ManualStart', 'ManualFinish', 'ManualDuration', 'DurationFormat', 'FreeformDurationFormat', 'Work',
  'Stop', 'Resume', 'ResumeValid', 'EffortDriven', 'Recurring', 'OverAllocated', 'Estimated', 'Milestone', 'Summary', 'DisplayAsSummary', 'Critical',
  'IsSubproject', 'IsSubprojectReadOnly', 'ExternalTask', 'EarlyStart', 'EarlyFinish', 'LateStart', 'LateFinish', 'StartVariance', 'FinishVariance',
  'WorkVariance', 'FreeSlack', 'TotalSlack', 'StartSlack', 'FinishSlack', 'FixedCost', 'FixedCostAccrual', 'PercentComplete', 'PercentWorkComplete',
  'Cost', 'OvertimeCost', 'OvertimeWork', 'ActualStart', 'ActualFinish', 'ActualDuration', 'ActualCost', 'ActualOvertimeCost', 'ActualWork',
  'ActualOvertimeWork', 'RegularWork', 'RemainingDuration', 'RemainingCost', 'RemainingWork', 'RemainingOvertimeCost', 'RemainingOvertimeWork', 'ACWP',
  'CV', 'ConstraintType', 'CalendarUID', 'ConstraintDate', 'Deadline', 'LevelAssignments', 'LevelingCanSplit', 'LevelingDelay', 'LevelingDelayFormat',
  'PreLeveledStart', 'PreLeveledFinish', 'Hyperlink', 'HyperlinkAddress', 'HyperlinkSubAddress', 'IgnoreResourceCalendar', 'Notes', 'HideBar', 'Rollup',
  'BCWS', 'BCWP', 'PhysicalPercentComplete', 'EarnedValueMethod'];
const NESTED = ['PredecessorLink', 'IsPublished', 'StatusManager', 'CommitmentStart', 'CommitmentFinish', 'CommitmentType', 'Baseline',
  'ExtendedAttribute', 'OutlineCode', 'TimephasedData'];
const TEXT1 = '188743731';
const TEXT2 = '188743732';
// MS Project's field ids (FieldNameToFieldConstant) and the names the columns get
const COLS = { start: '188743970', finish: '188743971', pic: '188743750', hours: '188743986' };
const DEFS = [
  { id: TEXT1, name: 'Text1', alias: 'Weave Tipe' }, { id: TEXT2, name: 'Text2', alias: 'Weave Process' },
  { id: COLS.start, name: 'Start10', alias: 'Weave Mulai' },
  { id: COLS.finish, name: 'Finish10', alias: 'Weave Selesai' }, { id: COLS.pic, name: 'Text10', alias: 'Weave PIC' },
  { id: COLS.hours, name: 'Number10', alias: 'Weave Jam' },
];
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hrs = (h: number) => { const m = Math.round(h * 60); return `PT${Math.floor(m / 60)}H${m % 60}M0S`; };
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

// ─── text-level XML edits (the file is MS Project's own: one <Task> per task, never nested) ───────────────
type Block = { start: number; end: number; text: string };
function blocks(xml: string, tag: string, from = 0, to = xml.length): Block[] {
  const out: Block[] = [], open = `<${tag}>`, close = `</${tag}>`;
  for (let i = xml.indexOf(open, from); i >= 0 && i < to; i = xml.indexOf(open, i + 1)) {
    const e = xml.indexOf(close, i);
    if (e < 0 || e > to) break;
    out.push({ start: i, end: e + close.length, text: xml.slice(i, e + close.length) });
  }
  return out;
}
const field = (block: string, tag: string) => { const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(block); return m ? m[1] : null; };
// The simple fields of a task come before its nested parts (links, baselines, attributes, timephased data).
function headEnd(block: string) {
  let e = block.lastIndexOf('</Task>');
  for (const n of NESTED) { const i = block.indexOf(`<${n}>`); if (i >= 0 && i < e) e = i; }
  return e;
}
function setField(block: string, tag: string, value: string, order = TASK_ORDER): string {
  const he = headEnd(block), head = block.slice(0, he), rest = block.slice(he);
  const re = new RegExp(`<${tag}>[^<]*</${tag}>|<${tag}/>`);
  if (re.test(head)) return head.replace(re, `<${tag}>${value}</${tag}>`) + rest;
  const after = order.slice(order.indexOf(tag) + 1);
  let at = head.length;
  for (const n of after) { const i = head.indexOf(`<${n}>`); if (i >= 0 && i < at) at = i; }
  return head.slice(0, at) + `<${tag}>${value}</${tag}>` + head.slice(at) + rest;
}
function setText1(block: string, value: string): string { return setAttr(block, TEXT1, value); }
function setAttr(block: string, id: string, value: string): string {
  for (const ea of blocks(block, 'ExtendedAttribute')) {
    if (field(ea.text, 'FieldID') !== id) continue;
    const nv = /<Value>[^<]*<\/Value>/.test(ea.text) ? ea.text.replace(/<Value>[^<]*<\/Value>/, `<Value>${esc(value)}</Value>`)
      : ea.text.replace('</FieldID>', `</FieldID><Value>${esc(value)}</Value>`);
    return block.slice(0, ea.start) + nv + block.slice(ea.end);
  }
  const add = `<ExtendedAttribute><FieldID>${id}</FieldID><Value>${esc(value)}</Value></ExtendedAttribute>`;
  const tp = block.indexOf('<TimephasedData>');
  const at = tp >= 0 ? tp : block.lastIndexOf('</Task>');
  return block.slice(0, at) + add + block.slice(at);
}

// ─── the plan for each MS Project task ─────────────────────────────────────────────
type TaskPlan = { uid: number; slots: number[]; start?: string; finish?: string; days?: number; deadline?: string; percent?: number;
  people?: { name: string; full_name: string }[]; hours?: number; tag?: string;
  cols?: { start: string | null; finish: string | null; pic: string; hours: number } };

export function writeMsProject(xml: string, f: MsFile, projects: WriteProject[], o: WriteOptions): { xml: string; changes: WriteChange[]; notes: string[] } {
  const byUid = new Map(f.tasks.map(t => [t.uid, t]));
  const kidsOf = new Map<number, MsTask[]>();
  for (const t of f.tasks) if (t.parent != null) kidsOf.set(t.parent, [...(kidsOf.get(t.parent) ?? []), t]);
  const leavesOf = (uid: number): MsTask[] => {
    const t = byUid.get(uid);
    if (!t) return [];
    if (!t.summary) return [t];
    return (kidsOf.get(uid) ?? []).flatMap(k => leavesOf(k.uid));
  };
  const hpd = f.hoursPerDay || 8;
  const C = calendarOf(f, o);
  // a task's working days: its Duration, else its dates (a file without Duration)
  const wd = (t: MsTask) => t.durationH > 0 ? Math.round((t.durationH / hpd) * 100) / 100
    : t.start && t.finish && t.finish > t.start ? C.list(t.start, t.finish).length : 0;
  const plans = new Map<number, TaskPlan>();
  const notes: string[] = [];
  const label = new Map<number, string>();

  for (const p of projects) {
    // groups: types that share a task are written together
    const slots = Object.keys(p.tasksBySlot).map(Number).filter(s => p.tasksBySlot[s]?.length);
    const groupOf = new Map<number, number>(slots.map(s => [s, s]));
    const find = (s: number): number => (groupOf.get(s) === s ? s : find(groupOf.get(s)!));
    for (const a of slots) for (const b of slots) if (a < b && p.tasksBySlot[a].some(u => p.tasksBySlot[b].includes(u))) groupOf.set(find(b), find(a));
    const groups = new Map<number, number[]>();
    for (const s of slots) groups.set(find(s), [...(groups.get(find(s)) ?? []), s]);

    for (const gs of groups.values()) {
      const ws = gs.map(s => p.weave.find(w => w.slot === s)).filter((w): w is WeaveType => Boolean(w));
      if (!ws.length) continue;
      const tops = [...new Set(gs.flatMap(s => p.tasksBySlot[s]))].filter(u => byUid.has(u));
      const leaves = [...new Map(tops.flatMap(leavesOf).map(t => [t.uid, t])).values()].filter(t => t.start && t.finish);
      if (!leaves.length) continue;
      for (const t of leaves) label.set(t.uid, p.label);
      const starts = ws.map(w => w.start).filter((x): x is string => Boolean(x)).sort();
      const finishes = ws.map(w => w.finish).filter((x): x is string => Boolean(x)).sort();
      const target = { start: starts[0] ?? null, finish: finishes[finishes.length - 1] ?? null,
        hours: ws.reduce((s, w) => s + (Number(w.hours) || 0), 0),
        people: [...new Map(ws.flatMap(w => w.people).map(x => [x.name.toLowerCase(), x])).values()],
        deadline: ws.map(w => w.deadline).filter((x): x is string => Boolean(x)).sort().pop() ?? null,
        progress: (() => { const h = ws.reduce((s, w) => s + (Number(w.hours) || 0), 0);
          return h > 0 ? ws.reduce((s, w) => s + w.progress * (Number(w.hours) || 0), 0) / h : ws.reduce((s, w) => s + w.progress, 0) / ws.length; })() };
      const fStart = leaves.map(t => t.start!).sort()[0], fFinish = leaves.map(t => t.finish!).sort().pop()!;
      const last = leaves.filter(t => t.finish === fFinish);
      // dates: one shift in working days for all, the last stretched to Weave's finish (nothing when Weave = the file)
      const sameDates = target.start === fStart && target.finish === fFinish;
      const delta = target.start ? C.signed(fStart, target.start) : 0;
      const totalDays = leaves.reduce((s, t) => s + Math.max(0, wd(t)), 0);
      for (const t of leaves) {
        const tp: TaskPlan = plans.get(t.uid) ?? { uid: t.uid, slots: [] };
        tp.slots = [...new Set([...tp.slots, ...gs])];
        // work already done in MS Project is history: a finished task keeps its dates, a started one its start
        const done = Boolean(t.actualFinish) || t.percent >= 100, started = Boolean(t.actualStart);
        if (started && !done && ((o.dates && !sameDates) || (o.people && target.people.length)))
          notes.push(`${p.label} · ${t.name}: sudah berjalan di MS Project; jadwal dan PIC-nya tidak diubah (MS Project menghapus progress-nya), rencana Weave ada di kolom Weave.`);
        if (o.dates && target.start && target.finish && !sameDates && !done && !started) {
          let ns = delta ? C.shift(t.start!, delta) : t.start!;
          let days = Math.max(0, wd(t));
          if (last.includes(t)) {
            // the type ends on Weave's finish: the last task stretches or shrinks to it; one that would start after it
            // (Weave made the type shorter) starts there for a day; a closing milestone sits on it
            if (days === 0) { if (!started) ns = target.finish; }
            else if (target.finish >= ns) days = C.list(ns, target.finish).length;
            else if (!started) { ns = target.finish; days = 1; }
          }
          tp.start = ns; tp.days = days;
          tp.finish = days > 0 ? C.add(ns, Math.ceil(days)) : ns;
        }
        if (o.deadline && target.deadline && last.includes(t)) tp.deadline = target.deadline;
        if (o.progress) tp.percent = Math.round(Math.max(0, Math.min(1, target.progress)) * 100);
        if (o.people && target.people.length && target.hours > 0 && wd(t) > 0 && !started && !done) {
          tp.people = target.people;
          tp.hours = totalDays > 0 ? target.hours * Math.max(0, wd(t)) / totalDays : 0;
        }
        plans.set(t.uid, tp);
      }
      if (o.people && target.people.length && !(target.hours > 0)) notes.push(`${p.label} · tipe ${gs.join('+')}: PIC ${target.people.map(x => x.name).join(', ')} tanpa jam di Weave; assignment di MS Project tidak diubah, PIC-nya ada di kolom Weave PIC.`);
      if (o.people && !target.people.length && target.hours > 0) notes.push(`${p.label} · tipe ${gs.join('+')}: belum ada PIC di Weave, jamnya (${Math.round(target.hours)} j) tidak ditulis.`);
      if (o.tag || o.columns !== false) for (const u of tops) {
        const tp: TaskPlan = plans.get(u) ?? { uid: u, slots: [] };
        if (o.tag) tp.tag = [...new Set(gs.filter(s => p.tasksBySlot[s].includes(u)))].sort((a, b) => a - b).join(',');
        if (o.columns !== false) tp.cols = { start: target.start, finish: target.finish, pic: target.people.map(x => x.name).join(', '), hours: Math.round(target.hours * 10) / 10 };
        tp.slots = [...new Set([...tp.slots, ...gs])];
        plans.set(u, tp);
        label.set(u, p.label);
      }
    }
  }

  // ── apply: tasks
  const changes: WriteChange[] = [];
  const st = f.startTime.slice(0, 8), ft = f.finishTime.slice(0, 8);
  let out = '';
  let pos = 0;
  const tasksSec = blocks(xml, 'Tasks')[0];
  const taskBlocks = tasksSec ? blocks(xml, 'Task', tasksSec.start, tasksSec.end) : [];
  for (const b of taskBlocks) {
    const uid = Number(field(b.text, 'UID'));
    const tp = plans.get(uid);
    if (!tp) continue;
    const t = byUid.get(uid)!;
    let nb = b.text;
    const note = (fld: string, from: string, to: string) => { if (from !== to) changes.push({ project: label.get(uid) ?? '', slots: tp.slots, uid, task: t.name, field: fld, from, to }); };
    if (tp.start && tp.finish && tp.days != null) {
      const s = `${tp.start}T${st}`, e = tp.days > 0 ? `${tp.finish}T${ft}` : s, dur = hrs(tp.days * hpd);
      const moved = tp.start !== t.start, longer = Math.abs(tp.days - wd(t)) > 0.001;
      if (moved || longer || tp.finish !== t.finish) {
        nb = setField(nb, 'Start', s); nb = setField(nb, 'Finish', e); nb = setField(nb, 'Duration', dur);
        // a started task: what is left = the new duration minus what is done, or MS Project reschedules it on its own
        if (t.actualStart) nb = setField(nb, 'RemainingDuration', hrs(Math.max(0, tp.days * hpd - t.actualDurH)));
        if (t.manual) { nb = setField(nb, 'ManualStart', s); nb = setField(nb, 'ManualFinish', e); nb = setField(nb, 'ManualDuration', dur); }
        if (moved && !t.manual && !t.actualStart) { nb = setField(nb, 'ConstraintType', '4'); nb = setField(nb, 'ConstraintDate', s); }
        note('mulai', t.start ?? '', tp.start); note('selesai', t.finish ?? '', tp.finish);
        note('durasi', `${wd(t)} hari kerja`, `${tp.days} hari kerja`);
      }
    }
    if (tp.deadline && tp.deadline !== t.deadline) { nb = setField(nb, 'Deadline', `${tp.deadline}T${ft}`); note('tenggat', t.deadline ?? '', tp.deadline); }
    if (tp.percent != null && tp.percent !== Math.round(t.percent)) { nb = setField(nb, 'PercentComplete', String(tp.percent)); note('% selesai', `${Math.round(t.percent)}%`, `${tp.percent}%`); }
    const isProc = o.discipline === 'process';
    const tagId = isProc ? TEXT2 : TEXT1;
    const tagLabel = isProc ? 'Weave Process' : 'Weave Tipe';
    const prevTag = isProc ? (t.text2 ?? '') : t.text1;
    if (tp.tag != null && tp.tag !== prevTag) { nb = setAttr(nb, tagId, tp.tag); note(tagLabel, prevTag, tp.tag); }
    if (tp.cols) {
      if (tp.cols.start) nb = setAttr(nb, COLS.start, `${tp.cols.start}T${st}`);
      if (tp.cols.finish) nb = setAttr(nb, COLS.finish, `${tp.cols.finish}T${ft}`);
      nb = setAttr(nb, COLS.pic, tp.cols.pic);
      nb = setAttr(nb, COLS.hours, String(tp.cols.hours));
    }
    out += xml.slice(pos, b.start) + nb;
    pos = b.end;
  }
  out += xml.slice(pos);

  // ── apply: people (resources + assignments)
  const asgSec0 = blocks(out, 'Assignments')[0];
  const firstNewAsg = 1 + Math.max(0, ...(asgSec0 ? blocks(out, 'Assignment', asgSec0.start, asgSec0.end).map(b => Number(field(b.text, 'UID')) || 0) : [0]));
  const withPeople = [...plans.values()].filter(tp => tp.people?.length);
  if (withPeople.length) out = writePeople(out, f, withPeople, o, hpd, st, ft, byUid, wd, changes, label);
  // A moved task keeps its people's assignments: their dates and Work follow the new length, or MS Project computes the
  // old length back from the Work (master schedule, 9 Dec: 7 days written, 126 back).
  out = retimeAssignments(out, plans, hpd, st, ft, firstNewAsg);
  // MS Project keeps a task after its predecessors (links win over a typed date in the PM's files): say where it will.
  for (const tp of plans.values()) {
    if (!tp.start) continue;
    const t = byUid.get(tp.uid)!;
    // a manually scheduled summary above it starts later: MS Project does not start the task before it (Egypt, 9 Dec)
    let up = t.parent != null ? byUid.get(t.parent) : undefined;
    for (; up; up = up.parent != null ? byUid.get(up.parent) : undefined) {
      if (up.manual && up.summary && up.start && up.start > tp.start) {
        notes.push(`${label.get(tp.uid) ?? ''} · ${t.name}: di MS Project ada di bawah "${up.name}" yang dijadwalkan manual mulai ${up.start}, jadi tidak mulai sebelum itu. Ubah mulai ringkasan itu di MS Project bila tanggal Weave yang dipakai.`);
        break;
      }
    }
    for (const pr of t.preds) {
      if (pr.type !== 'FS') continue;
      const pt = byUid.get(pr.uid), pp = plans.get(pr.uid);
      const pf = pp?.finish ?? pt?.finish ?? null;
      if (pt && pf && addDays(pf, 1 + pr.lagDays) > tp.start) {
        notes.push(`${label.get(tp.uid) ?? ''} · ${t.name}: di MS Project mulai setelah "${pt.name}" (selesai ${pf}), jadi bisa tergeser dari ${tp.start}. Ubah link-nya di MS Project bila tanggal Weave yang dipakai.`);
        break;
      }
    }
  }
  if (o.tag || o.columns !== false) out = defineColumns(out);
  return { xml: out, changes, notes };
}

function writePeople(xml: string, f: MsFile, plans: TaskPlan[], o: WriteOptions, hpd: number, st: string, ft: string,
  byUid: Map<number, MsTask>, wd: (t: MsTask) => number, changes: WriteChange[], label: Map<number, string>): string {
  const lower = (s: string) => s.trim().toLowerCase();
  const autoNames = new Set(o.automation.map(lower));
  const res = new Map(f.resources.map(r => [lower(r.name), r.uid]));
  const resName = new Map(f.resources.map(r => [r.uid, r.name]));
  let maxRes = Math.max(0, ...f.resources.map(r => r.uid));
  const resSec = blocks(xml, 'Resources')[0];
  let maxResId = Math.max(0, ...(resSec ? blocks(xml, 'Resource', resSec.start, resSec.end).map(b => Number(field(b.text, 'ID')) || 0) : [0]));
  const newRes: string[] = [];
  const resourceOf = (p: { name: string; full_name: string }) => {
    const first = p.full_name.split(/\s+/)[0] ?? '';
    const hit = res.get(lower(p.name)) ?? res.get(lower(p.full_name)) ?? (first ? res.get(lower(first)) : undefined);
    if (hit != null) return hit;
    const uid = ++maxRes, id = ++maxResId;
    const initials = p.name.split(/\s+/).map(w => w[0] ?? '').join('').toUpperCase().slice(0, 3) || 'W';
    newRes.push(`<Resource><UID>${uid}</UID><ID>${id}</ID><Name>${esc(p.name)}</Name><Type>1</Type><IsNull>0</IsNull><Initials>${esc(initials)}</Initials><MaxUnits>1.00</MaxUnits></Resource>`);
    res.set(lower(p.name), uid); resName.set(uid, p.name);
    return uid;
  };
  const asgSec = blocks(xml, 'Assignments')[0];
  const asgs = asgSec ? blocks(xml, 'Assignment', asgSec.start, asgSec.end) : [];
  let maxAsg = Math.max(0, ...asgs.map(b => Number(field(b.text, 'UID')) || 0));
  const drop = new Set<Block>();
  const add: string[] = [];
  for (const tp of plans) {
    const t = byUid.get(tp.uid)!;
    const before = asgs.filter(b => Number(field(b.text, 'TaskUID')) === tp.uid);
    const beforeNames = before.map(b => resName.get(Number(field(b.text, 'ResourceUID'))) ?? '').filter(Boolean);
    // Weave's: the empty placeholder and the Automation people; anyone else stays on the task. An assignment that
    // carries work already done (actual start / actual work) is never removed: MS Project keeps its history.
    for (const b of before) {
      const r = Number(field(b.text, 'ResourceUID'));
      const actual = Boolean(field(b.text, 'ActualStart')) || !/^PT0H0M0S$|^$/.test(field(b.text, 'ActualWork') ?? '');
      if ((r < 0 || autoNames.has(lower(resName.get(r) ?? ''))) && !actual) drop.add(b);
    }
    const days = tp.days ?? wd(t);
    const s = `${tp.start ?? t.start}T${st}`, e = `${tp.finish ?? t.finish}T${ft}`;
    const each = (tp.hours ?? 0) / tp.people!.length;
    for (const p of tp.people!) {
      // No hours in Weave: no assignment, the PIC is in the "Weave PIC" column only. "Units 1 without Work" made MS
      // Project invent Work = duration × 100 % (review J1-J2 MUST), and a 0-hour assignment made it shrink an
      // effort-driven task to 0 days (checked in MS Project, 9 Dec): the owner's fallback.
      if (!(each > 0) || !(days > 0)) continue;
      const r = resourceOf(p);
      const units = Math.round((each / (days * hpd)) * 1000) / 1000;
      add.push(`<Assignment><UID>${++maxAsg}</UID><TaskUID>${tp.uid}</TaskUID><ResourceUID>${r}</ResourceUID><Finish>${e}</Finish><Start>${s}</Start>`
        + `<Units>${units.toFixed(3)}</Units><Work>${hrs(each)}</Work></Assignment>`);
    }
    const after = tp.people!.map(p => p.name).sort().join(', ');
    const was = beforeNames.sort().join(', ');
    if (was !== after) changes.push({ project: label.get(tp.uid) ?? '', slots: tp.slots, uid: tp.uid, task: t.name, field: 'PIC', from: was, to: after });
    if (Math.round(t.work) !== Math.round(tp.hours ?? 0)) changes.push({ project: label.get(tp.uid) ?? '', slots: tp.slots, uid: tp.uid, task: t.name, field: 'jam', from: `${Math.round(t.work)} j`, to: `${Math.round(tp.hours ?? 0)} j` });
  }
  // remove, from the end so positions hold
  let out = xml;
  for (const b of [...drop].sort((a, z) => z.start - a.start)) out = out.slice(0, b.start) + out.slice(b.end);
  const ai = out.lastIndexOf('</Assignments>');
  out = ai >= 0 ? out.slice(0, ai) + add.join('') + out.slice(ai) : out.replace('</Project>', `<Assignments>${add.join('')}</Assignments></Project>`);
  if (newRes.length) {
    const ri = out.lastIndexOf('</Resources>');
    out = ri >= 0 ? out.slice(0, ri) + newRes.join('') + out.slice(ri) : out.replace('<Assignments>', `<Resources>${newRes.join('')}</Resources><Assignments>`);
  }
  return out;
}

// The assignments a moved task already had (not the ones Weave just added): new dates, and Work = Units × days × hours per
// day, so MS Project keeps the length Weave gave the task. Assignments with work done are never touched.
function retimeAssignments(xml: string, plans: Map<number, TaskPlan>, hpd: number, st: string, ft: string, firstNew: number): string {
  const sec = blocks(xml, 'Assignments')[0];
  if (!sec) return xml;
  let out = xml;
  for (const b of blocks(xml, 'Assignment', sec.start, sec.end).reverse()) {
    if ((Number(field(b.text, 'UID')) || 0) >= firstNew) continue;
    const tp = plans.get(Number(field(b.text, 'TaskUID')));
    if (!tp?.start || !tp.finish || tp.days == null) continue;
    if (field(b.text, 'ActualStart') || !/^PT0H0M0S$|^$/.test(field(b.text, 'ActualWork') ?? '')) continue;
    const units = Number(field(b.text, 'Units') ?? '1');
    let nb = b.text;
    const set = (tag: string, v: string) => { nb = new RegExp(`<${tag}>[^<]*</${tag}>`).test(nb) ? nb.replace(new RegExp(`<${tag}>[^<]*</${tag}>`), `<${tag}>${v}</${tag}>`) : nb.replace('</Assignment>', `<${tag}>${v}</${tag}></Assignment>`); };
    // the old day-by-day spread of the work would win over the new dates (MS Project follows it): it goes, MS Project
    // spreads the new Work over the new dates itself
    nb = nb.replace(/<TimephasedData>[\s\S]*?<\/TimephasedData>/g, '');
    set('Start', `${tp.start}T${st}`);
    set('Finish', tp.days > 0 ? `${tp.finish}T${ft}` : `${tp.start}T${st}`);
    if (Number.isFinite(units) && units >= 0) {
      const w = hrs(units * tp.days * hpd);
      set('Work', w);
      if (/<RemainingWork>/.test(nb)) set('RemainingWork', w);
    }
    out = out.slice(0, b.start) + nb + out.slice(b.end);
  }
  return out;
}

// The columns get their names in MS Project ("Weave Tipe", "Weave Mulai", …): definitions added or named.
function defineColumns(xml: string): string {
  let out = xml;
  const def = (d: typeof DEFS[number]) => `<ExtendedAttribute><FieldID>${d.id}</FieldID><FieldName>${d.name}</FieldName><Alias>${d.alias}</Alias></ExtendedAttribute>`;
  let sec = blocks(out, 'ExtendedAttributes')[0];
  if (!sec) {
    const at = out.indexOf('<Calendars>') >= 0 ? out.indexOf('<Calendars>') : out.indexOf('<Tasks>');
    if (at < 0) return out;
    out = out.slice(0, at) + '<ExtendedAttributes></ExtendedAttributes>' + out.slice(at);
    sec = blocks(out, 'ExtendedAttributes')[0];
  }
  for (const d of DEFS) {
    sec = blocks(out, 'ExtendedAttributes')[0];
    const have = blocks(out, 'ExtendedAttribute', sec.start, sec.end).find(b => field(b.text, 'FieldID') === d.id);
    if (have) {
      if (/<Alias>/.test(have.text)) continue;
      const nb = /<FieldName>/.test(have.text) ? have.text.replace(/(<FieldName>[^<]*<\/FieldName>)/, `$1<Alias>${d.alias}</Alias>`)
        : have.text.replace(/(<FieldID>[^<]*<\/FieldID>)/, `$1<FieldName>${d.name}</FieldName><Alias>${d.alias}</Alias>`);
      out = out.slice(0, have.start) + nb + out.slice(have.end);
    } else {
      const close = sec.end - '</ExtendedAttributes>'.length;
      out = out.slice(0, close) + def(d) + out.slice(close);
    }
  }
  return out;
}

// ─── working days, in the file's calendar (MS Project recalculates with it) ─────────────
function calendarOf(f: MsFile, o: WriteOptions) {
  const cal = f.calendar;
  const isWork = (d: string) => {
    if (!cal) return isWorkday(d, o.wpw, o.holidays);
    if (cal.on.has(d)) return true;
    if (cal.off.has(d)) return false;
    return cal.week[new Date(`${d}T00:00:00Z`).getUTCDay()];
  };
  const snap = (d: string) => { let x = d; for (let i = 0; i < 400 && !isWork(x); i++) x = addDays(x, 1); return x; };
  const list = (a: string, b: string) => { const out: string[] = []; for (let d = a, k = 0; d <= b && k < 4000; k++, d = addDays(d, 1)) if (isWork(d)) out.push(d); return out; };
  return {
    isWork, list,
    // the last of n working days from start
    add: (start: string, n: number) => { let d = snap(start), k = 1; while (k < Math.max(1, n)) { d = addDays(d, 1); if (isWork(d)) k++; } return d; },
    signed: (a: string, b: string) => { const sa = snap(a), sb = snap(b); return sa === sb ? 0 : sa < sb ? list(sa, sb).length - 1 : -(list(sb, sa).length - 1); },
    shift: (d: string, n: number) => { let x = snap(d); const step = n < 0 ? -1 : 1; for (let k = 0; k < Math.abs(n); k++) { x = addDays(x, step); while (!isWork(x)) x = addDays(x, step); } return x; },
  };
}
// Working days from a to b, signed, in Weave's calendar (for callers without a file).
export function signedWorkdays(a: string, b: string, wpw: number, holidays: Set<string>): number {
  return calendarOf({ calendar: null } as unknown as MsFile, { wpw, holidays } as WriteOptions).signed(a, b);
}
