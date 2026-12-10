// MS Project XML → the 8 Automation work types of one Weave project (REWORK-PLAN steps C2 and H4).
// The PM saves the plan as XML (File → Save As → XML Format); a .mpp is MS Project's closed binary format and is not read.
// What the file should look like: MSPROJECT-CONVENTIONS.md. Files that do not follow it yet (no project number, a type split
// over two tasks, hours only on assignments) are still read: every choice made here is shown in the preview before saving.
// Plain TypeScript (no DOMParser), so the same code runs in the browser and in the tests.

import { PH_DISCIPLINES, type PhDiscipline } from './discipline';

// ─── A small XML reader (MS Project's export is machine-written and regular) ───────
export type XNode = { name: string; attrs: Record<string, string>; children: XNode[]; text: string };

const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
  const k = e.toLowerCase();
  if (k === 'amp') return '&'; if (k === 'lt') return '<'; if (k === 'gt') return '>'; if (k === 'quot') return '"'; if (k === 'apos') return "'";
  return String.fromCodePoint(k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
});
const local = (n: string) => n.slice(n.indexOf(':') + 1);

export function parseXml(src: string): XNode {
  const s = src.replace(/^﻿/, '');
  if (!/^\s*</.test(s)) throw new Error('Bukan file XML.');
  const root: XNode = { name: '#root', attrs: {}, children: [], text: '' };
  const stack: XNode[] = [root];
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    const text = lt < 0 ? s.slice(i) : s.slice(i, lt);
    if (text.trim()) stack[stack.length - 1].text += decode(text);
    if (lt < 0) break;
    if (s.startsWith('<!--', lt)) { i = s.indexOf('-->', lt) + 3; if (i < 3) throw new Error('XML rusak (komentar tidak ditutup).'); continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt); if (e < 0) throw new Error('XML rusak (CDATA).'); stack[stack.length - 1].text += s.slice(lt + 9, e); i = e + 3; continue; }
    if (s.startsWith('<?', lt) || s.startsWith('<!', lt)) { i = s.indexOf('>', lt) + 1; if (i < 1) throw new Error('XML rusak.'); continue; }
    const gt = s.indexOf('>', lt);
    if (gt < 0) throw new Error('XML rusak (tag tidak ditutup).');
    const tag = s.slice(lt + 1, gt);
    i = gt + 1;
    if (tag.startsWith('/')) {
      const n = local(tag.slice(1).trim()), top = stack.pop();
      if (!top || top.name !== n || !stack.length) throw new Error(`XML rusak (</${n}> tidak cocok).`);
      continue;
    }
    const self = tag.endsWith('/');
    const body = self ? tag.slice(0, -1) : tag;
    const m = /^\s*([^\s/>]+)/.exec(body);
    if (!m) throw new Error('XML rusak (tag kosong).');
    const node: XNode = { name: local(m[1]), attrs: {}, children: [], text: '' };
    for (const a of body.slice(m[0].length).matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) node.attrs[local(a[1])] = decode(a[3] ?? a[4] ?? '');
    stack[stack.length - 1].children.push(node);
    if (!self) stack.push(node);
  }
  if (stack.length !== 1) throw new Error(`XML rusak (<${stack[stack.length - 1].name}> tidak ditutup).`);
  const top = root.children[0];
  if (!top) throw new Error('XML kosong.');
  for (const n of [top]) n.text = n.text.trim();
  const trim = (n: XNode) => { n.text = n.text.trim(); n.children.forEach(trim); };
  trim(top);
  return top;
}
const kid = (n: XNode | undefined, name: string) => n?.children.find(c => c.name === name);
const kids = (n: XNode | undefined, name: string) => n?.children.filter(c => c.name === name) ?? [];
const txt = (n: XNode | undefined, name: string) => kid(n, name)?.text ?? '';

