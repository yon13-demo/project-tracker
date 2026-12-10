// Schedule Pace & Planned Value (EVM) helpers shared between /proyek and /proyek/[kode],
// matching dashBoc TV slides (1A: Mon–Fri working days with weekend fallback; 2A: 5% tolerance, >15% or overdue = Kritis).

export const PACE_WARN = -0.05;
export const PACE_CRIT = -0.15;
export const PACE_AHEAD = 0.10;

export type PaceState =
  | 'done'
  | 'overdue'
  | 'behind_crit'
  | 'behind_warn'
  | 'ahead'
  | 'on_pace'
  | 'upcoming'
  | 'unscheduled';

export type PlanPaceInput = {
  plan_start?: string | null;
  plan_finish?: string | null;
  allocated?: number | null;
  progress?: number | null;
  status?: string | null;
  mpp_pct?: number | null;
  mpp_pct_date?: string | null;
};

export type TaskPace = {
  hasPlan: boolean;
  planPct: number | null;
  planHours: number | null;
  effPct: number;
  earnedHours: number | null;
  varPct: number | null;
  varHours: number | null;
  remHours: number;
  elapsedDays: number;
  totalDays: number;
  useCal: boolean;
  daysUntilStart: number;
  daysOverdue: number;
  state: PaceState;
};

export type ProjectPace = {
  hasPlan: boolean;
  planPct: number | null;
  planHours: number;
  effPct: number;
  effHours: number;
  varPct: number | null;
  varHours: number;
  behindCrit: number;
  behindWarn: number;
  overdue: number;
  critHours: number;
  warnHours: number;
  overdueHours: number;
};

const dayMs = (iso: string) => Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
const diffDays = (a: string, b: string) => Math.round((dayMs(a) - dayMs(b)) / 86_400_000);

/** Inclusive Mon–Fri working days between two YYYY-MM-DD dates (O(1)). */
export function workdaysCount(startIso: string | null | undefined, endIso: string | null | undefined): number {
  if (!startIso || !endIso) return 0;
  const s = startIso.slice(0, 10);
  const e = endIso.slice(0, 10);
  if (e < s) return 0;
  const a = Math.round(dayMs(s) / 86_400_000);
  const b = Math.round(dayMs(e) / 86_400_000);
  const total = b - a + 1;
  const fullWeeks = Math.floor(total / 7);
  const rem = total % 7;
  let n = fullWeeks * 5;
  const dow0 = new Date(a * 86_400_000).getUTCDay();
  for (let i = 0; i < rem; i++) {
    const d = (dow0 + i) % 7;
    if (d >= 1 && d <= 5) n++;
  }
  return n;
}

export function effectiveProgress(t: PlanPaceInput): number {
  const own = t.status === 'Selesai' ? 1 : Math.max(0, Math.min(1, Number(t.progress) || 0));
  const mpp = t.mpp_pct_date && t.mpp_pct != null ? Math.max(0, Math.min(1, Number(t.mpp_pct) || 0)) : 0;
  return Math.max(own, mpp);
}

export function isTaskDone(t: PlanPaceInput): boolean {
  return t.status === 'Selesai' || effectiveProgress(t) >= 0.9995;
}

export function planPace(t: PlanPaceInput, refDate: string): TaskPace {
  const ref = refDate.slice(0, 10);
  const alloc = Math.max(0, Number(t.allocated) || 0);
  const eff = effectiveProgress(t);
  const done = isTaskDone(t);
  const earnedHours = alloc > 0 ? alloc * eff : null;
  const remHours = done ? 0 : Math.max(0, alloc * (1 - eff));

  if (!t.plan_start || !t.plan_finish) {
    return {
      hasPlan: false, planPct: null, planHours: null, effPct: eff, earnedHours, varPct: null, varHours: null,
      remHours, elapsedDays: 0, totalDays: 0, useCal: false, daysUntilStart: 0, daysOverdue: 0,
      state: done ? 'done' : 'unscheduled',
    };
  }

  const s = t.plan_start.slice(0, 10);
  const fRaw = t.plan_finish.slice(0, 10);
  const f = fRaw < s ? s : fRaw;

  const wdTotal = workdaysCount(s, f);
  const useCal = wdTotal === 0; // Weekend-scheduled tasks (e.g. FAT Sat–Sun) fall back to calendar days
  const totalDays = useCal ? (diffDays(f, s) + 1) : wdTotal;
  const elapsedDays = ref < s ? 0 : ref >= f ? totalDays : (useCal ? (diffDays(ref, s) + 1) : workdaysCount(s, ref));
  const planPct = ref < s ? 0 : ref >= f ? 1 : Math.max(0, Math.min(1, elapsedDays / Math.max(1, totalDays)));
  const planHours = alloc > 0 ? alloc * planPct : null;
  const varPct = eff - planPct;
  const varHours = alloc > 0 ? alloc * varPct : null;
  const daysUntilStart = ref < s ? diffDays(s, ref) : 0;
  const daysOverdue = !done && ref > f ? diffDays(ref, f) : 0;

  let state: PaceState;
  if (done) state = 'done';
  else if (daysOverdue > 0) state = 'overdue';
  else if (planPct === 0) state = eff >= 0.05 ? 'ahead' : 'upcoming';
  else if (varPct < PACE_CRIT) state = 'behind_crit';
  else if (varPct < PACE_WARN) state = 'behind_warn';
  else if (varPct >= PACE_AHEAD) state = 'ahead';
  else state = 'on_pace';

  return {
    hasPlan: true, planPct, planHours, effPct: eff, earnedHours, varPct, varHours,
    remHours, elapsedDays, totalDays, useCal, daysUntilStart, daysOverdue, state,
  };
}

