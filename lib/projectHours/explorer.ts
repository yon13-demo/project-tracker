// The Project Hours Explorer's data (ph_explorer() in schema v11) and the pure helpers its pages use.
// Every number comes from the database; this file only filters, orders, formats and groups by week.

export type PhHealth = 'KRITIS' | 'WASPADA' | 'ON TRACK' | 'Belum mulai' | 'Tidak aktif';

export type PhTypeRow = {
  slot: number; name: string; allocated: number; actual: number; remaining: number; pct_used: number;
  status: 'Selesai' | 'Berjalan' | 'Belum Mulai' | string; quota_alert: string; progress: number; earned: number;
  idx: number | null; eac: number | null; projection: number | null; prog_vs_hours: string; pic_last: string | null;
  n_pics: number; man_days: number; first_log: string | null; last_log: string | null;
  plan_start: string | null; plan_finish: string | null; plan_status: string; mpp_task: string | null; mpp_pct: number | null;
  actual_start: string | null; actual_finish: string | null; status_start: string; status_finish: string; remark?: string | null;
  // v28: the weekly meeting's status from MS Project (mpp_pct is then that %, 0..1; without a date it is the workbook's)
  mpp_pct_date?: string | null; mpp_pct_prev?: number | null; mpp_actual_start?: string | null; mpp_actual_finish?: string | null;
  // v33: leaf sub-task counts under a standard stage (e.g. Montreal Process P&ID 5/5)
  sub_total?: number; sub_done?: number;
};

export type PhProject = {
  slot: number; name: string; code: string | null; client: string | null; health: PhHealth | string;
  alarms: number; n_kritis_alarms: number; n_waspada_alarms: number; alarm_list: string[];
  allocated: number; actual: number; pct_used: number | null; progress: number; earned: number;
  idx: number | null; eac: number | null; projection: number | null; n_done: number; n_over: number; n_kritis: number;
  late: number; bentrok: number; prog_vs_hours: string; plan_start: string | null; plan_finish: string | null;
  pics: string[]; types: PhTypeRow[];
  remarks?: string | null; mgmt_note?: string | null; project_id?: string | null; project_name?: string | null; alarm_text?: string;
  demo?: boolean;   // v25: a demo project (a copy of a plan to try Rencana on); never on the TV
};

export type PhPicWeek = { start: string; hours: number; bentrok_days: number };
export type PhPic = {
  slot: number; name: string; total_hours: number; share: number; work_days: number; bentrok_days: number; multi_days: number;
  jobs: number; jobs_allocated: number; alert: string; hours_week: number; hours_month: number; bentrok_days_month: number;
  weeks: PhPicWeek[];
};

export type PhLogEntry = {
  row_no: number; date: string | null; project: string | null; work_type: string | null; pic: string | null;
  hours: number; hours_entered: number | null; progress: number | null; done: boolean; note: string | null; flag: string | null;
};

export type PhPortfolio = {
  allocated: number; actual: number; pct_used: number; progress: number; earned: number; idx: number | null;
  eac: number | null; projection: number | null; n_done: number; n_types: number; over_kritis: number; late: number;
  bentrok: number; alarms: number; active: number; n_kritis: number; n_waspada: number; n_on_track: number;
  n_not_started: number; most_attention: string;
};

export type PhData = {
  discipline?: { key: 'electrical_automation' | 'process'; label: string; short_label: string; task_names?: string[]; short_names?: string[] };
  generated_at: string; today: string; ref_date: string;
  upload: null | { id: number; uploaded_at: string; mpp_export_date: string | null; file_modified_at: string | null;
    file_name?: string; uploaded_by?: string | null; check_ok?: boolean; counts?: Record<string, number>; native?: boolean };
  settings: null | { hours_per_day: number; warn_pct: number; crit_pct: number; workdays_per_week: number; index_ok: number;
    index_warn: number; index_min_used: number; overrun_pct: number; manual_ref_date: string | null };
  portfolio: PhPortfolio | null;
  work_types: { slot: number; name: string }[];
  weeks: string[];
  projects: PhProject[];
  pics: PhPic[];
  log: PhLogEntry[];
};

