import type { SupabaseClient } from '@supabase/supabase-js';
import { NextRequest, NextResponse } from 'next/server';
import { verifyViewer } from '@/lib/apiAuth';
import { attendanceConfigured, syncProjectsToAttendance, type ProjectSyncItem } from '@/lib/attendanceServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RawProjectRow = {
  id: string;
  project_code: string | null;
  name: string | null;
  company: string | null;
  is_active: boolean | null;
  parent_project_id?: string | null;
};

function toSyncItem(p: RawProjectRow): ProjectSyncItem {
  return {
    id: String(p.id),
    code: String(p.project_code ?? ''),
    name: String(p.name ?? ''),
    company: String(p.company ?? ''),
    active: p.is_active !== false,
  };
}

async function loadAllTopLevel(db: SupabaseClient): Promise<ProjectSyncItem[]> {
  let { data, error } = await db
    .from('projects')
    .select('id, project_code, name, company, is_active')
    .is('parent_project_id', null);
  if (error?.code === '42703') {
    ({ data, error } = await db.from('projects').select('id, project_code, name, company, is_active'));
  }
  if (error) throw new Error(error.message);
  return ((data ?? []) as RawProjectRow[]).map(toSyncItem);
}

// POST { projectId?: string } — admin only.
// Pushes one top-level project (or a full snapshot on delete / child-skid move) into the attendance database.
export async function POST(request: NextRequest) {
  const viewer = await verifyViewer(request);
  if (!viewer) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!viewer.isAdmin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  if (!attendanceConfigured()) return NextResponse.json({ skipped: true });

  const body = await request.json().catch(() => ({}));
  const projectId = typeof body?.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : null;

  try {
    if (projectId) {
      let { data, error } = await viewer.db
        .from('projects')
        .select('id, project_code, name, company, is_active, parent_project_id')
        .eq('id', projectId)
        .maybeSingle();
      if (error?.code === '42703') {
        ({ data, error } = await viewer.db
          .from('projects')
          .select('id, project_code, name, company, is_active')
          .eq('id', projectId)
          .maybeSingle());
      }
      if (error) throw new Error(error.message);
      const row = data as RawProjectRow | null;
      if (row && (row.parent_project_id === undefined || row.parent_project_id === null)) {
        const result = await syncProjectsToAttendance([toSyncItem(row)], false);
        return NextResponse.json({ ok: true, result });
      }
    }

    const allTopLevel = await loadAllTopLevel(viewer.db);
    const result = await syncProjectsToAttendance(allTopLevel, true);
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : 'Project sync failed' },
      { status: 502 },
    );
  }
}
