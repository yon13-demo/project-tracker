'use client';

// Proyek (Talmo "Projects"): cards with ring, stage dots and hours bar; the most urgent is the black card.
// A card opens the project drawer. Tab "Log": every log row with its computed flag.
import { useMemo, useState } from 'react';
import { Download, Flag, Upload } from 'lucide-react';
import { addDays, earnedByWeek, fmtDate, fmtH, fmtNum, fmtPctF, hoursGapNote, planFinish, sortProjects, stage, urgencyRank, weeksBack, type PhData, type PhLogEntry, type PhProject, type SortKey, mppOf, projectMpp } from '@/lib/projectHours/explorer';
import { PACE_CRIT, PACE_WARN, fmtSignedHours, fmtSignedPct, isTaskDone, paceBadge, planPace, projectPlanPace } from '@/lib/projectHours/schedulePace';
import { withDivisionParam, type PhDiscipline } from '@/lib/projectHours/discipline';
import { Avatars, Bar, Dots, Drawer, Ring, Status } from './ui';
import { LineChart } from './charts';
import { downloadXlsx } from './exportXlsx';

const HEALTHS = ['KRITIS', 'WASPADA', 'ON TRACK', 'Belum mulai'];

export function ProyekTab({ data, all, canUpload, health, setHealth, onOpen }: {
  data: PhData; all: PhData; canUpload: boolean; health: string[]; setHealth: (h: string[]) => void; onOpen: (slot: number) => void;
}) {
  const [view, setView] = useState<'cards' | 'log'>('cards');
  const [sort, setSort] = useState<SortKey | 'urgent'>('urgent');
  const list = useMemo(() => (sort === 'urgent' ? [...data.projects].sort((a, b) => urgencyRank(a) - urgencyRank(b)) : sortProjects(data.projects, sort)), [data.projects, sort]);
  const heroSlot = useMemo(() => [...data.projects].sort((a, b) => urgencyRank(a) - urgencyRank(b))[0]?.slot, [data.projects]);
  const count = (h: string) => all.projects.filter(p => p.health === h).length;
  const allocated = data.projects.reduce((s, p) => s + p.allocated, 0);
  const actual = data.projects.reduce((s, p) => s + p.actual, 0);

  return (
    <>
      <header className="ph-head">
        <div>
          <h1 className="ph-title">Proyek</h1>
          <p className="ph-sub">{data.projects.length} aktif · {fmtH(actual)} tercatat dari {fmtH(allocated)} allocated</p>
        </div>
        <div className="ph-head-actions">
          <button className="ph-btn" onClick={() => exportProjects(data)}><Download size={15} />Export</button>
          {canUpload && <a className="ph-btn ph-btn-primary" href="/proyek/upload"><Upload size={15} />Upload</a>}
        </div>
      </header>
      <div className="ph-filters">
        <button className="ph-chip" aria-pressed={view === 'cards'} onClick={() => setView('cards')}>Semua proyek</button>
        <button className="ph-chip" aria-pressed={view === 'log'} onClick={() => setView('log')}>Log <span className="ph-count">{data.log.length}</span></button>
        {view === 'cards' && <>
          <span style={{ width: 12 }} />
          <button className="ph-chip" aria-pressed={!health.length} onClick={() => setHealth([])}>Semua <span className="ph-count">{all.projects.length}</span></button>
          {HEALTHS.map(h => (
            <button key={h} className="ph-chip" aria-pressed={health.includes(h)} onClick={() => setHealth(health.includes(h) ? health.filter(x => x !== h) : [...health, h])}>
              {h} <span className="ph-count">{count(h)}</span>
            </button>
          ))}
          <span className="ph-field" style={{ marginLeft: 'auto' }}><label htmlFor="ph-sort">Urutkan</label>
            <select id="ph-sort" value={sort} onChange={e => setSort(e.target.value as SortKey | 'urgent')}>
              <option value="urgent">Paling perlu perhatian</option><option value="finish">Selesai paling dekat</option>
              <option value="progress">Progress</option><option value="allocated">Allocated terbesar</option><option value="alarms">Alarm terbanyak</option>
            </select></span>
        </>}
      </div>
      {view === 'cards'
        ? (list.length ? <div className="ph-grid ph-g3">{list.map(p => <ProjectCard key={p.slot} p={p} refDate={data.ref_date} hero={p.slot === heroSlot} onOpen={() => onOpen(p.slot)} />)}</div>
          : <div className="ph-card ph-muted">Tidak ada proyek dengan filter ini.</div>)
        : <LogTable log={data.log} />}
    </>
  );
}