// ─── The file ───────────────────────────────────────────────────────────────
export type LinkType = 'FF' | 'FS' | 'SF' | 'SS';
export type MsTask = {
  uid: number; id: number; name: string; wbs: string; outline: number; summary: boolean; parent: number | null;
  start: string | null; finish: string | null; work: number; text1: string; text2?: string;
  durationH: number; manual: boolean; deadline: string | null; percent: number;   // for writing back (msprojectWrite.ts)
  actualStart: string | null; actualFinish: string | null; actualDurH: number;    // work already done in MS Project
  baseline: { start: string | null; finish: string | null; work: number } | null;
  preds: { uid: number; type: LinkType; lagDays: number }[]; resources: string[];
};
export type MsFile = { title: string; savedAt: string | null; revision: string | null; fileName: string; tasks: MsTask[];
  hoursPerDay: number; startTime: string; finishTime: string; resources: { uid: number; name: string }[];
  // the project calendar: working weekdays (0 = Sunday … 6 = Saturday) and its exception days (non-working / working)
  calendar: { week: boolean[]; off: Set<string>; on: Set<string> } | null;
  // the date the progress in the file is "as of": MS Project's Status date, else its Current date (v28: the weekly status)
  statusDate: string | null };

const TEXT1 = '188743731';                      // MS Project's field id of Text1 ("Weave Tipe" — Automation)
const TEXT2 = '188743732';                      // MS Project's field id of Text2 ("Weave Process" — Process)
const LINK: Record<string, LinkType> = { 0: 'FF', 1: 'FS', 2: 'SF', 3: 'SS' };
const day = (v: string) => (/^\d{4}-\d\d-\d\d/.test(v) ? v.slice(0, 10) : null);
// "PT40H0M0S" (also "P2DT4H…", days of 8 h) → hours
export function durationHours(v: string): number {
  const m = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(v.trim());
  if (!m) return 0;
  return Math.round(((+(m[1] ?? 0)) * 8 + (+(m[2] ?? 0)) + (+(m[3] ?? 0)) / 60 + (+(m[4] ?? 0)) / 3600) * 100) / 100;
}
export function revisionOf(fileName: string): string | null {
  const m = /(?:^|[\s_\-\[\]()])R(\d{1,2})(?=$|[\s_.\-\[\]()])/i.exec(fileName.replace(/\.xml$/i, ''));
  return m ? `R${+m[1]}` : null;
}

