'use client';

// One project's page, /proyek/[kode] (REWORK-PLAN step H2): every task of the project, its timeline and its hours, from one
// call to ph_project(code) (schema v19). Read-only: Rencana stays the editor. The timeline is plain HTML/CSS (no DHTMLX),
// so the page can go live before the DHTMLX licence (A2).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CalendarRange, RefreshCw } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { PH_DISCIPLINES, withDivisionParam, type PhDiscipline } from '@/lib/projectHours/discipline';
import { fmtDate, fmtH, fmtNum, fmtPctF } from '@/lib/projectHours/explorer';
import {
  DISCIPLINE_LABEL, SIGNAL_LABEL, typeShortOf, otherRows, projectSummary, rolledHours, taskStatus, timelineScale, typeRows, weekGrid,
  type PpData, type PpTask,
} from '@/lib/projectHours/project';
import { PACE_CRIT, PACE_WARN, fmtSignedHours, fmtSignedPct, paceBadge, planPace, projectPlanPace } from '@/lib/projectHours/schedulePace';
import { Bar, Ring, Status } from './ui';
import { MppImport } from './MppImport';

const pct = (f: number | null | undefined) => (f == null ? '–' : `${Math.round(f * 100)}%`);
const range = (a: string | null, b: string | null) => (a || b ? `${a ? fmtDate(a) : '…'} – ${b ? fmtDate(b) : '…'}` : '–');

export function ProjectPage({ code, canPlan = false, division = 'electrical_automation' }: { code: string; canPlan?: boolean; division?: PhDiscipline }) {
  const [data, setData] = useState<PpData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true); setError(null);
    const args: Record<string, string> = { p_code: code };
    if (division !== 'electrical_automation') args.p_discipline = division;
    const { data: d, error: e } = await supabase.rpc('ph_project', args);
    setBusy(false);
    if (e) {
      return setError(e.code === 'P0002' ? `Proyek ${code} tidak ada di Weave.`
        : /ph_project|function|schema cache/i.test(e.message) ? 'Halaman proyek butuh schema v19/v33 di database Weave.'
        : e.message);
    }
    setData(d as PpData);
  }, [code, division]);
  useEffect(() => { load(); }, [load]);

  if (error) return <div className="ph-note error" role="alert">{error} <a href={withDivisionParam('/proyek?tab=proyek', division)}>Kembali ke daftar proyek</a></div>;
  if (!data) return <div className="ph-grid ph-g4">{[0, 1, 2, 3].map(i => <div key={i} className="ph-skeleton" />)}</div>;
  return <Loaded d={data} busy={busy} reload={load} canPlan={canPlan} division={division} />;
}