export function ProjectCard({ p, refDate, hero, onOpen }: { p: PhProject; refDate?: string; hero?: boolean; onOpen: () => void }) {
  const s = stage(p);
  const gap = hoursGapNote(p);
  const fin = planFinish(p);
  const used = p.pct_used ?? 0;
  const pics = p.pics ?? [];
  const pc = refDate ? projectPlanPace(p.types, refDate, p.progress) : null;
  const paceTone = !pc?.hasPlan ? 'muted' : (pc.varPct ?? 0) < PACE_CRIT ? 'bad' : (pc.varPct ?? 0) < PACE_WARN ? 'warn' : 'ok';
  return (
    <button className={`ph-card ph-pcard${hero ? ' ph-hero' : ''}`} onClick={onOpen} aria-label={`${p.name}, ${p.health}. Buka detail`}>
      <div className="ph-pcard-top">
        <span className="ph-code">{p.code ?? 'belum disambungkan'}</span>
        <Status value={p.health} />
      </div>
      <div>
        <div className="ph-pname">{p.name}</div>
        <div className="ph-muted" style={{ fontSize: 13, marginTop: 2 }}>{[p.client, pics.length ? `PIC: ${pics.slice(0, 3).join(', ')}` : null].filter(Boolean).join(' · ') || '–'}</div>
      </div>
      <div className="ph-stage">
        <Ring value={p.progress} size={62} />
        <div className="ph-stage-text">
          <span className="ph-muted" style={{ fontSize: 13 }}>{s.label}</span>
          <strong>{s.current?.name ?? '–'}</strong>
          <Dots project={p} />
        </div>
      </div>
      <div className="ph-card-2" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
          <span>Jam tercatat</span>
          <strong className="ph-num">{fmtNum(p.actual)} <span className="ph-muted" style={{ fontWeight: 500 }}>/ {fmtH(p.allocated)} · {fmtPctF(used)}</span></strong>
        </div>
        <Bar value={used} tone={used > 1 ? 'over' : gap.behind && used - p.progress >= 0.1 ? 'over' : undefined} marker={p.progress} label={`Jam terpakai ${fmtPctF(used)}, progress ${fmtPctF(p.progress)}`} />
        {pc?.hasPlan ? (
          <div className="ph-plan-line">
            <span className="ph-muted">Target plan <strong>{fmtPctF(pc.planPct)}</strong>{p.allocated > 0 ? ` (${fmtNum(Math.round(pc.planHours))} h)` : ''}</span>
            <span className={`ph-pace-tag ${paceTone}`}>{fmtSignedPct(pc.varPct ?? 0)}{p.allocated > 0 ? ` · ${fmtSignedHours(pc.varHours)}` : ''}</span>
          </div>
        ) : <span className="ph-muted" style={{ fontSize: 12 }}>{gap.text}</span>}
      </div>
      <div className="ph-pcard-foot">
        <Avatars names={pics} />
        <span className={`ph-flag${fin.late ? ' late' : ''}`}><Flag size={13} style={{ verticalAlign: -2, marginRight: 4 }} />{fin.text}</span>
      </div>
    </button>
  );
}