export function readMsProject(xml: string, fileName: string): MsFile {
  const p = parseXml(xml);
  if (p.name !== 'Project' || !kid(p, 'Tasks')) throw new Error('Ini bukan file XML MS Project. Di MS Project: File → Save As → XML Format.');
  const resources = new Map(kids(kid(p, 'Resources'), 'Resource').map(r => [txt(r, 'UID'), txt(r, 'Name').trim()]));
  const byTask = new Map<string, { res: string; work: number }[]>();
  for (const a of kids(kid(p, 'Assignments'), 'Assignment')) {
    const t = txt(a, 'TaskUID');
    byTask.set(t, [...(byTask.get(t) ?? []), { res: resources.get(txt(a, 'ResourceUID')) ?? '', work: durationHours(txt(a, 'Work')) }]);
  }
  const stack: MsTask[] = [];
  const tasks: MsTask[] = [];
  for (const t of kids(kid(p, 'Tasks'), 'Task')) {
    if (txt(t, 'IsNull') === '1') continue;
    const uid = +txt(t, 'UID'), outline = +txt(t, 'OutlineLevel') || 0;
    while (stack.length && stack[stack.length - 1].outline >= outline) stack.pop();
    const asg = byTask.get(String(uid)) ?? [];
    const work = durationHours(txt(t, 'Work')) || asg.reduce((s, a) => s + a.work, 0);
    const b0 = kids(t, 'Baseline').find(b => (txt(b, 'Number') || '0') === '0');
    const task: MsTask = {
      uid, id: +txt(t, 'ID') || 0, name: txt(t, 'Name').trim(), wbs: txt(t, 'WBS') || txt(t, 'OutlineNumber'), outline,
      summary: txt(t, 'Summary') === '1', parent: stack.length ? stack[stack.length - 1].uid : null,
      start: day(txt(t, 'Start')), finish: day(txt(t, 'Finish')), work: Math.round(work * 100) / 100,
      durationH: durationHours(txt(t, 'Duration')), manual: txt(t, 'Manual') === '1', deadline: day(txt(t, 'Deadline')), percent: +txt(t, 'PercentComplete') || 0,
      actualStart: day(txt(t, 'ActualStart')), actualFinish: day(txt(t, 'ActualFinish')), actualDurH: durationHours(txt(t, 'ActualDuration')),
      text1: kids(t, 'ExtendedAttribute').find(e => txt(e, 'FieldID') === TEXT1)?.children.find(c => c.name === 'Value')?.text.trim() ?? '',
      text2: kids(t, 'ExtendedAttribute').find(e => txt(e, 'FieldID') === TEXT2)?.children.find(c => c.name === 'Value')?.text.trim() ?? '',
      baseline: b0 && (day(txt(b0, 'Start')) || day(txt(b0, 'Finish'))) ? { start: day(txt(b0, 'Start')), finish: day(txt(b0, 'Finish')), work: durationHours(txt(b0, 'Work')) } : null,
      preds: kids(t, 'PredecessorLink').map(l => ({ uid: +txt(l, 'PredecessorUID'), type: LINK[txt(l, 'Type')] ?? 'FS', lagDays: Math.round((+txt(l, 'LinkLag') || 0) / 4800) })),
      resources: [...new Set(asg.map(a => a.res).filter(Boolean))],
    };
    tasks.push(task);
    stack.push(task);
  }
  const mpd = +txt(p, 'MinutesPerDay') || 480;
  const calendar = readCalendar(p);
  return { title: txt(p, 'Title') || txt(p, 'Name'), savedAt: txt(p, 'LastSaved') || null, revision: revisionOf(fileName), fileName, tasks,
    hoursPerDay: mpd / 60, startTime: txt(p, 'DefaultStartTime') || '08:00:00', finishTime: txt(p, 'DefaultFinishTime') || '17:00:00',
    resources: kids(kid(p, 'Resources'), 'Resource').map(r => ({ uid: +txt(r, 'UID'), name: txt(r, 'Name').trim() })).filter(r => r.name), calendar,
    statusDate: day(txt(p, 'StatusDate')) ?? day(txt(p, 'CurrentDate')) };
}

// The project's calendar (Project → CalendarUID): which weekdays work (DayType 1 = Sunday … 7 = Saturday) and the
// exception days. The PM's files work all 7 days; MS Project recalculates with this, so Weave writes back with it too.
function readCalendar(p: XNode): MsFile['calendar'] {
  const uid = txt(p, 'CalendarUID');
  const cal = kids(kid(p, 'Calendars'), 'Calendar').find(c => txt(c, 'UID') === uid);
  if (!cal) return null;
  const week = [true, true, true, true, true, true, true];
  const off = new Set<string>(), on = new Set<string>();
  const range = (a: string, b: string, set: Set<string>) => {
    for (let d = a, k = 0; d <= b && k < 3700; k++) { set.add(d); d = new Date(Date.parse(`${d}T00:00:00Z`) + 864e5).toISOString().slice(0, 10); }
  };
  for (const w of kids(kid(cal, 'WeekDays'), 'WeekDay')) {
    const dt = +txt(w, 'DayType');
    const working = txt(w, 'DayWorking') === '1';
    if (dt >= 1 && dt <= 7) week[dt - 1] = working;
    else if (dt === 0) { const tp = kid(w, 'TimePeriod'); const a = day(txt(tp, 'FromDate')), b = day(txt(tp, 'ToDate')); if (a && b) range(a, b, working ? on : off); }
  }
  for (const e of kids(kid(cal, 'Exceptions'), 'Exception')) {
    const tp = kid(e, 'TimePeriod'); const a = day(txt(tp, 'FromDate')), b = day(txt(tp, 'ToDate'));
    if (a && b) range(a, b, txt(e, 'DayWorking') === '1' ? on : off);
  }
  return { week, off, on };
}

// ─── The projects in a file ─────────────────────────────────────────────────────
// One project per file, or a master schedule with several: the level-1 summaries. `code` = the Weave project number the
// name starts with (rule 1), when it does.
export function projectsIn(f: MsFile) {
  const l1 = f.tasks.filter(t => t.outline === 1 && t.summary);
  return l1.map(t => ({ uid: t.uid, name: t.name, code: /^\W*(\d{6,8})(?!\d)/.exec(t.name)?.[1] ?? null, start: t.start, finish: t.finish }));
}

