// Reads the INPUT cells of the Project Hour Tracker workbook (v23 layout; v24 adds MPP Mapping column P) into the upload payload, in the browser.
// Nothing is calculated here except what the preview needs to warn about: every number shown to readers is
// recomputed by the database from these inputs (PROJECT_HOURS_DASHBOARD.md §2, §4, §5).
import type { Workbook, Worksheet } from 'exceljs';
import { cellPlain, num, text, toIsoDate, type Plain } from './cells';
import { dropLoopLinks, parsePredecessors } from './predecessors';
import {
  PH_PAYLOAD_VERSION, type IsoDate, type PhCheckRow, type PhCounts, type PhIssue, type PhLogRow, type PhMppMap,
  type PhMppTask, type PhParseResult, type PhPayload, type PhSettings,
} from './types';

export const LOG_FIRST_ROW = 6;
export const LOG_LAST_ROW = 2005;      // the workbook's log holds 2,000 rows
export const LOG_NEARLY_FULL = 1900;
export const MPP_FIRST_ROW = 6;
export const MPP_LAST_ROW = 3005;
export const MPP_MAX_AGE_DAYS = 14;
const TYPE_COLS = 'DEFGHIJK';
const RULES = ['task', 'paruh 1', 'paruh 2', 'rentang', 'manual', 'kosong'];
const MONTHS_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