export function ProjectDrawer({ p, data, onClose }: { p: PhProject; data: PhData; onClose: () => void }) {
  const [showAllLog, setShowAllLog] = useState(false);
  const div: PhDiscipline = data.discipline?.key === 'process' ? 'process' : 'electrical_automation';
  const lastStageShort = data.discipline?.short_names?.[7] ?? (div === 'process' ? 'Comm & Val' : 'T&C');
  const s = stage(p);
  const fin = planFinish(p);
  const pm = projectMpp(p.types);   // v28: the weekly meeting's % next to Log Harian
  const pcP = useMemo(() => projectPlanPace(p.types, data.ref_date, p.progress), [p.types, data.ref_date, p.progress]);
  const paceToneP = !pcP.hasPlan ? 'muted' : (pcP.varPct ?? 0) < PACE_CRIT ? 'bad' : (pcP.varPct ?? 0) < PACE_WARN ? 'warn' : 'ok';
  const log = useMemo(() => data.log
    .filter(l => (l.project ?? '').toLowerCase() === p.name.toLowerCase())
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.row_no - a.row_no), [data.log, p.name]);
  const logTotal = log.reduce((n, l) => n + l.hours, 0);
  const byPic = [...log.reduce((m, l) => m.set(l.pic ?? 'Tanpa PIC', (m.get(l.pic ?? 'Tanpa PIC') ?? 0) + l.hours), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  const weeks = weeksBack(data.ref_date, 12);
  const cumHours = weeks.map(w => log.filter(l => l.date && l.date < addDays(w, 7)).reduce((t, l) => t + l.hours, 0));
  const earned = earnedByWeek([p], log, weeks);
  return (
    <Drawer onClose={onClose} label={`Detail ${p.name}`}>
      <div className="ph-drawer-head" style={{ paddingRight: 44 }}>
        <div>
          <span className="ph-code">{[p.code, p.client].filter(Boolean).join(' · ') || 'Belum disambungkan ke project Weave'}</span>
          <h2 className="ph-title" style={{ fontSize: 30 }}>{p.name}</h2>
        </div>
        <div className="ph-head-actions">
          {p.code && <a className="ph-btn ph-btn-sm" href={withDivisionParam(`/proyek/${encodeURIComponent(p.code)}`, div)}>Halaman proyek</a>}
          <Status value={p.health} />
        </div>
      </div>
      <div className="ph-grid ph-g2" style={{ gap: 8 }}>
        <div className="ph-card-2"><div className="ph-muted" style={{ fontSize: 12 }}>Progress <span title="Dilaporkan tim di Log Harian (resmi)">Log Harian</span></div><div style={{ fontSize: 24, fontWeight: 600 }}>{fmtPctF(p.progress)}</div>
          {pm && <div className="ph-mpp-pct" title={`% selesai di file MS Project (rapat mingguan) per ${fmtDate(pm.date)}`}>Rapat MS Project <b>{fmtPctF(pm.pct)}</b>
            <span className="ph-muted"> · {fmtDate(pm.date)}{pm.prev != null && Math.abs(pm.pct - pm.prev) >= 0.005 ? ` · ${pm.pct > pm.prev ? '+' : '−'}${fmtPctF(Math.abs(pm.pct - pm.prev))} dari minggu lalu` : ''}</span></div>}</div>
        <div className="ph-card-2"><div className="ph-muted" style={{ fontSize: 12 }}>Jam tercatat (Actual)</div><div style={{ fontSize: 24, fontWeight: 600 }} className="ph-num">{fmtH(p.actual)}</div>
          <div className="ph-muted" style={{ fontSize: 12 }}>{fmtPctF(p.pct_used)} dari {fmtH(p.allocated)} · {log.length} entri</div></div>
        <div className="ph-card-2"><div className="ph-muted" style={{ fontSize: 12 }}>Target plan hari ini (hari kerja)</div>
          {pcP.hasPlan ? (
            <>
              <div style={{ fontSize: 24, fontWeight: 600 }} className="ph-num">{fmtPctF(pcP.planPct)}{p.allocated > 0 && <span className="ph-muted" style={{ fontSize: 14, fontWeight: 500 }}> · {fmtNum(Math.round(pcP.planHours))} h</span>}</div>
              <div style={{ fontSize: 12, marginTop: 2 }}><span className={`ph-pace-tag ${paceToneP}`}>{fmtSignedPct(pcP.varPct ?? 0)}{p.allocated > 0 ? ` (${fmtSignedHours(pcP.varHours)})` : ''} vs plan</span></div>
            </>
          ) : <div style={{ fontSize: 24, fontWeight: 600 }} className="ph-num">{fmtH(p.allocated)}</div>}</div>
        <div className="ph-card-2"><div className="ph-muted" style={{ fontSize: 12 }}>Plan finish ({lastStageShort})</div><div style={{ fontSize: 24, fontWeight: 600, color: fin.late ? 'var(--ph-red)' : undefined }}>{fin.text}</div></div>
      </div>
      <section className="ph-card">
        <div className="ph-card-title">{s.label}{s.current && <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>{s.current.name}</span>}</div>
        <div className="ph-steps">{p.types.map((t, i) => (
          <div key={t.slot} className={`ph-step ${s.dots[i]}`} title={`${t.name}: ${t.status}`}><i />{s.dots[i] === 'done' ? '✓ ' : s.dots[i] === 'run' ? '◉ ' : ''}{t.name}</div>
        ))}</div>
      </section>
      {pm && (
        <section className="ph-card">
          <div className="ph-card-title">Progress per tipe <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>Log Harian · rapat MS Project ({fmtDate(pm.date)})</span></div>
          <div className="ph-table-wrap"><table className="ph-table ph-mpp-table">
            <thead><tr><th>Tipe</th><th className="r">Log Harian</th><th className="r">Rapat MS Project</th><th className="r">Minggu lalu</th></tr></thead>
            <tbody>{p.types.map(t => { const m = mppOf(t); const gap = m ? m.pct - t.progress : 0; return (
              <tr key={t.slot}><td>{t.name}</td><td className="r">{fmtPctF(t.progress)}</td>
                <td className={`r${Math.abs(gap) >= 0.2 ? ' ph-mpp-gap' : ''}`} title={Math.abs(gap) >= 0.2 ? 'Beda 20% atau lebih dengan Log Harian' : undefined}>{m ? fmtPctF(m.pct) : '–'}</td>
                <td className="r ph-muted">{m?.prev != null ? fmtPctF(m.prev) : '–'}</td></tr>); })}</tbody>
          </table></div>
        </section>
      )}
      <section className="ph-card">
        <div className="ph-card-title">Jam terpakai <span className="ph-num">{fmtPctF(p.pct_used)}</span></div>
        <Bar value={p.pct_used ?? 0} tone={(p.pct_used ?? 0) > 1 ? 'over' : undefined} marker={p.progress} />
        <p className="ph-muted" style={{ marginTop: 8 }}>{fmtNum(p.actual)} dari {fmtH(p.allocated)} · {fmtH(Math.max(0, p.allocated - p.actual))} tersisa</p>
      </section>
      <section className="ph-card">
        <div className="ph-card-title">Per tipe pekerjaan<span className="ph-muted" style={{ fontWeight: 500, fontSize: 12 }}>Plan % = hari kerja lewat ÷ total hari kerja · toleransi ±5%</span></div>
        <div className="ph-table-wrap">
          <table className="ph-table">
            <thead><tr><th>Tipe · Status</th><th className="r">Jam / Alloc</th><th className="r">Progress · Plan</th><th>Laju · Sisa</th><th>Plan</th><th>Aktual</th></tr></thead>
            <tbody>{p.types.map(t => {
              const pc = planPace(t, data.ref_date);
              const badge = paceBadge(pc);
              const m = mppOf(t);
              const doneT = isTaskDone(t);
              const stCls = doneT ? 'ok' : pc.state === 'overdue' || pc.state === 'behind_crit' ? 'bad' : t.status === 'Berjalan' || pc.effPct > 0 ? 'run' : 'todo';
              const stText = t.status === 'Selesai' ? 'Selesai' : doneT ? 'Selesai (MPP)' : t.status === 'Berjalan' ? 'Berjalan' : pc.effPct > 0 ? 'Berjalan (MPP)' : 'Belum mulai';
              const qWarn = t.quota_alert === 'OVER QUOTA' || t.quota_alert === 'Kritis' ? 'bad' : t.quota_alert === 'Waspada' ? 'warn' : null;
              return (
                <tr key={t.slot}>
                  <td>
                    <strong>{t.name}</strong>
                    <div className="ph-st-row">
                      <span className={`ph-st-mini ${stCls}`}><i />{stText}</span>
                      {(t.sub_total ?? 0) > 0 && <span className="ph-muted">· {t.sub_done ?? 0}/{t.sub_total} sub</span>}
                      {t.pic_last && <span className="ph-muted">· PIC {t.pic_last}</span>}
                    </div>
                  </td>
                  <td className="r" style={{ whiteSpace: 'nowrap' }}>
                    <strong>{fmtNum(t.actual)}</strong><span className="ph-muted"> / {fmtNum(t.allocated)}</span>
                    {qWarn && <div><span className={`ph-pace-tag ${qWarn}`}>{t.quota_alert === 'OVER QUOTA' ? 'Over' : `Kuota ${fmtPctF(t.pct_used)}`}</span></div>}
                  </td>
                  <td className="r" style={{ whiteSpace: 'nowrap' }}>
                    <strong>{fmtPctF(t.progress)}</strong>
                    {m && Math.abs(m.pct - t.progress) >= 0.005 && <span className="ph-muted" style={{ fontSize: 12 }}> · MPP {fmtPctF(m.pct)}</span>}
                    <div className="ph-muted" style={{ fontSize: 12 }}>
                      {pc.hasPlan ? <>Plan <b>{fmtPctF(pc.planPct)}</b>{pc.planHours != null ? ` · ${fmtNum(Math.round(pc.planHours))} h` : ''}</> : 'Belum terjadwal'}
                    </div>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className={`ph-pace-tag ${badge.tone}`}>{badge.label}</span>
                      {badge.delta && <span className={`ph-pace-dh ${badge.tone}`}>{badge.delta}</span>}
                    </div>
                    {t.allocated > 0 && <div className="ph-muted" style={{ fontSize: 12 }}>{doneT ? 'Sisa 0 h' : `Sisa ${fmtNum(Math.round(pc.remHours))} h`}</div>}
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    {t.plan_start ? `${fmtDate(t.plan_start)} – ${fmtDate(t.plan_finish)}` : '–'}
                    {pc.hasPlan && !doneT && pc.daysOverdue === 0 && (
                      <div className="ph-muted" style={{ fontSize: 12 }}>{pc.daysUntilStart > 0 ? `${pc.totalDays} ${pc.useCal ? 'hr' : 'hr kerja'}` : `${pc.useCal ? 'Hr' : 'Hr kerja'} ${pc.elapsedDays}/${pc.totalDays}`}</div>
                    )}
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>{t.actual_start ? `${fmtDate(t.actual_start)} – ${t.actual_finish ? fmtDate(t.actual_finish) : '…'}` : '–'}
                    {[t.status_start ?? ''].filter(x => x.startsWith('Terlambat')).map(x => <div key={x} className="bad" style={{ fontSize: 12 }}>{x}</div>)}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      </section>
      <section className="ph-card">
        <div className="ph-card-title">Burn-up: jam vs earned (kumulatif)</div>
        <LineChart labels={weeks.map(w => fmtDate(w).slice(0, -3))} series={[{ label: 'Jam tercatat', values: cumHours, style: 'solid' }, { label: 'Earned', values: earned, style: 'dashed' }]} height={180} />
      </section>
      <div className="ph-grid ph-g2">
        <section className="ph-card">
          <div className="ph-card-title">Tim</div>
          {byPic.length ? <div className="ph-list">{byPic.map(([n, h]) => <div key={n} className="ph-row"><Avatars names={[n]} /><div className="ph-row-main"><strong>{n}</strong></div><span className="ph-num">{fmtH(h)}</span></div>)}</div>
            : <p className="ph-muted">Belum ada jam.</p>}
        </section>
        <section className="ph-card">
          <div className="ph-card-title">Alarm <span className="ph-muted" style={{ fontWeight: 500 }}>{p.alarms}</span></div>
          {(p.alarm_list ?? []).length ? (p.alarm_list ?? []).map(a => (
            <div key={a} className="ph-alarm"><Status value={a.startsWith('KRITIS') ? 'KRITIS' : 'WASPADA'} label={a.startsWith('KRITIS') ? 'KRITIS' : 'WASPADA'} /><span>{a.replace(/^(KRITIS|WASPADA) — /, '')}</span></div>
          )) : <p className="ph-muted">Tidak ada alarm.</p>}
        </section>
      </div>
      <section className="ph-card">
        <div className="ph-card-title">
          <span>Log jam proyek <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>· {fmtNum(log.length)} entri ({fmtH(logTotal)})</span></span>
          {log.length > 0 && <button className="ph-btn ph-btn-sm" onClick={() => exportLog(log)}><Download size={13} />Export</button>}
        </div>
        {log.length ? (
          <>
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead><tr><th>Tanggal</th><th>Tipe</th><th>PIC</th><th className="r">Jam</th><th className="r">Progress</th><th>Catatan</th></tr></thead>
                <tbody>{(showAllLog ? log : log.slice(0, 10)).map(l => (
                  <tr key={l.row_no}>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(l.date)}</td>
                    <td>{l.work_type ?? '–'}</td>
                    <td style={{ whiteSpace: 'nowrap' }}>{l.pic ?? '–'}</td>
                    <td className="r"><strong>{fmtNum(l.hours)} h</strong></td>
                    <td className="r">{l.done ? 'Selesai' : l.progress != null ? fmtPctF(l.progress) : '–'}</td>
                    <td className="ph-muted">{l.note ?? ''}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {log.length > 10 && (
              <button type="button" className="ph-btn ph-btn-sm" style={{ marginTop: 10 }} onClick={() => setShowAllLog(v => !v)}>
                {showAllLog ? 'Ringkas (10 terbaru)' : `Tampilkan semua (${log.length} entri)`}
              </button>
            )}
          </>
        ) : <p className="ph-muted">Belum ada entri log jam di proyek ini.</p>}
      </section>
      {(p.remarks || p.mgmt_note) && (
        <section className="ph-card">
          {p.remarks && <><div className="ph-card-title">Remarks</div><p style={{ whiteSpace: 'pre-line', color: 'var(--ph-ink)' }}>{p.remarks}</p></>}
          {p.mgmt_note && <><div className="ph-card-title" style={{ marginTop: p.remarks ? 16 : 0 }}>Catatan manajemen</div><p style={{ whiteSpace: 'pre-line', color: 'var(--ph-ink)' }}>{p.mgmt_note}</p></>}
        </section>
      )}
    </Drawer>
  );
}

export function LogTable({ log, limit }: { log: PhLogEntry[]; limit?: number }) {
  const [order, setOrder] = useState<'new' | 'old' | 'hours'>('new');
  const rows = useMemo(() => {
    const r = [...log];
    if (order === 'hours') r.sort((a, b) => b.hours - a.hours);
    else r.sort((a, b) => (order === 'new' ? -1 : 1) * ((a.date ?? '').localeCompare(b.date ?? '') || a.row_no - b.row_no));
    return limit ? r.slice(0, limit) : r;
  }, [log, order, limit]);
  const totalHours = useMemo(() => log.reduce((n, l) => n + l.hours, 0), [log]);
  return (
    <section className="ph-card">
      {!limit && (
        <div className="ph-card-title">
          <span>{fmtNum(log.length)} baris log <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>· {fmtH(totalHours)} tercatat</span></span>
          <span style={{ display: 'flex', gap: 8 }}>
            <select className="ph-select" value={order} onChange={e => setOrder(e.target.value as typeof order)} aria-label="Urutkan log">
              <option value="new">Terbaru</option><option value="old">Terlama</option><option value="hours">Jam terbanyak</option>
            </select>
            <button className="ph-btn ph-btn-sm" onClick={() => exportLog(log)}><Download size={13} />Export</button>
          </span>
        </div>
      )}
      <div className="ph-table-wrap" style={{ maxHeight: limit ? undefined : '70vh' }}>
        <table className="ph-table">
          <thead><tr><th>Tanggal</th><th>Project</th><th>Tipe</th><th>PIC</th><th className="r">Jam</th><th className="r">Progress</th><th>Flag</th>{!limit && <th>Catatan</th>}</tr></thead>
          <tbody>{rows.map(l => (
            <tr key={l.row_no}>
              <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(l.date)}</td><td>{l.project ?? '–'}</td><td>{l.work_type ?? '–'}</td><td>{l.pic ?? '–'}</td>
              <td className="r">{fmtNum(l.hours)}</td>
              <td className="r">{l.done ? 'Selesai' : l.progress != null ? fmtPctF(l.progress) : ''}</td>
              <td>{l.flag && l.flag !== 'OK' ? <Status value={l.flag} label={l.flag === 'BENTROK (overload)' ? 'BENTROK' : l.flag} /> : <span className="ph-muted">OK</span>}</td>
              {!limit && <td className="ph-muted">{l.note ?? ''}</td>}
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

function exportProjects(d: PhData) {
  const rows = d.projects.flatMap(p => p.types.map(t => {
    const pc = planPace(t, d.ref_date);
    return {
      project: p.name, code: p.code ?? '', health: p.health, type: t.name, allocated: t.allocated, actual: t.actual, pct_used: t.pct_used,
      status: t.status, progress: t.progress, plan_pct: pc.planPct, plan_hours: pc.planHours != null ? Math.round(pc.planHours * 10) / 10 : null,
      var_pct: pc.varPct, var_hours: pc.varHours != null ? Math.round(pc.varHours * 10) / 10 : null, pace: paceBadge(pc).label,
      quota: t.quota_alert, plan_start: t.plan_start, plan_finish: t.plan_finish,
      actual_start: t.actual_start, actual_finish: t.actual_finish, status_start: t.status_start, status_finish: t.status_finish,
    };
  }));
  downloadXlsx(`project-hours-${d.ref_date}.xlsx`, [
    { name: 'Proyek', columns: [{ header: 'Project', key: 'name', width: 24 }, { header: 'Kode', key: 'code' }, { header: 'HEALTH', key: 'health' }, { header: 'Allocated (h)', key: 'allocated' },
      { header: 'Actual (h)', key: 'actual' }, { header: '% jam', key: 'pct_used' }, { header: 'Progress', key: 'progress' }, { header: 'Plan %', key: 'plan_pct' }, { header: 'Plan Jam (h)', key: 'plan_hours' }, { header: 'Alarm', key: 'alarms' }, { header: 'Poin alarm', key: 'alarm_text', width: 60 }],
      rows: d.projects.map(p => {
        const pc = projectPlanPace(p.types, d.ref_date, p.progress);
        return { ...p, plan_pct: pc.planPct, plan_hours: pc.hasPlan ? Math.round(pc.planHours * 10) / 10 : null, alarm_text: p.alarm_list.join('\n') };
      }) },
    { name: 'Per tipe', columns: Object.keys(rows[0] ?? { project: '' }).map(k => ({ header: k, key: k })), rows },
  ]);
}

function exportLog(log: PhLogEntry[]) {
  downloadXlsx('log-harian.xlsx', [{ name: 'Log', columns: [
    { header: 'Baris', key: 'row_no', width: 8 }, { header: 'Tanggal', key: 'date', width: 12 }, { header: 'Project', key: 'project', width: 20 }, { header: 'Tipe', key: 'work_type', width: 30 },
    { header: 'PIC', key: 'pic' }, { header: 'Jam', key: 'hours', width: 8 }, { header: 'Progress', key: 'progress', width: 10 }, { header: 'Selesai', key: 'done', width: 8 },
    { header: 'Flag', key: 'flag', width: 20 }, { header: 'Catatan', key: 'note', width: 40 }], rows: log as unknown as Record<string, unknown>[] }]);
}