// ─── Which part of the file is this project ─────────────────────────────────────────
// Rule 1: each project's level-1 name starts with its Weave project number. Without that, the planner picks a summary.
export function findRoots(f: MsFile, code: string) {
  const c = code.trim();
  const byCode = (n: string) => Boolean(c) && new RegExp(`^\\W*${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`).test(n);
  return f.tasks.filter(t => t.summary && t.outline >= 1 && t.outline <= 3)
    .map((t, i) => ({ uid: t.uid, name: t.name, wbs: t.wbs, outline: t.outline, byCode: byCode(t.name), i }))
    .sort((a, b) => Number(b.byCode) - Number(a.byCode) || a.outline - b.outline || a.i - b.i)
    .map(({ i: _i, ...r }) => r);
}

// ─── The 8 work types (per discipline) ─────────────────────────────────────────
export const WEAVE_TYPES = [...PH_DISCIPLINES.electrical_automation.types];
export const PROCESS_TYPES = [...PH_DISCIPLINES.process.types];
export function typesForDiscipline(discipline: PhDiscipline = 'electrical_automation'): string[] {
  return [...PH_DISCIPLINES[discipline].types];
}
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
// Automation type names and known split parts (L'Oréal R3 export: "Panel Arrangment", "Wiring Diagram", "PLC Program" …).
const ALIASES: Record<string, number> = {
  panelarrangementwiringdiagram: 1, panelarrangement: 1, panelarrangment: 1, wiringdiagram: 1,
  iolistloadlist: 2, iolist: 2, loadlist: 2,
  itemlistautomationconfiguration: 3, itemlist: 3, automationconfiguration: 3,
  functionanalysis: 4, functionalanalysis: 4,
  plcprogramming: 5, plcprogram: 5, hmiprogramming: 6, hmiprogram: 6,
  fat: 7, factoryacceptancetest: 7,
  testandcommissioning: 8, testcommissioning: 8,
};
// Process Engineering Option B work types (slots 1–5 live inside "Process Engineering" summary; 6–8 can live anywhere in project).
const PROCESS_DESIGN_ALIASES: Record<string, number> = {
  pid: 1, pipinginstrumentationdiagram: 1, pipingandinstrumentationdiagram: 1,
  processdescription: 2, processphilosophy: 2,
  itemlist: 3, processitemlist: 3, equipmentlist: 3,
  calculation: 4, calculations: 4, processcalculation: 4, sizingcalculation: 4,
  itemspecification: 5, itemspec: 5, datasheet: 5, datasheets: 5, processspecification: 5,
};
const PROCESS_GLOBAL_ALIASES: Record<string, number> = {
  pidapproval: 6, processapproval: 6,
  procurementtechnicalsupport: 7, procurementtechnical: 7, vendorreview: 7, tbe: 7,
  commissioningvalidation: 8, processcommissioning: 8, processvalidation: 8,
};
export type Person = { id: string; full_name: string; name: string; aliases?: string[] };   // aliases: v24 ph_person_alias
export type MsTypeRow = {
  slot: number; name: string; start: string | null; finish: string | null; hours: number;
  people: string[]; names: string[]; unknown: string[]; tasks: number[]; detail: number[]; fileNames: string[];
  how: 'text1' | 'name' | 'template' | 'pick' | null;   // how the tasks were found (template = a guess from the template's names)
  shared: number[];                                       // other types that use the same task (PLC + HMI in "Automation Programming")
  // the weekly meeting's progress (v28): % complete weighted by hours (0–100; by task when none has hours), the first
  // actual start, and the actual finish once every task has one
  percent: number | null; actualStart: string | null; actualFinish: string | null;
};
export type MsMapping = {
  root: number; types: MsTypeRow[]; links: { from: number; to: number; type: LinkType; lag: number }[];
  baseline: { slot: number; start: string | null; finish: string | null; hours: number }[] | null;
  missing: number[]; unknown: string[];
};

