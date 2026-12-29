// Attendance (vendor clocking system): pure helpers shared by the API route and the work log UI.
// Weave reads it through one narrow database function; see lib/attendanceServer.ts.

export type LeaveType = 'cuti' | 'sakit' | 'izin' | 'menikah' | string;

export type AttendanceProject = {
  weaveId: string | null;
  code: string | null;
  name: string;
  typed: boolean;
};

// One person's attendance for one date, as the API returns it.
export type AttendanceDay = {
  matched: boolean;           // false = the Weave email is not an attendance employee
  date: string;
  hours: number | null;       // clock-in → clock-out span, null = no clocking that day
  overtimeHours: number;
  firstIn: string | null;     // ISO timestamps
  lastOut: string | null;
  tz: string;
  leave: LeaveType | null;    // approved leave on that date
  department?: string | null; // the person's department, when the attendance function sends it
  badge?: string;             // the person's badge number, when the attendance function sends it (Project Hours access)
  project?: AttendanceProject | null;
};

export type HoursRow = { first_in: string | null; last_out: string | null; regular_hours: number | string | null; overtime_hours: number | string | null; tz: string | null };
export type LeaveRow = { leave_type: string; status: string; worked: boolean | null; is_rest_day: boolean | null };

const num = (v: number | string | null | undefined) => (v == null || v === '' ? 0 : Number(v) || 0);

// A view can return more than one row per person per day (e.g. two locations): merge them.
export function summarizeDay(date: string, hours: HoursRow[], leaves: LeaveRow[]): AttendanceDay {
  const ins = hours.map(r => r.first_in).filter((v): v is string => Boolean(v)).sort();
  const outs = hours.map(r => r.last_out).filter((v): v is string => Boolean(v)).sort();
  const total = hours.reduce((s, r) => s + num(r.regular_hours), 0);
  return {
    matched: true,
    date,
    hours: hours.length && (total > 0 || ins.length) ? round2(total) : null,
    overtimeHours: round2(hours.reduce((s, r) => s + num(r.overtime_hours), 0)),
    firstIn: ins[0] ?? null,
    lastOut: outs[outs.length - 1] ?? null,
    tz: hours.find(r => r.tz)?.tz || 'Asia/Jakarta',
    leave: pickLeave(leaves),
  };
}

export const notMatched = (date: string): AttendanceDay =>
  ({ matched: false, date, hours: null, overtimeHours: 0, firstIn: null, lastOut: null, tz: 'Asia/Jakarta', leave: null });

function parseAttendanceProject(raw: unknown): AttendanceProject | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as { weave_id?: unknown; weaveId?: unknown; code?: unknown; name?: unknown; typed?: unknown };
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) return null;
  const rawId = obj.weave_id ?? obj.weaveId;
  const weaveId = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : null;
  const code = typeof obj.code === 'string' && obj.code.trim() ? obj.code.trim() : null;
  return { weaveId, code, name, typed: Boolean(obj.typed) };
}

// The attendance function's reply: { matched, hours: HoursRow[], leaves: LeaveRow[], project?: ... }.
export function fromAttendanceReply(date: string, reply: unknown): AttendanceDay {
  const r = (reply ?? {}) as { matched?: boolean; department?: unknown; badge?: unknown; project?: unknown; hours?: HoursRow[]; leaves?: LeaveRow[] };
  if (!r.matched) return notMatched(date);
  const day: AttendanceDay = summarizeDay(date, Array.isArray(r.hours) ? r.hours : [], Array.isArray(r.leaves) ? r.leaves : []);
  if (typeof r.department === 'string') day.department = r.department;
  const badge = typeof r.badge === 'string' || typeof r.badge === 'number' ? String(r.badge).trim() : '';
  if (badge) day.badge = badge;
  const project = parseAttendanceProject(r.project);
  if (project) day.project = project;
  return day;
}

// Matches an attendance project to a Weave project:
// (1) weaveId, (2) case-insensitive trimmed code, (3) case-insensitive trimmed name.
// Prefers active projects (is_active !== false) when multiple rows match.
export function matchAttendanceProject<T extends { id: string; project_code: string; name: string; is_active?: boolean }>(
  projects: T[],
  att: AttendanceProject | null | undefined,
): T | null {
  if (!att || !projects.length) return null;
  const pick = (matches: T[]) => matches.find(p => p.is_active !== false) ?? matches[0] ?? null;

  if (att.weaveId) {
    const byId = pick(projects.filter(p => p.id === att.weaveId));
    if (byId) return byId;
  }
  const normCode = att.code?.trim().toLowerCase() || '';
  if (normCode) {
    const byCode = pick(projects.filter(p => (p.project_code || '').trim().toLowerCase() === normCode));
    if (byCode) return byCode;
  }
  const normName = att.name.trim().toLowerCase();
  if (normName) {
    const byName = pick(projects.filter(p => (p.name || '').trim().toLowerCase() === normName));
    if (byName) return byName;
  }
  return null;
}

// Clocked in but no clock-out: the day is still open (or the clock-out was forgotten),
// so its hours are not final and must not be compared with what is logged.
export function isClockOpen(day: AttendanceDay): boolean {
  return Boolean(day.firstIn) && !day.lastOut;
}

// Approved leave that was actually taken (not a cuti bersama worked through, not a weekend inside a range).
export function pickLeave(leaves: LeaveRow[]): LeaveType | null {
  const taken = leaves.find(l => l.status === 'approved' && !l.worked && !l.is_rest_day);
  return taken ? taken.leave_type : null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// Attendance hours minus what is logged, rounded to the work log's half-hour step.
// Positive = still to assign, negative = logged more than clocked.
export function hoursGap(attendanceHours: number | null, loggedHours: number): number | null {
  if (attendanceHours == null) return null;
  return Math.round((attendanceHours - loggedHours) * 2) / 2;
}

export function leaveLabel(type: LeaveType): string {
  const labels: Record<string, string> = { cuti: 'Cuti', sakit: 'Sakit', izin: 'Izin', menikah: 'Cuti menikah', cuti_haid: 'Cuti haid' };
  return labels[type] ?? type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, ' ');
}

// "08:59" in the attendance location's time zone.
export function clockTime(iso: string | null, tz: string): string {
  if (!iso) return '–';
  try {
    return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString().slice(11, 16);
  }
}

export const formatHours = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