export function projectPlanPace(types: PlanPaceInput[], refDate: string, fallbackProgress = 0): ProjectPace {
  const paces = types.map(t => ({ t, pc: planPace(t, refDate) }));
  const scheduled = paces.filter(x => x.pc.hasPlan);
  if (!scheduled.length) {
    return {
      hasPlan: false, planPct: null, planHours: 0, effPct: fallbackProgress, effHours: 0,
      varPct: null, varHours: 0, behindCrit: 0, behindWarn: 0, overdue: 0,
      critHours: 0, warnHours: 0, overdueHours: 0,
    };
  }
  const totalAlloc = types.reduce((a, t) => a + Math.max(0, Number(t.allocated) || 0), 0);
  let planPct: number;
  let planHours = 0;
  let effP: number;
  let effHours = 0;
  if (totalAlloc > 0) {
    for (const { t, pc } of paces) {
      const al = Math.max(0, Number(t.allocated) || 0);
      planHours += al * (pc.planPct ?? 0);
      effHours += al * pc.effPct;
    }
    planPct = planHours / totalAlloc;
    effP = effHours / totalAlloc;
  } else {
    planPct = scheduled.reduce((a, x) => a + (x.pc.planPct ?? 0), 0) / scheduled.length;
    effP = scheduled.reduce((a, x) => a + x.pc.effPct, 0) / scheduled.length;
  }
  const bc = paces.filter(x => x.pc.state === 'behind_crit');
  const bw = paces.filter(x => x.pc.state === 'behind_warn');
  const ov = paces.filter(x => x.pc.state === 'overdue');
  const lag = (arr: typeof paces) => arr.reduce((a, x) => a + Math.max(0, -(x.pc.varHours ?? 0)), 0);
  return {
    hasPlan: true, planPct, planHours, effPct: effP, effHours,
    varPct: effP - planPct, varHours: effHours - planHours,
    behindCrit: bc.length, behindWarn: bw.length, overdue: ov.length,
    critHours: lag(bc), warnHours: lag(bw), overdueHours: lag(ov),
  };
}

export function fmtSignedPct(f: number): string {
  const p = Math.round(f * 100);
  return p > 0 ? `+${p}%` : p < 0 ? `−${-p}%` : '0%';
}

export function fmtSignedHours(h: number): string {
  const r = Math.round(h);
  const abs = Math.abs(r).toLocaleString('id-ID');
  return r > 0 ? `+${abs} h` : r < 0 ? `−${abs} h` : '0 h';
}

export function paceBadge(pc: TaskPace): { label: string; delta: string; tone: 'ok' | 'warn' | 'bad' | 'muted' } {
  const dh = pc.varHours != null ? Math.round(pc.varHours) : null;
  switch (pc.state) {
    case 'done':
      return { label: 'Tuntas', delta: '', tone: 'ok' };
    case 'overdue':
      return { label: `Lewat ${pc.daysOverdue} hr`, delta: dh != null && dh < 0 ? fmtSignedHours(dh) : '', tone: 'bad' };
    case 'behind_crit':
      return { label: `Tertinggal ${fmtSignedPct(pc.varPct ?? 0)}`, delta: dh != null && dh < 0 ? fmtSignedHours(dh) : '', tone: 'bad' };
    case 'behind_warn':
      return { label: `Tertinggal ${fmtSignedPct(pc.varPct ?? 0)}`, delta: dh != null && dh < 0 ? fmtSignedHours(dh) : '', tone: 'warn' };
    case 'ahead':
      return { label: `Lebih cepat ${fmtSignedPct(pc.varPct ?? 0)}`, delta: dh != null && dh > 0 ? fmtSignedHours(dh) : '', tone: 'ok' };
    case 'on_pace':
      return { label: 'Sesuai plan', delta: dh != null && Math.abs(dh) >= 1 ? fmtSignedHours(dh) : '', tone: 'ok' };
    case 'upcoming':
      return { label: `Mulai H−${pc.daysUntilStart}`, delta: '', tone: 'muted' };
    default:
      return { label: 'Belum terjadwal', delta: '', tone: 'muted' };
  }
}