// A name from a file: an alias first (v24, edited in Akses: "Ijen" = Ijlaluddin), then the team name or full name, then a
// first name or one word of a full name that only one person has ("Irsyad" = Muhammad Irsyad Anafi).
export function matchPerson(name: string, team: Person[]): Person | null {
  const k = name.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!k) return null;
  const aliased = team.filter(p => (p.aliases ?? []).includes(k));
  if (aliased.length === 1) return aliased[0];
  const parts = (p: Person) => p.full_name.toLowerCase().split(/\s+/);
  const exact = team.find(p => p.name.toLowerCase() === k || p.full_name.toLowerCase() === k);
  if (exact) return exact;
  // a first name, only when one person has it ("Muhammad" is two people)
  const first = team.filter(p => parts(p)[0] === k);
  if (first.length === 1) return first[0];
  // one word of a full name ("Irsyad" = Muhammad Irsyad Anafi), only when exactly one person has it
  const word = team.filter(p => parts(p).includes(k));
  return word.length === 1 ? word[0] : null;
}

// The types under root: by Weave Tipe (Text1 = 1..8) first, else by name; a name match only counts inside the
// "… Automation …" design summary when there is one (FAT and Commissioning also exist as general summaries, rule 2).
// A task that is a type takes its sub-tasks along as detail; several tasks of one type become one: earliest start to
// latest finish, hours added.
// Text1 "Weave Tipe" (Automation: "1".."8") or Text2 "Weave Process" / Text1 "P1..P8" (Process).
export function slotsOfText1(v: string, discipline: PhDiscipline = 'electrical_automation'): number[] {
  const parts = v.split(/[,;/\s]+/).map(x => x.trim()).filter(Boolean);
  const out = parts.map(x => {
    if (discipline === 'process') {
      const m = /^p?([1-8])$/i.exec(x);
      return m ? Number(m[1]) : NaN;
    }
    return Number(x);
  }).filter(n => Number.isInteger(n) && n >= 1 && n <= 8);
  return [...new Set(out)];
}
// The template's own names (files that do not follow rule 2 yet): a guess, shown as such.
function templateGuess(inRoot: MsTask[], taken: Set<number>, discipline: PhDiscipline = 'electrical_automation'): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const free = inRoot.filter(t => !taken.has(t.uid));
  if (discipline === 'process') {
    const appr = free.find(t => /\bp&?id\b.*approv/i.test(t.name));
    if (appr) out.set(appr.uid, [6]);
    const procSup = free.find(t => !t.summary && /process\s+component/i.test(t.name))
      ?? free.find(t => !t.summary && /^process$/i.test(t.name.trim()));
    if (procSup) out.set(procSup.uid, [7]);
    const com = free.find(t => t.summary && /commis/i.test(t.name))
      ?? free.find(t => /commis/i.test(t.name))
      ?? free.find(t => /water\s*test|cleaning.*passivation|sat\b/i.test(t.name));
    if (com) out.set(com.uid, [8]);
    return out;
  }
  const prog = free.find(t => key(t.name) === 'automationprogramming');
  if (prog) out.set(prog.uid, [5, 6]);
  const fat = free.find(t => t.summary && key(t.name) === 'fat') ?? free.find(t => key(t.name) === 'fat')
    ?? free.find(t => /^fat\b/i.test(t.name.trim()));
  if (fat) out.set(fat.uid, [7]);
  const com = free.find(t => t.summary && /commis/i.test(t.name)) ?? free.find(t => /commis/i.test(t.name));
  if (com) out.set(com.uid, [8]);
  return out;
}

