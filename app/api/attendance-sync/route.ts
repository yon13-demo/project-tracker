import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { attendanceConfigured, getAttendanceDay, getHolidays, syncProjectsToAttendance, type ProjectSyncItem } from '@/lib/attendanceServer';
import { holidaySyncRange, staleHolidayDays } from '@/lib/holidays';
import { badgeUpdates, divisionUpdates, jakartaToday, mapLimit, syncDates, toAttendanceRow, type AttendanceRow } from '@/lib/attendanceSync';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const KEEP_DAYS = 60; // attendance_days older than this is deleted

// GET /api/attendance-sync?days=2 — called by the scheduled job in Weave's Supabase (pg_cron),
// with "Authorization: Bearer <CRON_SECRET>". Copies each user's attendance for today and the
// days before it into attendance_days, which only the database itself (weave_dashboard) reads.
export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!attendanceConfigured()) return NextResponse.json({ error: 'Attendance not configured' }, { status: 503 });

  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
  });

  // Attendance days are kept for users only (as before); everyone, admins too, gets their badge number
  // (Project Hours access, schema v11).
  const { data: profiles, error: e1 } = await db.from('profiles').select('id, role');
  if (e1) return NextResponse.json({ error: e1.message }, { status: 500 });
  const users = new Set((profiles ?? []).filter(p => p.role === 'user').map(p => p.id as string));
  const ids = new Set((profiles ?? []).map(p => p.id as string));

  const emails = new Map<string, string>();
  for (let page = 1; page < 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    for (const u of data.users) if (ids.has(u.id) && u.email) emails.set(u.id, u.email);
    if (data.users.length < 1000) break;
  }

  const today = jakartaToday();
  const dates = syncDates(today, Number(request.nextUrl.searchParams.get('days') ?? 2));
  // Users: every date. Admins: today only, just for the badge.
  const jobs = [...emails].flatMap(([id, email]) => (users.has(id) ? dates : [today]).map(date => ({ id, email, date, user: users.has(id) })));
  const syncedAt = new Date().toISOString();
  let failed = 0;
  const departments = new Map<string, string | null>();
  const badges = new Map<string, string>();
  const rows = (await mapLimit(jobs, 8, async j => {
    try {
      const day = await getAttendanceDay(j.email, j.date);
      if (day.badge && !badges.has(j.id)) badges.set(j.id, day.badge);
      if (!j.user) return null;
      if (day.department) departments.set(j.id, day.department);
      return toAttendanceRow(j.id, day, syncedAt);
    } catch { failed++; return null; }
  })).filter((r): r is AttendanceRow => Boolean(r));

  if (rows.length) {
    const { error } = await db.from('attendance_days').upsert(rows, { onConflict: 'user_id,work_date' });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }
  // Department → profiles.division (sorts the task picker). Skipped quietly before schema v7 adds the column.
  if (departments.size) {
    const { data: current, error } = await db.from('profiles').select('id,division').in('id', [...departments.keys()]);
    if (!error) {
      for (const u of divisionUpdates(departments, new Map((current ?? []).map(p => [p.id as string, (p.division as string | null) ?? null])))) {
        await db.from('profiles').update({ division: u.division }).eq('id', u.id);
      }
    }
  }

  // Badge numbers → profile_badges (who may upload / view Project Hours). Skipped quietly before schema v11
  // adds the table, or before the attendance function sends badges.
  if (badges.size) {
    const { data: current, error } = await db.from('profile_badges').select('profile_id,badge_number').in('profile_id', [...badges.keys()]);
    if (!error) {
      const updates = badgeUpdates(badges, new Map((current ?? []).map(b => [b.profile_id as string, (b.badge_number as string | null) ?? null])), syncedAt);
      if (updates.length) await db.from('profile_badges').upsert(updates, { onConflict: 'profile_id' });
    }
  }

  // The dashboard shows "last synced"; only move it when the attendance system actually answered.
  if (failed < jobs.length) {
    await db.from('admin_settings').upsert({ key: 'attendance_synced_at', value: syncedAt, updated_at: syncedAt }, { onConflict: 'key' });
  }
  const holidays = await syncHolidays(db, today);
  const projects = await syncProjects(db);

  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  await db.from('attendance_days').delete().lt('work_date', cutoff);

  return NextResponse.json({ ok: failed === 0, people: emails.size, dates: dates.length, rows: rows.length, badges: badges.size, failed, holidays, projects, synced_at: syncedAt });
}

// Public holidays (last year → next year) into Weave's `holidays`, removing days the attendance system dropped.
// Never fails the sync: before weave_holidays / schema v13 exist this just reports the reason.
async function syncHolidays(db: SupabaseClient, today: string): Promise<number | string> {
  try {
    const range = holidaySyncRange(today);
    const fresh = await getHolidays(range.from, range.to);
    const syncedAt = new Date().toISOString();
    if (fresh.length) {
      const { error } = await db.from('holidays').upsert(fresh.map(h => ({ ...h, synced_at: syncedAt })), { onConflict: 'day' });
      if (error) return error.message;
    }
    const { data: stored, error } = await db.from('holidays').select('day').gte('day', range.from).lte('day', range.to);
    if (error) return error.message;
    const stale = staleHolidayDays((stored ?? []).map(r => r.day as string), fresh, range);
    if (stale.length) await db.from('holidays').delete().in('day', stale);
    return fresh.length;
  } catch (e) {
    return e instanceof Error ? e.message : 'holidays failed';
  }
}

// Push top-level projects (parent_project_id IS NULL) into Absensi's public.projects.
// Never fails the sync: before weave_sync_projects exists this just reports the reason.
async function syncProjects(db: SupabaseClient): Promise<unknown> {
  try {
    let { data, error } = await db
      .from('projects')
      .select('id, project_code, name, company, is_active')
      .is('parent_project_id', null);
    if (error?.code === '42703') {
      ({ data, error } = await db.from('projects').select('id, project_code, name, company, is_active'));
    }
    if (error) return error.message;
    const items: ProjectSyncItem[] = (data ?? []).map(p => ({
      id: String(p.id),
      code: String(p.project_code ?? ''),
      name: String(p.name ?? ''),
      company: String(p.company ?? ''),
      active: p.is_active !== false,
    }));
    return await syncProjectsToAttendance(items, true);
  } catch (e) {
    return e instanceof Error ? e.message : 'projects sync failed';
  }
}
