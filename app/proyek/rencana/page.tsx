'use client';

// Rencana: every active project's plan in one Gantt (DHTMLX Gantt PRO, evaluation; GANTT_RESEARCH.md, 3 Dec 2026).
// Data: ph_explorer() for the projects and their MS Project dates, then ph_plan_get() for each project linked to Weave
// (schema v12), holidays from ph_calendar (v13), the Automation people for the "Tim" lanes from ph_team (v15). Read-only for viewers; planners edit and save (ph_plan_apply, v13).
import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { supabase } from '@/lib/supabase';
import { Gate, Nav, type PhAccess } from '@/components/proyek/Shell';
import { fmtDate, type PhData } from '@/lib/projectHours/explorer';
import { planCoverage, type PlanGet, type TeamMember } from '@/lib/projectHours/rencana';

const RencanaGantt = dynamic(() => import('@/components/proyek/RencanaGantt'), {
  ssr: false,
  loading: () => <div className="ph-skeleton" style={{ height: 520 }} />,
});

export default function RencanaPage() {
  return <Gate need="view">{(access, name) => <Rencana access={access} name={name} />}</Gate>;
}

function Rencana({ access, name }: { access: PhAccess; name: string }) {
  const [data, setData] = useState<PhData | null>(null);
  const [plans, setPlans] = useState<Record<string, PlanGet | undefined>>({});
  const [error, setError] = useState<string | null>(null);
  const [planNote, setPlanNote] = useState<string | null>(null);
  const [holidays, setHolidays] = useState<string[]>([]);
  const [holidayNames, setHolidayNames] = useState<Record<string, string>>({});
  const [team, setTeam] = useState<TeamMember[] | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const { data: d, error: e } = await supabase.rpc('ph_explorer', { p: {} });
    if (e) return setError(e.message);
    const ph = d as PhData;
    const ids = [...new Set(ph.projects.map(p => p.project_id).filter((x): x is string => !!x))];
    const got = await Promise.all(ids.map(id => supabase.rpc('ph_plan_get', { p_project: id })));
    const map: Record<string, PlanGet | undefined> = {};
    let failed: string | null = null;
    got.forEach((r, i) => { if (r.error) failed = r.error.message; else map[ids[i]] = r.data as PlanGet; });
    setPlanNote(failed ? (/ph_plan_get|function|schema cache/i.test(failed) ? 'Plan Weave belum terpasang di database (schema v12); yang tampil adalah tanggal MS Project.' : failed) : null);
    // Public holidays for the chart's calendar (ph_calendar, v13); without v13 the chart simply has none.
    const from = `${Number(ph.ref_date.slice(0, 4)) - 2}-01-01`, to = `${Number(ph.ref_date.slice(0, 4)) + 3}-12-31`;
    const cal = await supabase.rpc('ph_calendar', { p_from: from, p_to: to });
    const hol = cal.error ? [] : ((cal.data as { holidays: { day: string; name?: string }[] }).holidays ?? []);
    setHolidays(hol.map(h => h.day));
    setHolidayNames(Object.fromEntries(hol.map(h => [h.day, h.name ?? 'hari libur'])));
    // Without v15 there is no team list: the "Tim" lanes then only show who logged hours, and no PIC can be planned.
    const tm = await supabase.rpc('ph_team');
    setTeam(tm.error ? null : (tm.data as TeamMember[]));
    setPlans(map);
    setData(ph);
  }, []);
  useEffect(() => { load(); }, [load]);

  const cov = data ? planCoverage(data.projects, plans) : null;
  return (
    <div className="ph-wrap ph-wrap-full">
      <Nav tab="rencana" name={name} access={access} />
      <header className="ph-head">
        <div>
          <h1 className="ph-title">Rencana</h1>
          <p className="ph-sub">
            Semua proyek aktif dalam satu Gantt
            {data?.upload && <> · per {fmtDate(data.ref_date, 'long')} · MS Project {fmtDate(data.upload.mpp_export_date)}</>}
          </p>
        </div>
        <span className="ph-chip" title="DHTMLX Gantt PRO, versi evaluasi 30 hari">Uji coba DHTMLX Gantt PRO</span>
      </header>

      {error && <div className="ph-note error" role="alert">{error}</div>}
      {planNote && <div className="ph-note warn" role="status" style={{ marginBottom: 12 }}>{planNote}</div>}
      {!data && !error && <div className="ph-skeleton" style={{ height: 520 }} />}
      {data && !data.upload && <div className="ph-note">Belum ada data. Upload workbook Project Hour Tracker dulu.</div>}
      {data?.upload && cov && (
        <>
          <p className="ph-muted" style={{ margin: '0 0 12px' }}>
            {cov.withPlan} proyek memakai plan Weave, {cov.mppOnly} memakai tanggal MS Project dari upload terakhir
            {cov.notLinked > 0 && <> ({cov.notLinked} belum ditautkan ke proyek Weave di halaman Upload)</>}.
            {access.can_plan ? ' Sebagai planner Anda bisa menggeser bar, menarik link dan mengatur constraint; tipe berikutnya ikut bergeser, lalu Simpan.' : ''}
          </p>
          <RencanaGantt data={data} plans={plans} canPlan={!!access.can_plan} holidays={holidays} holidayNames={holidayNames} team={team} onSaved={load} />
        </>
      )}
    </div>
  );
}