export function mapTypes(
  f: MsFile, root: number, team: Person[], picks: Record<number, number[]> = {},
  discipline: PhDiscipline = 'electrical_automation',
): MsMapping {
  const typeNames = typesForDiscipline(discipline);
  const byUid = new Map(f.tasks.map(t => [t.uid, t]));
  const under = (t: MsTask, top: number) => { for (let p = t.parent; p != null; p = byUid.get(p)?.parent ?? null) if (p === top) return true; return false; };
  const inRoot = f.tasks.filter(t => under(t, root));
  const designs = discipline === 'process'
    ? inRoot.filter(t => t.summary && /process\s*eng/i.test(t.name))
    : inRoot.filter(t => t.summary && /automation/i.test(t.name));
  const inDesign = (t: MsTask) => !designs.length || designs.some(d => t.uid === d.uid || under(t, d.uid));
  const slotOf = new Map<number, number[]>();
  const how = new Map<number, MsTypeRow['how']>();
  const add = (uid: number, slots: number[], h: MsTypeRow['how']) => {
    slotOf.set(uid, [...new Set([...(slotOf.get(uid) ?? []), ...slots])]);
    for (const s of slots) if (!how.has(s) || how.get(s) === 'template') how.set(s, h);
  };
  // 1. a planner's pick for a type wins; 2. Text1 / Text2; 3. the 8 names (inside this discipline's summary when present)
  const picked = new Set(Object.keys(picks).map(Number).filter(s => (picks[s] ?? []).length));
  for (const s of picked) for (const uid of picks[s]) if (byUid.has(uid)) add(uid, [s], 'pick');
  for (const t of inRoot) {
    if (t.parent != null && [...slotOf.keys()].some(u => under(t, u))) continue;          // detail of a type
    const tagRaw = discipline === 'process'
      ? (t.text2 || (/^p[1-8]\b/i.test(t.text1) ? t.text1 : ''))
      : t.text1;
    const listed = slotsOfText1(tagRaw, discipline).filter(s => !picked.has(s));
    const k = key(t.name);
    const byName = discipline === 'process'
      ? (PROCESS_GLOBAL_ALIASES[k] ?? (inDesign(t) ? PROCESS_DESIGN_ALIASES[k] : undefined))
      : (inDesign(t) ? ALIASES[k] : undefined);
    const s = listed.length ? listed : byName && !picked.has(byName) ? [byName] : [];
    if (s.length) add(t.uid, s, listed.length ? 'text1' : 'name');
  }
  // 4. the template's names, for the types still missing
  const missingNow = new Set(typeNames.map((_, i) => i + 1).filter(s => ![...slotOf.values()].some(v => v.includes(s))));
  for (const [uid, slots] of templateGuess(inRoot.filter(t => ![...slotOf.keys()].some(u => u === t.uid || under(t, u))), new Set(slotOf.keys()), discipline)) {
    const want = slots.filter(s => missingNow.has(s));
    if (want.length) add(uid, want, 'template');
  }
  const typesOfUid = (uid: number): number[] => {
    if (slotOf.has(uid)) return slotOf.get(uid)!;
    for (const [u, s] of slotOf) { const t = byUid.get(uid); if (t && under(t, u)) return s; }
    return [];
  };
  const rows: MsTypeRow[] = typeNames.map((name, i) => {
    const slot = i + 1;
    const own = inRoot.filter(t => slotOf.get(t.uid)?.includes(slot));
    const detail = inRoot.filter(t => !slotOf.has(t.uid) && own.some(o => under(t, o.uid)));
    const starts = own.map(t => t.start).filter((x): x is string => Boolean(x)).sort();
    const finishes = own.map(t => t.finish).filter((x): x is string => Boolean(x)).sort();
    const names = [...new Set([...own, ...detail].flatMap(t => t.resources))];
    const found = names.map(n => ({ n, p: matchPerson(n, team) }));
    return {
      slot, name, start: starts[0] ?? null, finish: finishes[finishes.length - 1] ?? null,
      // a task shared by several types (PLC + HMI) gives each an equal part of its hours
      hours: Math.round(own.reduce((s, t) => s + t.work / (slotOf.get(t.uid)!.length || 1), 0) * 100) / 100,
      people: [...new Set(found.filter(x => x.p).map(x => x.p!.id))], names: found.filter(x => x.p).map(x => x.n),
      unknown: found.filter(x => !x.p).map(x => x.n), tasks: own.map(t => t.uid), detail: detail.map(t => t.uid), fileNames: own.map(t => t.name),
      how: own.length ? how.get(slot) ?? 'name' : null,
      shared: [...new Set(own.flatMap(t => slotOf.get(t.uid)!.filter(x => x !== slot)))],
      ...progressOf(own),
    };
  });
  const links: MsMapping['links'] = [];
  for (const [uid, tos] of slotOf) {
    for (const p of byUid.get(uid)!.preds) {
      for (const from of typesOfUid(p.uid)) for (const to of tos) {
        if (from !== to && !tos.includes(from) && !links.some(l => l.from === from && l.to === to)) links.push({ from, to, type: p.type, lag: p.lagDays });
      }
    }
  }
  // Two types whose tasks are interleaved in the file (IO list → Item List → Load list → Automation Configuration, master
  // schedule 9 Dec) give links both ways between the types: a loop at type level. Such types overlap; neither link is kept.
  const both = links.filter(l => links.some(r => r.from === l.to && r.to === l.from));
  for (const l of both) links.splice(links.indexOf(l), 1);
  links.sort((a, b) => a.to - b.to || a.from - b.from);
  const baseline = rows.flatMap(r => {
    const bs = r.tasks.map(u => byUid.get(u)!.baseline).filter((b): b is NonNullable<MsTask['baseline']> => Boolean(b));
    if (!bs.length) return [];
    const s = bs.map(b => b.start).filter((x): x is string => Boolean(x)).sort(), e = bs.map(b => b.finish).filter((x): x is string => Boolean(x)).sort();
    return [{ slot: r.slot, start: s[0] ?? null, finish: e[e.length - 1] ?? null, hours: Math.round(bs.reduce((t, b) => t + b.work, 0) * 100) / 100 }];
  });
  return {
    root, types: rows, links, baseline: baseline.length ? baseline : null,
    missing: rows.filter(r => !r.tasks.length).map(r => r.slot),
    unknown: [...new Set(rows.flatMap(r => r.unknown))],
  };
}