const key = (s: string) => s.trim().toLowerCase();
const days = (iso: IsoDate) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
const addDays = (iso: IsoDate, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const fmtDate = (iso: IsoDate) => { const [y, m, d] = iso.split('-'); return `${+d} ${MONTHS_ID[+m - 1]} ${y}`; };
const fmtInt = (n: number) => n.toLocaleString('id-ID');

function rowList(rows: number[], max = 12): string {
  const shown = rows.slice(0, max).join(', ');
  return rows.length > max ? `${shown} (+${rows.length - max} lagi)` : shown;
}

function findSheet(wb: Workbook, name: string): Worksheet | undefined {
  return wb.getWorksheet(name) ?? wb.worksheets.find(w => key(w.name) === key(name));
}

type TaskDates = { start: IsoDate | null; finish: IsoDate | null; dates_ok: boolean };

// Plan Start / Plan Finish of one MPP Mapping row, exactly as the workbook's columns J, K and O decide them.
export function planDates(m: Omit<PhMppMap, 'predecessors' | 'links'>, tasks: Map<number, TaskDates>): { start: IsoDate | null; finish: IsoDate | null; status: string } {
  const idx = RULES.indexOf(key(m.rule ?? '')) + 1 || 6;
  if (idx === 6) return { start: null, finish: null, status: 'Kosong' };
  if (idx === 5) {
    const s = m.manual_start, f = m.manual_finish;
    return { start: s, finish: f, status: !s || !f ? 'Manual — tanggal belum lengkap' : f < s ? 'Finish < Start' : 'OK (manual)' };
  }
  const none = (status: string) => ({ start: null, finish: null, status });
  if (m.uid1 == null) return none('UID 1 belum diisi');
  const found = [m.uid1, m.uid2, m.uid3].filter((u): u is number => u != null).map(u => tasks.get(u));
  if (found.some(t => !t)) return none('UID tidak ada di MPP Data');
  const ts = found as TaskDates[];
  if (ts.some(t => !t.dates_ok)) return none('Tanggal MPP tidak terbaca');
  const s1 = ts[0].start!, f1 = ts[0].finish!;
  const half = Math.ceil((days(f1) - days(s1) + 1) / 2);
  let start: IsoDate, finish: IsoDate;
  if (idx === 1) { start = s1; finish = f1; }
  else if (idx === 2) { start = s1; finish = addDays(s1, half - 1); }
  else if (idx === 3) { start = addDays(s1, half); finish = f1; }
  else { start = ts.map(t => t.start!).sort()[0]; finish = ts.map(t => t.finish!).sort().at(-1)!; }
  return { start, finish, status: finish < start ? 'Finish < Start' : 'OK' };
}

const SETTINGS: { field: Exclude<keyof PhSettings, 'manual_ref_date' | 'progress_options'>; cell: string; label: string; ok: (n: number) => boolean }[] = [
  { field: 'hours_per_day', cell: 'C4', label: 'Jam kerja per hari', ok: n => n > 0 && n <= 24 },
  { field: 'warn_pct', cell: 'C5', label: 'Batas WASPADA', ok: n => n >= 0 },
  { field: 'crit_pct', cell: 'C6', label: 'Batas KRITIS', ok: n => n >= 0 },
  { field: 'workdays_per_week', cell: 'C9', label: 'Hari kerja per minggu', ok: n => n > 0 && n <= 7 },
  { field: 'index_ok', cell: 'C67', label: 'Indeks batas SEBANDING', ok: n => n >= 0 },
  { field: 'index_warn', cell: 'C68', label: 'Indeks batas WASPADA', ok: n => n >= 0 },
  { field: 'index_min_used', cell: 'C69', label: 'Minimal % jam terpakai', ok: n => n >= 0 },
  { field: 'overrun_pct', cell: 'C70', label: 'Batas alarm proyeksi overrun', ok: n => n >= 0 },
];

// Names are matched trimmed and ignoring case, like Excel's SUMIFS (which ignores case) plus trimming.
function nameMatcher(names: string[]) {
  const m = new Map<string, string>();
  for (const n of names) if (n && !m.has(key(n))) m.set(key(n), n);
  return (raw: string | null) => (raw == null ? undefined : m.get(key(raw)));
}

function duplicates(names: string[]): string[] {
  const seen = new Map<string, number>();
  for (const n of names) if (n) seen.set(key(n), (seen.get(key(n)) ?? 0) + 1);
  return [...seen].filter(([, c]) => c > 1).map(([k]) => names.find(n => key(n) === k)!);
}

export function parseWorkbook(wb: Workbook, file: { name: string; modifiedAt?: Date | null; size: number }, today: IsoDate): PhParseResult {
  const errors: PhIssue[] = [];
  const warnings: PhIssue[] = [];
  const setup = findSheet(wb, 'Setup');
  const logWs = findSheet(wb, 'Log Harian');
  if (!setup) errors.push({ code: 'no_setup', message: 'Sheet "Setup" tidak ada. Pilih file Project Hour Tracker (v23/v24).' });
  if (!logWs) errors.push({ code: 'no_log', message: 'Sheet "Log Harian" tidak ada. Pilih file Project Hour Tracker (v23/v24).' });
  const cell = (ws: Worksheet | undefined, addr: string): Plain => (ws ? cellPlain(ws.getCell(addr)) : null);

  // ── Setup ──
  const settings = { manual_ref_date: null, progress_options: [] } as unknown as PhSettings;
  if (setup) {
    for (const s of SETTINGS) {
      const n = num(cell(setup, s.cell));
      if (n == null || !s.ok(n)) errors.push({ code: 'bad_setting', message: `Setup ${s.cell} (${s.label}) harus berisi angka yang benar.` });
      (settings as Record<string, unknown>)[s.field] = n ?? 0;
    }
    const ref = toIsoDate(cell(setup, 'C7'));
    if (ref === undefined) errors.push({ code: 'bad_setting', message: 'Setup C7 (Tanggal acuan manual) bukan tanggal. Kosongkan atau isi tanggal.' });
    settings.manual_ref_date = ref ?? null;
    settings.progress_options = ['C61', 'C62', 'C63', 'C64', 'C65'].map(a => num(cell(setup, a))).filter((n): n is number => typeof n === 'number');
  }
  const checkRef = setup ? toIsoDate(cell(setup, 'C8')) ?? null : null;

  const work_types = Array.from({ length: 8 }, (_, i) => ({ slot: i + 1, name: text(cell(setup, `C${38 + i}`)) ?? '' }));
  if (setup && work_types.some(t => !t.name)) errors.push({ code: 'no_work_types', message: 'Setup C38:C45 harus berisi 8 tipe pekerjaan.' });
  const pics = Array.from({ length: 12 }, (_, i) => ({ slot: i + 1, name: text(cell(setup, `C${47 + i}`)) ?? '' })).filter(p => p.name);
  const ring = findSheet(wb, 'Ringkasan Project');
  const projects = Array.from({ length: 20 }, (_, i) => ({ slot: i + 1, name: text(cell(setup, `C${16 + i}`)) ?? '', mgmt_note: text(cell(ring, `U${11 + i}`)) }));
  const allocations: PhPayload['allocations'] = [];
  const allocText: string[] = [];
  for (const p of projects) {
    const remarksWs = findSheet(wb, `Project ${p.slot}`);
    for (let t = 1; t <= 8; t++) {
      const addr = `${TYPE_COLS[t - 1]}${15 + p.slot}`;
      const h = num(cell(setup, addr));
      if (h === undefined) allocText.push(addr);
      allocations.push({ project_slot: p.slot, type_slot: t, hours: h ?? 0, remark: text(cell(remarksWs, `N${9 + t}`)) });
    }
  }
  if (allocText.length) warnings.push({ code: 'alloc_text', message: `Allocated Hours bukan angka, dihitung 0: Setup ${allocText.join(', ')}.` });
  for (const [label, list] of [['project', projects.map(p => p.name)], ['tipe pekerjaan', work_types.map(t => t.name)], ['PIC', pics.map(p => p.name)]] as const) {
    const dup = duplicates([...list]);
    if (dup.length) warnings.push({ code: 'setup_dup', message: `Nama ${label} dobel di Setup: ${dup.join(', ')}. Jam-nya akan terhitung di keduanya, seperti di workbook.` });
  }

  // ── Log Harian ──
  const projectOf = nameMatcher(projects.map(p => p.name));
  const typeOf = nameMatcher(work_types.map(t => t.name));
  const picOf = nameMatcher(pics.map(p => p.name));
  const log: PhLogRow[] = [];
  const bad = { date: [] as number[], project: new Map<string, number[]>(), type: new Map<string, number[]>(), pic: new Map<string, number[]>(),
    renamed: new Map<string, number[]>(), blank: [] as number[], noDate: [] as number[], hours: [] as number[], progress: [] as number[] };
  const push = (m: Map<string, number[]>, k: string, r: number) => m.set(k, [...(m.get(k) ?? []), r]);
  const canon = (raw: Plain, match: (s: string | null) => string | undefined, r: number) => {
    const t = text(raw);
    const c = match(t);
    if (c !== undefined && String(raw) !== c) push(bad.renamed, `${t === String(raw) ? t : `"${String(raw)}"`} → ${c}`, r);
    return { t, c };
  };
  logWs?.eachRow({ includeEmpty: false }, (row, r) => {
    if (r < LOG_FIRST_ROW || r > LOG_LAST_ROW) return;
    const v = Array.from({ length: 8 }, (_, i) => cellPlain(row.getCell(i + 1)));
    if (v.every(x => text(x) == null)) return;
    const date = toIsoDate(v[0]);
    if (date === undefined) bad.date.push(r);
    const project = canon(v[1], projectOf, r);
    const type = canon(v[2], typeOf, r);
    const pic = canon(v[3], picOf, r);
    if (project.t && project.c === undefined) push(bad.project, project.t, r);
    if (type.t && type.c === undefined) push(bad.type, type.t, r);
    if (pic.t && pic.c === undefined) push(bad.pic, pic.t, r);
    if (date === null) bad.noDate.push(r);
    else if (!project.t || !type.t) bad.blank.push(r);
    let hours = num(v[4]);
    if (hours === undefined) { bad.hours.push(r); hours = 0; }        // Excel sums a text "Jam" as 0
    let progress = num(v[5]);
    if (progress === undefined) { bad.progress.push(r); progress = null; }
    log.push({
      row_no: r, work_date: date ?? null, project: project.c ?? project.t, work_type: type.c ?? type.t, pic: pic.c ?? pic.t,
      hours, progress, done: key(text(v[6]) ?? '') === 'ya', note: text(v[7]),
    });
  });
  if (bad.date.length) errors.push({ code: 'log_date', rows: bad.date, message: `Tanggal tidak terbaca di Log Harian baris ${rowList(bad.date)}.` });
  for (const [code, m, label] of [['log_project', bad.project, 'Project'], ['log_type', bad.type, 'Tipe pekerjaan']] as const) {
    if (m.size) errors.push({ code, rows: [...m.values()].flat().sort((a, b) => a - b), message: `${label} tidak ada di Setup: ${[...m].map(([n, rs]) => `"${n}" (baris ${rowList(rs, 5)})`).join(', ')}.` });
  }
  if (bad.renamed.size) warnings.push({ code: 'name_case', rows: [...new Set([...bad.renamed.values()].flat())].sort((a, b) => a - b), message: `Nama yang cocok setelah huruf besar/kecil dan spasi disamakan: ${[...bad.renamed].map(([n, rs]) => `${n} (baris ${rowList(rs, 5)})`).join('; ')}.` });
  if (bad.pic.size) warnings.push({ code: 'pic_unknown', rows: [...bad.pic.values()].flat().sort((a, b) => a - b), message: `PIC tidak ada di daftar Setup (tetap dihitung untuk bentrok, tidak tampil per PIC): ${[...bad.pic].map(([n, rs]) => `${n} (baris ${rowList(rs, 5)})`).join(', ')}.` });
  if (bad.blank.length) warnings.push({ code: 'log_blank', rows: bad.blank, message: `Baris tanpa Project atau Tipe dihitung 0 jam, seperti di workbook: baris ${rowList(bad.blank)}.` });
  if (bad.noDate.length) warnings.push({ code: 'log_no_date', rows: bad.noDate, message: `Baris tanpa tanggal tidak dihitung: baris ${rowList(bad.noDate)}.` });
  if (bad.hours.length) warnings.push({ code: 'log_hours_text', rows: bad.hours, message: `Jam bukan angka, dihitung 0 seperti di workbook: baris ${rowList(bad.hours)}.` });
  if (bad.progress.length) warnings.push({ code: 'log_progress_text', rows: bad.progress, message: `Progress bukan angka, diabaikan: baris ${rowList(bad.progress)}.` });
  const lastRow = log.length ? log[log.length - 1].row_no : 0;
  if (lastRow - LOG_FIRST_ROW + 1 > LOG_NEARLY_FULL) {
    warnings.push({ code: 'log_nearly_full', message: `Log Harian hampir penuh: baris terakhir ${fmtInt(lastRow - LOG_FIRST_ROW + 1)} dari ${fmtInt(LOG_LAST_ROW - LOG_FIRST_ROW + 1)}.` });
  }

  // ── MPP Data ──
  const mppWs = findSheet(wb, 'MPP Data');
  const tasks: PhMppTask[] = [];
  const uidText: number[] = [];
  mppWs?.eachRow({ includeEmpty: false }, (row, r) => {
    if (r < MPP_FIRST_ROW || r > MPP_LAST_ROW) return;
    const v = Array.from({ length: 6 }, (_, i) => cellPlain(row.getCell(i + 1)));
    if (text(v[0]) == null) return;
    const uid = num(v[0]);
    if (typeof uid !== 'number' || !Number.isInteger(uid)) { uidText.push(r); return; }
    const start = toIsoDate(v[3]), finish = toIsoDate(v[4]);
    const pct = num(v[5]);
    tasks.push({ row_no: r, uid, wbs: text(v[1]), name: text(v[2]), start: start ?? null, finish: finish ?? null, pct: typeof pct === 'number' ? pct : null, dates_ok: Boolean(start && finish) });
  });
  const exportDate = mppWs ? toIsoDate(cell(mppWs, 'E3')) ?? null : null;
  if (!mppWs) warnings.push({ code: 'no_mpp', message: 'Sheet "MPP Data" tidak ada: Plan Start / Finish akan kosong.' });
  if (uidText.length) warnings.push({ code: 'mpp_uid_text', rows: uidText, message: `Unique ID bukan angka di MPP Data, baris diabaikan: ${rowList(uidText)}.` });
  const byUid = new Map<number, PhMppTask[]>();
  for (const t of tasks) byUid.set(t.uid, [...(byUid.get(t.uid) ?? []), t]);
  const dups = [...byUid].filter(([, ts]) => ts.length > 1);
  if (dups.length) warnings.push({ code: 'mpp_dup', rows: dups.flatMap(([, ts]) => ts.map(t => t.row_no)).sort((a, b) => a - b), message: `UID dobel di MPP Data (yang dipakai = baris pertama): ${dups.map(([u]) => u).join(', ')}.` });
  const badDates = tasks.filter(t => !t.dates_ok).map(t => t.row_no);
  if (badDates.length) warnings.push({ code: 'mpp_date', rows: badDates, message: `Tanggal Start/Finish tidak terbaca di MPP Data baris ${rowList(badDates)}.` });
  if (mppWs && !exportDate) warnings.push({ code: 'mpp_no_date', message: 'Tanggal export MS Project (MPP Data E3) kosong.' });
  else if (exportDate && days(today) - days(exportDate) > MPP_MAX_AGE_DAYS) {
    warnings.push({ code: 'mpp_old', message: `Export MS Project berumur ${Math.round(days(today) - days(exportDate))} hari (${fmtDate(exportDate)}). Plan Start / Finish mungkin sudah berubah.` });
  }

  // ── MPP Mapping ──
  const mapWs = findSheet(wb, 'MPP Mapping');
  const hasLinks = key(text(cell(mapWs, 'P4')) ?? '') === 'predecessors';   // workbook v24 and later
  const loggedProjects = new Set(log.map(l => l.project && key(l.project)).filter(Boolean));
  const active = new Set(projects.filter(p => allocations.some(a => a.project_slot === p.slot && a.hours > 0) || (p.name && loggedProjects.has(key(p.name)))).map(p => p.slot));
  const mpp_map: PhMppMap[] = [];
  const linkProblems: string[] = [];
  const typeName = (t: number) => work_types[t - 1]?.name || `tipe ${t}`;
  for (const p of projects) {
    const rows: PhMppMap[] = [];
    for (let t = 1; t <= 8; t++) {
      const r = 5 + (p.slot - 1) * 8 + (t - 1);
      const uid = (col: string) => { const n = num(cell(mapWs, `${col}${r}`)); return typeof n === 'number' ? n : null; };
      const predecessors = hasLinks ? text(cell(mapWs, `P${r}`)) : null;
      const read = parsePredecessors(predecessors, t, settings.hours_per_day);
      if (active.has(p.slot)) for (const problem of read.problems) linkProblems.push(`${p.name} · ${typeName(t)} (P${r}): ${problem}`);
      rows.push({ project_slot: p.slot, type_slot: t, rule: text(cell(mapWs, `D${r}`)), uid1: uid('E'), uid2: uid('F'), uid3: uid('G'),
        manual_start: toIsoDate(cell(mapWs, `H${r}`)) ?? null, manual_finish: toIsoDate(cell(mapWs, `I${r}`)) ?? null,
        predecessors, links: read.links });
    }
    const { rows: kept, loops } = dropLoopLinks(rows.map(m => ({ ...m, type: m.type_slot })));
    if (active.has(p.slot)) for (const loop of loops) linkProblems.push(`${p.name}: link berputar antara tipe ${loop.join(' → ')} → ${loop[0]}, link di antara tipe ini tidak dipakai`);
    mpp_map.push(...kept.map(({ type: _t, ...m }) => m));
  }
  if (linkProblems.length) warnings.push({ code: 'map_links', message: `Predecessors (MPP Mapping kolom P) yang tidak dipakai: ${linkProblems.join('; ')}.` });
  const linkCount = mpp_map.filter(m => active.has(m.project_slot)).reduce((n, m) => n + m.links.length, 0);
  const firstTask = new Map([...byUid].map(([u, ts]) => [u, ts[0]]));
  const missingUids = new Set<number>();
  const toCheck: string[] = [];
  let mappingRows = 0, mappingOk = 0;
  for (const m of mpp_map) {
    if (!active.has(m.project_slot)) continue;
    for (const u of [m.uid1, m.uid2, m.uid3]) if (u != null && !firstTask.has(u)) missingUids.add(u);
    const r = planDates(m, firstTask);
    if (r.status === 'Kosong') continue;
    mappingRows++;
    if (r.status === 'OK' || r.status === 'OK (manual)') mappingOk++;
    else toCheck.push(`${projects[m.project_slot - 1].name} · ${work_types[m.type_slot - 1].name} (${r.status})`);
  }
  if (missingUids.size) warnings.push({ code: 'mpp_uid_missing', message: `UID di MPP Mapping yang tidak ada di MPP Data: ${[...missingUids].join(', ')}.` });
  if (toCheck.length) warnings.push({ code: 'map_no_dates', message: `Baris MPP Mapping tanpa Plan Start / Finish yang benar: ${toCheck.join('; ')}.` });

  // ── Ringkasan Project: Excel's own results, to compare with the database ──
  const n = (v: Plain) => (typeof v === 'number' ? v : null);
  const nt = (v: Plain) => (typeof v === 'number' ? v : text(v));
  const workbook_check: PhCheckRow[] = projects.map(p => {
    const c = (col: string) => cell(ring, `${col}${10 + p.slot}`);
    const done = text(c('L'))?.match(/^(\d+)/);
    return {
      slot: p.slot, name: text(c('C')) ?? (p.name || null), allocated: n(c('D')), actual: n(c('E')), pct_used: nt(c('F')),
      progress: n(c('G')), earned: n(c('H')), index: nt(c('I')), eac: nt(c('J')), projection: nt(c('K')),
      done: done ? Number(done[1]) : null, over_kritis: n(c('M')), late: n(c('N')), bentrok: n(c('O')),
      prog_vs_hours: text(c('P')), health: text(c('Q')), alarms: n(c('R')),
    };
  });

  const payload: PhPayload = {
    version: PH_PAYLOAD_VERSION,
    file: { name: file.name, modified_at: file.modifiedAt ? file.modifiedAt.toISOString() : null, size: file.size },
    check_ref_date: checkRef,
    settings, work_types, pics, projects, allocations, log,
    mpp: { export_date: exportDate, tasks },
    mpp_map, workbook_check,
  };
  const counts: PhCounts = {
    log_rows: log.length, projects: projects.length, active_projects: active.size, pics: pics.length,
    mpp_tasks: tasks.length, mpp_export_date: exportDate, mapping_rows: mappingRows, mapping_ok: mappingOk,
    links: linkCount,
  };
  return { payload, errors, warnings, counts };
}