function Loaded({ d, busy, reload, canPlan, division }: { d: PpData; busy: boolean; reload: () => void; canPlan: boolean; division: PhDiscipline }) {
  const s = useMemo(() => projectSummary(d), [d]);
  const hours = useMemo(() => rolledHours(d.tasks), [d.tasks]);
  const types = typeRows(d.tasks), others = otherRows(d.tasks);
  const pcP = useMemo(() => projectPlanPace(types, d.today, s.progress ?? 0), [types, d.today, s.progress]);
  const paceToneP = !pcP.hasPlan ? 'muted' : (pcP.varPct ?? 0) < PACE_CRIT ? 'bad' : (pcP.varPct ?? 0) < PACE_WARN ? 'warn' : 'ok';
  const status = !d.project.active ? 'Nonaktif' : s.progress != null && s.progress >= 1 ? 'Selesai' : (s.late || pcP.behindCrit > 0) ? 'Terlambat' : 'Aktif';
  const used = s.allocated > 0 ? s.used / s.allocated : null;
  const divLabel = PH_DISCIPLINES[division].shortLabel;
  return (
    <div className="ph-pp">
      <a className="ph-back" href={withDivisionParam('/proyek?tab=proyek', division)}><ArrowLeft size={15} />Semua proyek ({divLabel})</a>
      <header className="ph-head">
        <div style={{ minWidth: 0 }}>
          <span className="ph-code">{[d.project.code, d.project.client].filter(Boolean).join(' · ')}</span>
          <h1 className="ph-title ph-pp-title">{d.project.name}</h1>
          <p className="ph-sub">{d.plan ? `Plan versi ${d.plan.version}${d.plan.baseline_at ? `, baseline ${fmtDate(d.plan.baseline_at.slice(0, 10))}` : ''}` : 'Belum ada plan di Weave: tanggal dan jam alokasi dari tugas proyek'}</p>
        </div>
        <div className="ph-head-actions">
          <Status value={status === 'Aktif' ? 'Berjalan' : status === 'Nonaktif' ? 'Tidak aktif' : status === 'Terlambat' ? 'Kritis' : status} label={status} />
          <button className="ph-iconbtn" onClick={reload} disabled={busy} aria-label="Muat ulang" title="Muat ulang"><RefreshCw size={15} /></button>
        </div>
      </header>

      <div className="ph-grid ph-g4 ph-pp-kpis">
        <section className="ph-card ph-kpi ph-pp-prog">
          <span className="ph-kpi-label">Progress</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <Ring value={s.progress ?? 0} size={68} stroke={7} label={pct(s.progress)} />
            <div>
              <span className="ph-kpi-value">{fmtNum(s.earned)} <small>/ {fmtNum(s.allocated)} h</small></span>
              {pcP.hasPlan && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4, fontSize: 12.5 }}>
                  <span className="ph-muted">Plan <b>{pct(pcP.planPct)}</b>{s.allocated > 0 ? ` (${fmtNum(Math.round(pcP.planHours))} h)` : ''}</span>
                  <span className={`ph-pace-tag ${paceToneP}`}>{fmtSignedPct(pcP.varPct ?? 0)}{s.allocated > 0 ? ` · ${fmtSignedHours(pcP.varHours)}` : ''}</span>
                </div>
              )}
            </div>
          </div>
          <span className="ph-kpi-foot">{s.from.length ? <>Dari {s.from.map((f, i) => <span key={f.slot}>{i ? ', ' : ''}<b>{f.short} {pct(f.progress)}</b></span>)}</> : 'Belum ada progress dilaporkan'}</span>
        </section>
        <section className="ph-card ph-kpi">
          <span className="ph-kpi-label">Jam terpakai</span>
          <span className="ph-kpi-value">{fmtNum(s.used)} <small>/ {fmtNum(s.allocated)} h</small></span>
          <Bar value={used ?? 0} tone={used != null && used > 1 ? 'over' : undefined} marker={s.progress ?? undefined} />
          <span className="ph-kpi-foot">{used == null ? 'Belum ada jam alokasi' : `${fmtPctF(used)} dari alokasi`}{d.untasked_hours > 0 ? `, ${fmtH(d.untasked_hours)} tanpa tugas` : ''}</span>
        </section>
        <section className="ph-card ph-kpi">
          <span className="ph-kpi-label">Plan</span>
          <span className="ph-kpi-value ph-pp-dates">{range(s.planStart, s.planFinish)}</span>
          <span className="ph-kpi-foot">{s.baseFinish && s.planFinish && s.baseFinish !== s.planFinish ? `Baseline selesai ${fmtDate(s.baseFinish)}` : s.baseFinish ? 'Sesuai baseline' : 'Belum ada baseline'}</span>
        </section>
        <section className="ph-card ph-kpi">
          <span className="ph-kpi-label">Tipe terlambat</span>
          <span className="ph-kpi-value" style={{ color: s.late ? 'var(--ph-red)' : undefined }}>{s.late} <small>/ {types.length}</small></span>
          <span className="ph-kpi-foot">Plan finish lewat dan belum selesai</span>
        </section>
      </div>

      <section className="ph-card">
        <div className="ph-card-title">Tipe pekerjaan<span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>progress disetujui · Plan % = hari kerja lewat ÷ total hari kerja (±5%)</span></div>
        {types.length ? (
          <div className="ph-table-wrap">
            <table className="ph-table ph-pp-types">
              <thead><tr><th>Tipe · Status</th><th className="r">Progress · Plan</th><th>Laju · Sisa</th><th>PIC</th><th>Plan</th><th>Baseline selesai</th><th className="r">Jam</th></tr></thead>
              <tbody>{types.map(t => <TypeRow key={t.id} t={t} today={d.today} hours={hours.get(t.id) ?? 0} division={division} shortNames={d.discipline?.short_names} />)}</tbody>
            </table>
          </div>
        ) : <p className="ph-muted">Proyek ini belum punya plan 8 tipe pekerjaan {divLabel}.</p>}
      </section>

      <MppImport d={d} canPlan={canPlan} reload={reload} division={division} />

      <Timeline d={d} tasks={[...types, ...others.map(o => o.task).filter(t => t.plan_start || t.plan_finish)]} />

      {others.length > 0 && (
        <section className="ph-card">
          <div className="ph-card-title">Tugas lain<span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>sub-tugas dan disiplin lain</span></div>
          <div className="ph-table-wrap">
            <table className="ph-table">
              <thead><tr><th>Tugas</th><th>Disiplin</th><th>Status</th><th className="r">Progress</th><th>Plan</th><th className="r">Jam</th></tr></thead>
              <tbody>{others.map(({ task: t, depth }) => (
                <tr key={t.id}>
                  <td style={{ paddingLeft: 10 + depth * 18 }}>{t.wbs && <span className="ph-code">{t.wbs} </span>}{t.name}</td>
                  <td className="ph-muted">{DISCIPLINE_LABEL[t.discipline] ?? t.discipline}</td>
                  <td><StatusOf t={t} today={d.today} /></td>
                  <td className="r">{pct(t.progress)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{range(t.plan_start, t.plan_finish)}</td>
                  <td className="r">{fmtNum(hours.get(t.id) ?? 0)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </section>
      )}

      <People d={d} />
      <Changes d={d} division={division} />
    </div>
  );
}

function StatusOf({ t, today }: { t: PpTask; today: string }) {
  const st = taskStatus(t, today);
  return <Status value={st === 'Terlambat' ? 'Kritis' : st === 'Belum mulai' ? 'Belum Mulai' : st} label={st} />;
}

function TypeRow({ t, today, hours, division, shortNames }: { t: PpTask; today: string; hours: number; division: PhDiscipline; shortNames?: string[] }) {
  const pics = t.pics.length ? t.pics.join(', ') : t.last_pic;
  const over = t.allocated ? hours / t.allocated : null;
  const st = taskStatus(t, today);
  const pc = planPace({ ...t, status: st === 'Selesai' ? 'Selesai' : st === 'Berjalan' ? 'Berjalan' : 'Belum Mulai' }, today);
  const badge = paceBadge(pc);
  const stCls = st === 'Selesai' ? 'ok' : st === 'Terlambat' || pc.state === 'behind_crit' ? 'bad' : st === 'Berjalan' ? 'run' : 'todo';
  return (
    <tr>
      <td>
        <strong>{t.name}</strong>
        <div className="ph-st-row">
          <span className={`ph-st-mini ${stCls}`}><i />{st}</span>
          <span className="ph-muted">· {typeShortOf(t.type_slot ?? 1, division, shortNames)}</span>
          {t.signals.map(k => <span key={k} className="ph-pp-signal">{SIGNAL_LABEL[k] ?? k}</span>)}
        </div>
      </td>
      <td className="r" style={{ whiteSpace: 'nowrap' }}>
        <strong>{pct(t.progress)}</strong>
        {t.pending != null && <div className="ph-muted" style={{ fontSize: 12 }} title="Menunggu persetujuan">→ {pct(t.pending)} menunggu</div>}
        <div className="ph-muted" style={{ fontSize: 12 }}>
          {pc.hasPlan ? <>Plan <b>{pct(pc.planPct)}</b>{pc.planHours != null ? ` · ${fmtNum(Math.round(pc.planHours))} h` : ''}</> : 'Belum terjadwal'}
        </div>
      </td>
      <td style={{ whiteSpace: 'nowrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className={`ph-pace-tag ${badge.tone}`}>{badge.label}</span>
          {badge.delta && <span className={`ph-pace-dh ${badge.tone}`}>{badge.delta}</span>}
        </div>
        {(t.allocated ?? 0) > 0 && <div className="ph-muted" style={{ fontSize: 12 }}>{pc.state === 'done' ? 'Sisa 0 h' : `Sisa ${fmtNum(Math.round(pc.remHours))} h`}</div>}
      </td>
      <td>{pics || <span className="ph-muted">–</span>}{!t.pics.length && t.last_pic && <div className="ph-muted" style={{ fontSize: 12 }}>terakhir mencatat</div>}</td>
      <td style={{ whiteSpace: 'nowrap' }}>
        {range(t.plan_start, t.plan_finish)}
        {pc.hasPlan && pc.state !== 'done' && pc.daysOverdue === 0 && (
          <div className="ph-muted" style={{ fontSize: 12 }}>{pc.daysUntilStart > 0 ? `${pc.totalDays} ${pc.useCal ? 'hr' : 'hr kerja'}` : `${pc.useCal ? 'Hr' : 'Hr kerja'} ${pc.elapsedDays}/${pc.totalDays}`}</div>
        )}
      </td>
      <td style={{ whiteSpace: 'nowrap' }} className={t.base_finish && t.plan_finish && t.plan_finish > t.base_finish ? 'bad' : undefined}>
        {t.base_finish ? fmtDate(t.base_finish) : '–'}</td>
      <td className="r" style={{ whiteSpace: 'nowrap' }}>
        <span className={over != null && over > 1 ? 'bad' : undefined}>{fmtNum(hours)}</span><span className="ph-muted"> / {fmtNum(t.allocated ?? 0)}</span>
        {(t.opening_hours ?? 0) > 0 && <div className="ph-muted" style={{ fontSize: 11.5 }} title="Termasuk jam awal historis yang diatur admin (di luar log harian)">+{fmtNum(t.opening_hours!)} awal</div>}
      </td>
    </tr>
  );
}

function Timeline({ d, tasks }: { d: PpData; tasks: PpTask[] }) {
  const sc = timelineScale(tasks, d.today);
  if (!tasks.some(t => t.plan_start || t.plan_finish || t.base_finish)) {
    return <section className="ph-card"><div className="ph-card-title">Timeline</div><p className="ph-muted">Belum ada tanggal plan. Tanggal datang dari Rencana atau dari impor MS Project.</p></section>;
  }
  const span = (a: string, b: string) => ({ left: `${sc.pos(a)}%`, width: `${Math.max(0.6, sc.pos(b) - sc.pos(a) + 100 / ((Date.parse(sc.max) - Date.parse(sc.min)) / 86_400_000 + 1))}%` });
  const every = Math.max(1, Math.ceil(sc.months.length / 12));
  return (
    <section className="ph-card ph-gantt">
      <div className="ph-card-title"><span style={{ display: 'flex', alignItems: 'center', gap: 8 }}><CalendarRange size={16} />Timeline</span>
        <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>{fmtDate(sc.min)} – {fmtDate(sc.max)}</span></div>
      <div className="ph-gantt-axis"><span /><div>{sc.months.filter((_, i) => i % every === 0).map((m, i) => (
        // on a phone only every third label fits (CSS hides the "minor" ones)
        <span key={m} className={`ph-gantt-month${i % 3 ? ' minor' : ''}`} style={{ left: `${sc.pos(m) + 1.5}%` }}>{fmtDate(m).slice(2)}</span>))}</div></div>
      {tasks.map(t => {
        const st = taskStatus(t, d.today);
        return (
          <div key={t.id} className="ph-gantt-row">
            <span className="ph-gantt-label" title={t.name}>{t.type_slot ? `${t.type_slot}. ` : ''}{t.name}</span>
            <div className="ph-gantt-track">
              {t.base_start && t.base_finish && <span className="ph-pp-base" style={span(t.base_start, t.base_finish)} title={`Baseline ${range(t.base_start, t.base_finish)}`} />}
              {t.plan_start && t.plan_finish && (
                <span className={`ph-pp-plan ${st === 'Terlambat' ? 'late' : st === 'Selesai' ? 'done' : ''}`} style={span(t.plan_start, t.plan_finish)} title={`Plan ${range(t.plan_start, t.plan_finish)} · ${st} · ${pct(t.progress)}`}>
                  <i style={{ width: `${Math.round(Math.min(1, t.progress) * 100)}%` }} />
                </span>
              )}
              <span className="ph-gantt-today" style={{ left: `${sc.pos(d.today)}%` }} />
            </div>
          </div>
        );
      })}
      <p className="ph-legend" style={{ marginTop: 12 }}>
        <span><i className="ph-pp-key-plan" />plan (isi = progress)</span><span><i className="ph-pp-key-late" />lewat plan finish, belum selesai</span>
        <span><i className="ph-pp-key-base" />baseline</span><span><i style={{ background: 'var(--ph-red)', width: 2 }} />hari ini</span>
      </p>
    </section>
  );
}

function People({ d }: { d: PpData }) {
  const g = weekGrid(d.people, d.today, 8);
  return (
    <section className="ph-card">
      <div className="ph-card-title">Jam per orang<span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>8 minggu terakhir</span></div>
      {g.rows.length ? (
        <div className="ph-table-wrap">
          <table className="ph-table ph-pp-weeks">
            <thead><tr><th>Orang</th>{g.weeks.map(w => <th key={w} className="r">{fmtDate(w).slice(0, -3)}</th>)}<th className="r">Total</th></tr></thead>
            <tbody>{g.rows.map(r => (
              <tr key={r.name}>
                <td style={{ whiteSpace: 'nowrap' }}>{r.name}</td>
                {r.values.map((v, i) => <td key={i} className="r"><span className="ph-pp-cell" style={{ ['--a' as string]: g.max ? v / g.max : 0 }}>{v ? fmtNum(v) : ''}</span></td>)}
                <td className="r"><strong>{fmtNum(r.total)}</strong></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <p className="ph-muted">Belum ada jam tercatat di proyek ini.</p>}
    </section>
  );
}

const FIELD: Record<string, string> = { start_date: 'mulai', finish_date: 'selesai', allocated_hours: 'jam alokasi', people: 'PIC', duration_days: 'durasi', constraint: 'constraint', link: 'link' };
const REASON: Record<string, string> = { seed: 'awal', edit: 'diubah', mpp_sync: 'dari MPP', undo: 'dibatalkan' };

function Changes({ d, division }: { d: PpData; division: PhDiscipline }) {
  const name = new Map(d.tasks.map(t => [t.id, t.type_slot ? typeShortOf(t.type_slot, division, d.discipline?.short_names) : t.name]));
  const shown = (v: unknown) => (v == null ? '–' : typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? fmtDate(v) : typeof v === 'object' ? '…' : String(v));
  return (
    <section className="ph-card">
      <div className="ph-card-title">Perubahan plan<span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>14 hari terakhir</span></div>
      {d.changes.length ? (
        <div className="ph-list">{d.changes.slice(0, 12).map((c, i) => (
          <div key={i} className="ph-row">
            <div className="ph-row-main">
              <strong>{c.task_id ? name.get(c.task_id) ?? 'Tugas' : 'Proyek'}</strong> {FIELD[c.field] ?? c.field}: {shown(c.old)} → {shown(c.new)}
              <div className="ph-muted" style={{ fontSize: 12 }}>{fmtDate(c.at.slice(0, 10))}{c.by ? `, ${c.by}` : ''}, {REASON[c.reason] ?? c.reason}</div>
            </div>
          </div>
        ))}</div>
      ) : <p className="ph-muted">Tidak ada perubahan plan dalam 14 hari.</p>}
    </section>
  );
}