// The progress of a type's tasks: % complete weighted by their hours (by task when none has hours), the first actual
// start, the actual finish when all are finished.
export function progressOf(ts: Pick<MsTask, 'percent' | 'work' | 'actualStart' | 'actualFinish'>[]) {
  if (!ts.length) return { percent: null, actualStart: null, actualFinish: null };
  const w = ts.reduce((s, t) => s + (t.work || 0), 0);
  const pct = w > 0 ? ts.reduce((s, t) => s + t.percent * (t.work || 0), 0) / w : ts.reduce((s, t) => s + t.percent, 0) / ts.length;
  const starts = ts.map(t => t.actualStart).filter((x): x is string => Boolean(x)).sort();
  const fins = ts.map(t => t.actualFinish).filter((x): x is string => Boolean(x)).sort();
  return { percent: Math.round(pct * 10) / 10, actualStart: starts[0] ?? null, actualFinish: fins.length === ts.length ? fins[fins.length - 1] : null };
}

// ─── The file against the project's plan ───────────────────────────────────────────
export type PlanRow = { type_slot: number | null; plan_start: string | null; plan_finish: string | null; allocated: number | null; pics: string[] };
export type MsDiff = { slot: number; fields: ('start' | 'finish' | 'hours' | 'people')[]; file: MsTypeRow; plan: PlanRow | null };
export function compareWithPlan(types: MsTypeRow[], plan: PlanRow[], team: Person[]): MsDiff[] {
  return types.filter(r => r.tasks.length).flatMap(r => {
    const p = plan.find(x => x.type_slot === r.slot) ?? null;
    const ids = new Set((p?.pics ?? []).map(n => matchPerson(n, team)?.id).filter(Boolean));
    const fields: MsDiff['fields'] = [];
    if ((p?.plan_start ?? null) !== r.start) fields.push('start');
    if ((p?.plan_finish ?? null) !== r.finish) fields.push('finish');
    if (Math.abs(Number(p?.allocated ?? 0) - r.hours) > 0.005) fields.push('hours');
    if (r.people.length && (r.people.length !== ids.size || r.people.some(id => !ids.has(id)))) fields.push('people');
    return fields.length ? [{ slot: r.slot, fields, file: r, plan: p }] : [];
  });
}