// ── Formatting (Indonesian, like the rest of Weave) ──
const nf1 = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
export const fmtNum = (n: number) => (Math.abs(n) >= 100 ? nf0.format(Math.round(n)) : nf1.format(n));
export const fmtH = (n: number) => `${fmtNum(n)} h`;
export function fmtPctF(f: number | null | undefined): string {
  if (f == null || Number.isNaN(f)) return '–';
  const p = f * 100;
  if (p === 0) return '0%';
  return `${Math.abs(p) < 10 ? nf1.format(Math.round(p * 10) / 10) : nf0.format(Math.round(p))}%`;
}
export const fmtIdx = (n: number | null) => (n == null ? '–' : n.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
export function fmtDate(iso: string | null | undefined, style: 'short' | 'long' | 'day' = 'short'): string {
  if (!iso) return '–';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (style === 'long') return `${d} ${MONTHS[m - 1]} ${y}`;
  if (style === 'day') return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]}`;
  return `${d} ${MONTHS[m - 1]} ${String(y).slice(2)}`;
}
export function initials(name: string): string {
  const w = name.trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '?';
  return (w.length === 1 ? w[0].slice(0, 2) : w[0][0] + w[w.length - 1][0]).toUpperCase();
}

// ── Project shapes ──
export type Dot = 'done' | 'run' | 'todo' | 'none';
export function stage(p: PhProject): { dots: Dot[]; current: PhTypeRow | null; label: string } {
  const dots: Dot[] = p.types.map(t => (t.status === 'Selesai' ? 'done' : t.status === 'Berjalan' ? 'run'
    : t.allocated === 0 && t.actual === 0 ? 'none' : 'todo'));
  const i = dots.indexOf('run') >= 0 ? dots.indexOf('run') : dots.indexOf('todo');
  const current = i >= 0 ? p.types[i] : null;
  const label = current ? `Tahap ${current.slot} dari ${p.types.length}` : dots.includes('done') ? 'Semua tahap selesai' : 'Belum ada tahap';
  return { dots, current, label };
}

// Hours used against progress, in percentage points: hours running ahead of progress is the warning sign.
export function hoursGapNote(p: Pick<PhProject, 'pct_used' | 'progress'>): { behind: boolean; text: string } {
  const used = p.pct_used ?? 0;
  if (used === 0 && p.progress === 0) return { behind: false, text: 'Belum ada jam' };
  const gap = Math.round((used - p.progress) * 100);
  return gap > 0 ? { behind: true, text: `${gap}% di belakang progress` } : { behind: false, text: `${Math.abs(gap)}% di depan progress` };
}

// The card's flag: Test and Commissioning's plan finish, or how late it is.
export function planFinish(p: PhProject): { late: boolean; text: string; date: string | null } {
  const tc = p.types.find(t => t.slot === 8);
  const late = tc?.status_finish?.match(/^Terlambat \d+ hr/);
  if (late) return { late: true, text: late[0], date: tc?.plan_finish ?? null };
  const date = tc?.plan_finish ?? p.plan_finish;
  return { late: false, text: fmtDate(date), date };
}

const HEALTH_RANK: Record<string, number> = { KRITIS: 0, WASPADA: 1, 'Belum mulai': 2, 'ON TRACK': 3, 'Tidak aktif': 4 };
export const urgencyRank = (p: PhProject) => (HEALTH_RANK[p.health] ?? 5) * 1000 - p.alarms * 10 - Math.round(((p.pct_used ?? 0) - p.progress) * 9);

export type SortKey = 'finish' | 'progress' | 'allocated' | 'alarms';
export function sortProjects(list: PhProject[], by: SortKey): PhProject[] {
  const out = [...list];
  if (by === 'alarms') return out.sort((a, b) => b.alarms - a.alarms || urgencyRank(a) - urgencyRank(b));
  if (by === 'progress') return out.sort((a, b) => b.progress - a.progress);
  if (by === 'allocated') return out.sort((a, b) => b.allocated - a.allocated);
  const f = (p: PhProject) => planFinish(p).date ?? '9999';
  return out.sort((a, b) => f(a).localeCompare(f(b)));
}

// ── Filters (kept in the URL) ──
export type Filters = { q: string; project: number[]; type: number[]; pic: string[]; health: string[]; from: string; to: string; asOf: string };
export const NO_FILTERS: Filters = { q: '', project: [], type: [], pic: [], health: [], from: '', to: '', asOf: '' };

// Period presets of the filter bar (owner, 8 Dec): they fill "Dari" and "Sampai"; a quarter is Jan–Mar, Apr–Jun, …
export type PeriodPreset = 'bulan-ini' | 'bulan-lalu' | 'kuartal-ini' | 'kuartal-depan' | 'tahun-ini' | 'tahun-depan';
export const PERIODS: { id: PeriodPreset; label: string }[] = [
  { id: 'bulan-ini', label: 'Bulan ini' }, { id: 'bulan-lalu', label: 'Bulan lalu' }, { id: 'kuartal-ini', label: 'Kuartal ini' },
  { id: 'kuartal-depan', label: 'Kuartal depan' }, { id: 'tahun-ini', label: 'Tahun ini' }, { id: 'tahun-depan', label: 'Tahun depan' },
];
export function periodRange(id: PeriodPreset, today: string): { from: string; to: string } {
  const y = +today.slice(0, 4), m = +today.slice(5, 7) - 1;            // month counted from 0
  const span = (y0: number, m0: number, months: number) => ({
    from: new Date(Date.UTC(y0, m0, 1)).toISOString().slice(0, 10),
    to: new Date(Date.UTC(y0, m0 + months, 0)).toISOString().slice(0, 10),   // day 0 of the next month = the last day
  });
  const q = m - (m % 3);
  switch (id) {
    case 'bulan-ini': return span(y, m, 1);
    case 'bulan-lalu': return span(y, m - 1, 1);
    case 'kuartal-ini': return span(y, q, 3);
    case 'kuartal-depan': return span(y, q + 3, 3);
    case 'tahun-ini': return span(y, 0, 12);
    case 'tahun-depan': return span(y + 1, 0, 12);
  }
}
export const periodOf = (from: string, to: string, today: string): PeriodPreset | '' =>
  (from && to && PERIODS.find(p => { const r = periodRange(p.id, today); return r.from === from && r.to === to; })?.id) || '';

export function filtersToParams(f: Filters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.q) p.set('q', f.q);
  if (f.project.length) p.set('project', f.project.join(','));
  if (f.type.length) p.set('type', f.type.join(','));
  if (f.pic.length) p.set('pic', f.pic.join(','));
  if (f.health.length) p.set('health', f.health.join(','));
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.asOf) p.set('asof', f.asOf);
  return p;
}
export function filtersFromParams(p: URLSearchParams): Filters {
  const list = (k: string) => (p.get(k) ?? '').split(',').map(s => s.trim()).filter(Boolean);
  const nums = (k: string) => list(k).map(Number).filter(Number.isFinite);
  const date = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(p.get(k) ?? '') ? p.get(k)! : '');
  return { q: p.get('q') ?? '', project: nums('project'), type: nums('type'), pic: list('pic'), health: list('health'), from: date('from'), to: date('to'), asOf: date('asof') };
}

const k = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

export function filterData(d: PhData, f: Filters): PhData {
  const q = k(f.q);
  const projectFiltered = Boolean(q || f.project.length || f.health.length);
  const projects = d.projects
    .filter(p => !f.project.length || f.project.includes(p.slot))
    .filter(p => !f.health.length || f.health.includes(p.health))
    .filter(p => !q || [p.name, p.code, p.client].some(s => k(s).includes(q)))
    .map(p => (f.type.length ? { ...p, types: p.types.filter(t => f.type.includes(t.slot)) } : p));
  const names = new Set(projects.map(p => k(p.name)));
  const typeNames = new Set(d.work_types.filter(t => f.type.includes(t.slot)).map(t => k(t.name)));
  const pics = new Set(f.pic.map(k));
  const log = d.log
    .filter(l => !projectFiltered || names.has(k(l.project)))
    .filter(l => !f.type.length || typeNames.has(k(l.work_type)))
    .filter(l => !f.pic.length || pics.has(k(l.pic)))
    .filter(l => !f.from || (l.date ?? '') >= f.from)
    .filter(l => !f.to || (l.date ?? '9999') <= f.to);
  return { ...d, projects, log, pics: f.pic.length ? d.pics.filter(p => pics.has(k(p.name))) : d.pics };
}

// ── Weeks ──
const day = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
export const addDays = (iso: string, n: number) => new Date(day(iso) + n * 86_400_000).toISOString().slice(0, 10);
export const mondayOf = (iso: string) => addDays(iso, -((new Date(day(iso)).getUTCDay() + 6) % 7));
export const weeksBack = (ref: string, n: number) => Array.from({ length: n }, (_, i) => addDays(mondayOf(ref), -7 * (n - 1 - i)));

export function weeklyHours(log: PhLogEntry[], weeks: string[]): number[] {
  return weeks.map(w => log.filter(l => l.date && l.date >= w && l.date < addDays(w, 7)).reduce((s, l) => s + l.hours, 0));
}

// Earned hours at the end of each week: allocated × the highest progress reached by then (Selesai = 100%).
export function earnedByWeek(projects: PhProject[], log: PhLogEntry[], weeks: string[]): number[] {
  return weeks.map(w => {
    const end = addDays(w, 6);
    let earned = 0;
    for (const p of projects) for (const t of p.types) {
      if (!t.allocated) continue;
      const rows = log.filter(l => l.date && l.date <= end && k(l.project) === k(p.name) && k(l.work_type) === k(t.name));
      const done = rows.some(l => l.done || l.progress === 1);
      const prog = done ? 1 : Math.max(0, ...rows.map(l => l.progress ?? 0));
      earned += t.allocated * prog;
    }
    return Math.round(earned * 100) / 100;
  });
}

export type DayBlock = { project: string; work_type: string; hours: number; flag: string };
export function picDays(log: PhLogEntry[], pic: string, monday: string, n = 5): { date: string; hours: number; blocks: DayBlock[] }[] {
  return Array.from({ length: n }, (_, i) => addDays(monday, i)).map(date => {
    const rows = log.filter(l => l.date === date && k(l.pic) === k(pic));
    const blocks = new Map<string, DayBlock>();
    for (const l of rows) {
      const key = `${l.project}|${l.work_type}`;
      const b = blocks.get(key) ?? { project: l.project ?? '–', work_type: l.work_type ?? '–', hours: 0, flag: l.flag ?? 'OK' };
      b.hours += l.hours;
      if (l.flag === 'BENTROK (overload)') b.flag = l.flag;
      blocks.set(key, b);
    }
    return { date, hours: rows.reduce((s, l) => s + l.hours, 0), blocks: [...blocks.values()] };
  });
}

// The weekly meeting's progress from MS Project (v28), next to Log Harian's: only a dated status counts (the workbook's
// old "MPP %" has no date). A project's: weighted by allocated hours over its types that have one.
export function mppOf(t: Pick<PhTypeRow, 'mpp_pct' | 'mpp_pct_date' | 'mpp_pct_prev'>): { pct: number; date: string; prev: number | null } | null {
  return t.mpp_pct_date && t.mpp_pct != null ? { pct: Number(t.mpp_pct), date: t.mpp_pct_date, prev: t.mpp_pct_prev ?? null } : null;
}
export function projectMpp(types: Pick<PhTypeRow, 'mpp_pct' | 'mpp_pct_date' | 'mpp_pct_prev' | 'allocated'>[]): { pct: number; date: string; prev: number | null } | null {
  const xs = types.map(t => ({ m: mppOf(t), w: Number(t.allocated) || 0 })).filter((x): x is { m: NonNullable<ReturnType<typeof mppOf>>; w: number } => Boolean(x.m));
  if (!xs.length) return null;
  const w = xs.reduce((a, x) => a + x.w, 0);
  const avg = (f: (x: (typeof xs)[number]) => number) => (w > 0 ? xs.reduce((a, x) => a + f(x) * x.w, 0) / w : xs.reduce((a, x) => a + f(x), 0) / xs.length);
  const withPrev = xs.every(x => x.m.prev != null);
  return { pct: avg(x => x.m.pct), date: xs.map(x => x.m.date).sort().pop()!, prev: withPrev ? avg(x => x.m.prev!) : null };
}

// ── Log hours helpers (Log Jam tab, Ringkasan, Tim, Timeline, drawers) ──
// Combines workbook Setup PICs with any PIC who logged hours in Weave (e.g. Alfin, Ijlaluddin, Mochamad)
// so no one with logged hours disappears from PIC strips, filters, or Tim cards.
export function allLogPics(data: Pick<PhData, 'pics' | 'log' | 'settings' | 'weeks'>): PhPic[] {
  const hpd = data.settings?.hours_per_day ?? 8;
  const seen = new Set(data.pics.map(p => k(p.name)));
  const extraNames: string[] = [];
  for (const l of data.log) {
    const n = (l.pic ?? '').trim();
    if (n && !seen.has(k(n))) { seen.add(k(n)); extraNames.push(n); }
  }
  if (!extraNames.length) return data.pics;
  const totalAll = data.log.reduce((s, l) => s + (l.hours || 0), 0);
  const extras: PhPic[] = extraNames.sort((a, b) => a.localeCompare(b, 'id')).map((name, i) => {
    const rows = data.log.filter(l => k(l.pic) === k(name));
    const hours = rows.reduce((s, l) => s + (l.hours || 0), 0);
    const byDay = new Map<string, { h: number; keys: Set<string> }>();
    const jobs = new Set<string>();
    for (const l of rows) {
      if (l.project && l.work_type) jobs.add(`${k(l.project)}|${k(l.work_type)}`);
      if (!l.date) continue;
      const d = byDay.get(l.date) ?? { h: 0, keys: new Set<string>() };
      d.h += l.hours || 0;
      if (l.project && l.work_type) d.keys.add(`${k(l.project)}|${k(l.work_type)}`);
      byDay.set(l.date, d);
    }
    let bentrok_days = 0, multi_days = 0;
    for (const d of byDay.values()) {
      if (d.h > hpd) bentrok_days++;
      else if (d.keys.size > 1) multi_days++;
    }
    const weeks: PhPicWeek[] = (data.weeks ?? []).map(w => {
      const end = addDays(w, 7);
      let wh = 0, wb = 0;
      for (const [dt, d] of byDay) if (dt >= w && dt < end) { wh += d.h; if (d.h > hpd) wb++; }
      return { start: w, hours: wh, bentrok_days: wb };
    });
    return {
      slot: 100 + i + 1, name, total_hours: hours, share: totalAll > 0 ? hours / totalAll : 0,
      work_days: byDay.size, bentrok_days, multi_days, jobs: jobs.size, jobs_allocated: 0,
      alert: hours === 0 ? '-' : bentrok_days > 0 ? 'BENTROK' : 'Normal',
      hours_week: weeks[weeks.length - 1]?.hours ?? 0, hours_month: hours, bentrok_days_month: bentrok_days, weeks,
    };
  });
  return [...data.pics, ...extras];
}

export type LogDayGroup = { date: string; hours: number; pics: string[]; bentrok: boolean; entries: PhLogEntry[] };
export type LogBreakdownItem = { name: string; hours: number; share: number; entries: number; days: number; bentrokDays: number };
export type LogSummary = {
  totalHours: number; entries: number; workDays: number; picCount: number; projectCount: number;
  bentrokCount: number; multiCount: number; firstDate: string | null; lastDate: string | null;
  byDate: LogDayGroup[]; byProject: LogBreakdownItem[]; byPic: LogBreakdownItem[]; byType: LogBreakdownItem[];
};

export function summarizeLog(log: PhLogEntry[], hoursPerDay = 8): LogSummary {
  const totalHours = log.reduce((s, l) => s + (l.hours || 0), 0);
  const dates = new Set<string>();
  const pics = new Set<string>();
  const projects = new Set<string>();
  let bentrokCount = 0, multiCount = 0;
  let firstDate: string | null = null, lastDate: string | null = null;

  const dayMap = new Map<string, { hours: number; pics: Set<string>; picDay: Map<string, number>; entries: PhLogEntry[] }>();
  const projMap = new Map<string, { hours: number; entries: number; days: Set<string>; bentrokDays: Set<string> }>();
  const picMap = new Map<string, { hours: number; entries: number; days: Set<string>; dayHours: Map<string, number> }>();
  const typeMap = new Map<string, { hours: number; entries: number; days: Set<string>; bentrokDays: Set<string> }>();

  for (const l of log) {
    const h = l.hours || 0;
    if (l.flag === 'BENTROK (overload)') bentrokCount++;
    else if (l.flag === 'Multi-task') multiCount++;
    if (l.date) {
      dates.add(l.date);
      if (!firstDate || l.date < firstDate) firstDate = l.date;
      if (!lastDate || l.date > lastDate) lastDate = l.date;
      const g = dayMap.get(l.date) ?? { hours: 0, pics: new Set<string>(), picDay: new Map<string, number>(), entries: [] };
      g.hours += h;
      if (l.pic) {
        g.pics.add(l.pic);
        g.picDay.set(l.pic, (g.picDay.get(l.pic) ?? 0) + h);
      }
      g.entries.push(l);
      dayMap.set(l.date, g);
    }
    const pn = l.project || 'Tanpa proyek';
    if (l.project) projects.add(l.project);
    const pm = projMap.get(pn) ?? { hours: 0, entries: 0, days: new Set<string>(), bentrokDays: new Set<string>() };
    pm.hours += h; pm.entries++;
    if (l.date) { pm.days.add(l.date); if (l.flag === 'BENTROK (overload)') pm.bentrokDays.add(`${l.date}|${l.pic ?? ''}`); }
    projMap.set(pn, pm);

    const cn = l.pic || 'Tanpa PIC';
    if (l.pic) pics.add(l.pic);
    const cm = picMap.get(cn) ?? { hours: 0, entries: 0, days: new Set<string>(), dayHours: new Map<string, number>() };
    cm.hours += h; cm.entries++;
    if (l.date) { cm.days.add(l.date); cm.dayHours.set(l.date, (cm.dayHours.get(l.date) ?? 0) + h); }
    picMap.set(cn, cm);

    const tn = l.work_type || 'Tanpa tipe';
    const tm = typeMap.get(tn) ?? { hours: 0, entries: 0, days: new Set<string>(), bentrokDays: new Set<string>() };
    tm.hours += h; tm.entries++;
    if (l.date) { tm.days.add(l.date); if (l.flag === 'BENTROK (overload)') tm.bentrokDays.add(`${l.date}|${l.pic ?? ''}`); }
    typeMap.set(tn, tm);
  }

  const byDate: LogDayGroup[] = [...dayMap.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, g]) => ({
      date, hours: g.hours, pics: [...g.pics].sort((a, b) => a.localeCompare(b, 'id')),
      bentrok: [...g.picDay.values()].some(v => v > hoursPerDay) || g.entries.some(e => e.flag === 'BENTROK (overload)'),
      entries: [...g.entries].sort((a, b) => (a.pic ?? '').localeCompare(b.pic ?? '', 'id') || b.hours - a.hours || a.row_no - b.row_no),
    }));

  const toList = (m: Map<string, { hours: number; entries: number; days: Set<string>; bentrokDays: Set<string> }>): LogBreakdownItem[] =>
    [...m.entries()].map(([name, x]) => ({
      name, hours: x.hours, share: totalHours > 0 ? x.hours / totalHours : 0,
      entries: x.entries, days: x.days.size, bentrokDays: x.bentrokDays.size,
    })).sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name, 'id'));

  const byPic: LogBreakdownItem[] = [...picMap.entries()].map(([name, x]) => ({
    name, hours: x.hours, share: totalHours > 0 ? x.hours / totalHours : 0,
    entries: x.entries, days: x.days.size,
    bentrokDays: [...x.dayHours.values()].filter(v => v > hoursPerDay).length,
  })).sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name, 'id'));

  return {
    totalHours, entries: log.length, workDays: dates.size, picCount: pics.size, projectCount: projects.size,
    bentrokCount, multiCount, firstDate, lastDate,
    byDate, byProject: toList(projMap), byPic, byType: toList(typeMap),
  };
}
