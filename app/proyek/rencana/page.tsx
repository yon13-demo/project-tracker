'use client';

// Rencana: every active project's plan in one open-source custom Gantt (no external Gantt library).
// Supports both Automation and Process (100% Weave-native + MS Project XML, schema v33).
import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { Plus } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Gate, Nav, useDivision, type PhAccess } from '@/components/proyek/Shell';
import { PH_DISCIPLINES, type PhDiscipline } from '@/lib/projectHours/discipline';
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
  const [division, setDivision, , divReady] = useDivision(access);
  const [data, setData] = useState<PhData | null>(null);
  const [plans, setPlans] = useState<Record<string, PlanGet | undefined>>({});
  const [error, setError] = useState<string | null>(null);
  const [planNote, setPlanNote] = useState<string | null>(null);
  const [holidays, setHolidays] = useState<string[]>([]);
  const [holidayNames, setHolidayNames] = useState<Record<string, string>>({});
  const [team, setTeam] = useState<TeamMember[] | null>(null);
  const [creating, setCreating] = useState<string | null>(null);

  const load = useCallback(async (div: PhDiscipline = division) => {
    setError(null);
    const { data: d, error: e } = await supabase.rpc('ph_explorer', {
      p: div === 'electrical_automation' ? {} : { discipline: div },
    });
    if (e) return setError(e.message);
    const ph = d as PhData;
    const ids = [...new Set(ph.projects.map(p => p.project_id).filter((x): x is string => !!x))];
    const planArgs = (id: string) => (div === 'electrical_automation' ? { p_project: id } : { p_project: id, p_discipline: div });
    const got = await Promise.all(ids.map(id => supabase.rpc('ph_plan_get', planArgs(id))));
    const map: Record<string, PlanGet | undefined> = {};
    let failed: string | null = null;
    got.forEach((r, i) => { if (r.error) failed = r.error.message; else map[ids[i]] = r.data as PlanGet; });
    setPlanNote(failed ? (/ph_plan_get|function|schema cache/i.test(failed) ? 'Plan Weave belum terpasang di database (schema v12 / v33); yang tampil adalah tanggal MS Project.' : failed) : null);
    const from = `${Number(ph.ref_date.slice(0, 4)) - 2}-01-01`, to = `${Number(ph.ref_date.slice(0, 4)) + 3}-12-31`;
    const cal = await supabase.rpc('ph_calendar', { p_from: from, p_to: to });
    const hol = cal.error ? [] : ((cal.data as { holidays: { day: string; name?: string }[] }).holidays ?? []);
    setHolidays(hol.map(h => h.day));
    setHolidayNames(Object.fromEntries(hol.map(h => [h.day, h.name ?? 'hari libur'])));
    const tm = await supabase.rpc('ph_team', div === 'electrical_automation' ? {} : { p_discipline: div });
    setTeam(tm.error ? null : (tm.data as TeamMember[]));
    setPlans(map);
    setData(ph);
  }, [division]);
  useEffect(() => { if (!divReady) return; setData(null); setPlans({}); load(division); }, [divReady, division, load]);

  async function createPlan(projectId: string) {
    setCreating(projectId);
    setError(null);
    const { error: e } = await supabase.rpc('ph_plan_create', { p_project: projectId, p_discipline: division });
    setCreating(null);
    if (e) return setError(e.message);
    await load(division);
  }

  const cov = data ? planCoverage(data.projects, plans) : null;
  const unplanList = data ? data.projects.filter(p => p.project_id && !plans[p.project_id]?.plan) : [];
  const divLabel = PH_DISCIPLINES[division].shortLabel;
  return (
    <div className="ph-wrap ph-wrap-full">
      <Nav tab="rencana" name={name} access={access} division={division} onDivision={setDivision} />
      <header className="ph-head">
        <div>
          <h1 className="ph-title">Rencana · {divLabel}</h1>
          <p className="ph-sub">
            Semua proyek aktif {divLabel} dalam satu Gantt
            {data?.upload && <> · per {fmtDate(data.ref_date, 'long')}{data.upload.mpp_export_date ? ` · MS Project ${fmtDate(data.upload.mpp_export_date)}` : ' · Weave Native'}</>}
          </p>
        </div>
      </header>

      {error && <div className="ph-note error" role="alert">{error}</div>}
      {planNote && <div className="ph-note warn" role="status" style={{ marginBottom: 12 }}>{planNote}</div>}
      {!data && !error && <div className="ph-skeleton" style={{ height: 520 }} />}
      {data && !data.upload && <div className="ph-note">Belum ada data. Upload workbook Project Hour Tracker dulu.</div>}
      {data?.upload && cov && (
        <>
          <p className="ph-muted" style={{ margin: '0 0 12px' }}>
            {cov.withPlan} proyek memakai plan Weave{cov.mppOnly > 0 ? `, ${cov.mppOnly} belum punya plan ${divLabel}` : ''}
            {cov.notLinked > 0 && <> ({cov.notLinked} belum ditautkan ke proyek Weave di halaman Upload)</>}.
            {access.can_plan ? ' Sebagai planner Anda bisa menggeser bar, menarik link dan mengatur constraint; tipe berikutnya ikut bergeser, lalu Simpan.' : ''}
          </p>
          {access.can_plan && division === 'process' && unplanList.length > 0 && (
            <div className="ph-note" style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span>Belum punya plan Process (8 tahap):</span>
              {unplanList.map(p => (
                <button key={p.project_id} type="button" className="ph-btn ph-btn-sm ph-btn-primary"
                  disabled={creating != null} onClick={() => createPlan(p.project_id!)}>
                  <Plus size={13} />{creating === p.project_id ? 'Membuat…' : `Buat plan ${p.name}`}
                </button>
              ))}
            </div>
          )}
          <RencanaGantt key={division} data={data} plans={plans} canPlan={!!access.can_plan}
            holidays={holidays} holidayNames={holidayNames} team={team} division={division} onSaved={() => load(division)} />
        </>
      )}
    </div>
  );
}
