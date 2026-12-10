'use client';

// Ringkasan (Talmo "Studio"): the week at a glance for management.
import { useMemo } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import {
  allLogPics, earnedByWeek, fmtDate, fmtH, fmtNum, fmtPctF, mondayOf, picDays, planFinish, urgencyRank, weeklyHours, weeksBack, type PhData,
} from '@/lib/projectHours/explorer';
import { Bar, Dots, Status } from './ui';
import { LineChart, Sparkline } from './charts';
import { LogTable } from './Proyek';

const when = (iso: string) => new Date(iso).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function RingkasanTab({ data, onOpen, onShowLog }: { data: PhData; onOpen: (slot: number) => void; onShowLog?: () => void }) {
  const s = data.settings!;
  const pics = useMemo(() => allLogPics(data), [data]);
  const monday = mondayOf(data.ref_date);
  // The PIC strip shows this week or, before anything is logged this week, the last week that has log rows.
  const lastLog = data.log.reduce((m, l) => (l.date && l.date <= data.ref_date && l.date > m ? l.date : m), '');
  const thisWeekLogged = data.log.some(l => l.date && l.date >= monday && l.date <= addDaysIso(monday, 6));
  const strip = thisWeekLogged || !lastLog ? monday : mondayOf(lastLog);
  const weeks = weeksBack(data.ref_date, 8);
  const perWeek = useMemo(() => weeklyHours(data.log, weeks), [data.log, weeks]);
  const capacityWeek = s.hours_per_day * s.workdays_per_week;
  const thisWeek = perWeek[perWeek.length - 1] ?? 0;
  const types = data.projects.flatMap(p => p.types.map(t => ({ ...t, project: p.name })));
  const running = types.filter(t => t.status === 'Berjalan');
  const runningLate = running.filter(t => (t.status_start ?? '').startsWith('Terlambat') || (t.status_finish ?? '').startsWith('Terlambat'));
  const alarms = data.projects.reduce((n, p) => n + p.alarms, 0);
  const kritis = data.projects.filter(p => p.health === 'KRITIS').length;
  const allocated = data.projects.reduce((n, p) => n + p.allocated, 0);
  const actual = data.projects.reduce((n, p) => n + p.actual, 0);
  const progress = allocated ? data.projects.reduce((n, p) => n + p.progress * p.allocated, 0) / allocated : 0;
  const earnedCum = useMemo(() => earnedByWeek(data.projects, data.log, [addWeekBefore(weeks[0]), ...weeks]), [data.projects, data.log, weeks]);
  const earnedWeekly = earnedCum.slice(1).map((v, i) => Math.max(0, v - earnedCum[i]));
  const attention = [...data.projects].filter(p => p.health === 'KRITIS' || p.health === 'WASPADA').sort((a, b) => urgencyRank(a) - urgencyRank(b));
  const byType = data.work_types.map(wt => {
    const ts = types.filter(t => t.slot === wt.slot);
    const alloc = ts.reduce((n, t) => n + t.allocated, 0);
    return { name: wt.name, alloc, progress: alloc ? ts.reduce((n, t) => n + t.earned, 0) / alloc : 0 };
  }).filter(t => t.alloc > 0);
  const room = pics.map(p => ({ name: p.name, hours: data.log.filter(l => l.pic === p.name && l.date && l.date >= monday && l.date <= data.ref_date).reduce((n, l) => n + l.hours, 0) }))
    .sort((a, b) => a.hours - b.hours);

  return (
    <>
      <header className="ph-head">
        <div>
          <h1 className="ph-title">Ringkasan</h1>
          <p className="ph-sub">{fmtDate(data.ref_date, 'day')} · {data.projects.length} proyek aktif · {kritis} KRITIS{data.upload ? ` · data dari upload ${when(data.upload.uploaded_at)}` : ''}</p>
        </div>
      </header>

      <div className="ph-grid ph-g4">
        <div className="ph-card ph-hero ph-kpi">
          <span className="ph-kpi-label">Jam minggu ini</span>
          <span className="ph-kpi-value">{fmtNum(thisWeek)} <small>/ {fmtNum(capacityWeek * pics.length)} h</small></span>
          <span className="ph-kpi-foot" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>minggu lalu {fmtNum(perWeek[perWeek.length - 2] ?? 0)} h<Sparkline values={perWeek} /></span>
        </div>
        <div className="ph-card ph-kpi">
          <span className="ph-kpi-label">Pekerjaan berjalan</span>
          <span className="ph-kpi-value">{running.length} <small>· {runningLate.length} terlambat</small></span>
          <span className="ph-kpi-foot">{types.filter(t => t.status === 'Selesai').length} selesai dari {types.filter(t => t.allocated > 0 || t.actual > 0).length} tipe pekerjaan</span>
        </div>
        <div className="ph-card ph-kpi">
          <span className="ph-kpi-label">Alarm aktif</span>
          <span className="ph-kpi-value">{alarms} <small>· {kritis} KRITIS</small></span>
          <span className="ph-kpi-foot">{data.projects.filter(p => p.health === 'WASPADA').length} proyek WASPADA</span>
        </div>
        <div className="ph-card ph-kpi">
          <span className="ph-kpi-label">Jam tercatat</span>
          <span className="ph-kpi-value">{fmtNum(actual)} <small>/ {fmtNum(allocated)} h</small></span>
          <Bar value={allocated ? actual / allocated : 0} label={`${fmtPctF(allocated ? actual / allocated : 0)} terpakai`} />
          <span className="ph-kpi-foot">{fmtPctF(allocated ? actual / allocated : 0)} terpakai · sisa {fmtH(Math.max(0, allocated - actual))}</span>
        </div>
      </div>

      <div className="ph-grid ph-g-main" style={{ marginTop: 16 }}>
        <section className="ph-card">
          <div className="ph-card-title">{strip === monday ? 'Minggu ini per PIC' : 'Minggu terakhir dengan log'} <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>{fmtDate(strip)} – {fmtDate(addDaysIso(strip, 4))}</span></div>
          <div className="ph-week" style={{ marginBottom: 6 }}>
            <span />{[0, 1, 2, 3, 4].map(i => <span key={i} className="ph-week-head">{fmtDate(addDaysIso(strip, i), 'day').split(' ').slice(0, 2).join(' ')}</span>)}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {pics.map(p => {
              const days = picDays(data.log, p.name, strip, 5);
              return (
                <div key={p.name} className="ph-week">
                  <span className="ph-week-name">{p.name}</span>
                  {days.map(d => (
                    <div key={d.date} className={`ph-week-cell${d.hours > s.hours_per_day ? ' bentrok' : ''}`} title={d.hours > s.hours_per_day ? `BENTROK: ${fmtNum(d.hours)} h` : `${fmtNum(d.hours)} h`}>
                      {d.blocks.map(b => <span key={b.project + b.work_type} className="ph-block"><span>{b.project} <small>· {b.work_type}</small></span><b className="ph-block-h">{fmtNum(b.hours)}h</b></span>)}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
          <p className="ph-legend" style={{ marginTop: 10 }}><span><i style={{ background: 'var(--ph-ink)' }} />jam tercatat (project · tipe)</span><span><i style={{ boxShadow: 'inset 0 0 0 1.5px var(--ph-red)' }} />bentrok: lebih dari {s.hours_per_day} jam sehari</span></p>
        </section>
        <section className="ph-card">
          <div className="ph-card-title">Perlu perhatian</div>
          {attention.length ? <div className="ph-list">{attention.map(p => (
            <button key={p.slot} className="ph-row" onClick={() => onOpen(p.slot)} style={{ border: 0, background: 'none', textAlign: 'left', width: '100%', borderBottom: '1px solid var(--ph-line)' }}>
              <div className="ph-row-main"><strong>{p.name}</strong><span className="ph-muted" style={{ fontSize: 13 }}>{(p.alarm_list ?? [])[0]?.replace(/^(KRITIS|WASPADA) — /, '') ?? ''}{(p.alarm_list ?? []).length > 1 ? ` · +${(p.alarm_list ?? []).length - 1}` : ''}</span></div>
              <Status value={p.health} />
            </button>
          ))}</div> : <p className="ph-muted">Tidak ada proyek KRITIS atau WASPADA.</p>}
        </section>
      </div>

      <section className="ph-card" style={{ marginTop: 16 }}>
        <div className="ph-grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr)', gap: 24 }}>
          <div>
            <div className="ph-card-title">Progress portofolio</div>
            <div className="ph-kpi-value" style={{ fontSize: 44 }}>{fmtPctF(progress)}</div>
            <p className="ph-muted" style={{ margin: '4px 0 14px' }}>tertimbang allocated · {fmtPctF(allocated ? actual / allocated : 0)} jam terpakai</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {byType.map(t => <div key={t.name}><div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}><span>{t.name}</span><span className="ph-num">{fmtPctF(t.progress)}</span></div><Bar value={t.progress} /></div>)}
            </div>
          </div>
          <div>
            <div className="ph-card-title">Jam tercatat vs earned per minggu</div>
            <LineChart labels={weeks.map(w => fmtDate(w).slice(0, -3))} series={[{ label: 'Jam tercatat', values: perWeek, style: 'solid' }, { label: 'Earned', values: earnedWeekly, style: 'dashed' }]} />
          </div>
        </div>
      </section>

      <div className="ph-grid ph-g-main" style={{ marginTop: 16 }}>
        <section className="ph-card">
          <div className="ph-card-title">Proyek aktif</div>
          <div className="ph-list">{data.projects.map(p => {
            const fin = planFinish(p);
            return (
              <button key={p.slot} className="ph-row" onClick={() => onOpen(p.slot)} style={{ border: 0, background: 'none', textAlign: 'left', width: '100%', borderBottom: '1px solid var(--ph-line)' }}>
                <div className="ph-row-main"><strong>{p.name}</strong><span className="ph-muted" style={{ fontSize: 12 }}>{p.code ?? ''}</span></div>
                <Dots project={p} />
                <span className="ph-num ph-muted" style={{ whiteSpace: 'nowrap', fontSize: 12, textAlign: 'right' }}>{fmtNum(p.actual)} / {fmtH(p.allocated)}</span>
                <span className="ph-num" style={{ width: 52, textAlign: 'right', fontWeight: 600 }}>{fmtPctF(p.progress)}</span>
                <span className={`ph-flag${fin.late ? ' late' : ''}`} style={{ width: 120, textAlign: 'right' }}>{fin.text}</span>
              </button>
            );
          })}</div>
        </section>
        <section className="ph-card">
          <div className="ph-card-title">{data.upload?.native ? 'Sumber data' : 'Upload terakhir'}</div>
          {data.upload && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <strong style={{ wordBreak: 'break-all' }}>{data.upload.file_name}</strong>
              {data.upload.native ? (
                <>
                  <span className="ph-muted">Sinkron langsung dari Log Harian, Tugas, Rencana &amp; MS Project Weave</span>
                  {data.upload.mpp_export_date && <span className="ph-muted">Status MS Project terakhir: {fmtDate(data.upload.mpp_export_date, 'long')}</span>}
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><CheckCircle2 size={16} color="var(--ph-green)" />100% Weave-native (tanpa file Excel)</span>
                </>
              ) : (
                <>
                  <span className="ph-muted">{when(data.upload.uploaded_at)} · {data.upload.uploaded_by ?? '–'}</span>
                  <span className="ph-muted">Export MS Project: {fmtDate(data.upload.mpp_export_date, 'long')}</span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>{data.upload.check_ok
                    ? <><CheckCircle2 size={16} color="var(--ph-green)" />Angka cocok dengan workbook</>
                    : <><XCircle size={16} color="var(--ph-red)" />Ada angka yang berbeda dari workbook</>}</span>
                </>
              )}
            </div>
          )}
        </section>
      </div>

      <div className="ph-grid ph-g-main" style={{ marginTop: 16, gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 2fr)' }}>
        <section className="ph-card">
          <div className="ph-card-title">Siapa masih ada ruang <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>minggu ini, {fmtNum(capacityWeek)} h</span></div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {room.map(r => (
              <div key={r.name}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}><strong>{r.name}</strong><span className="ph-muted ph-num">{fmtH(Math.max(0, capacityWeek - r.hours))} ruang</span></div>
                <Bar value={r.hours / capacityWeek} tone={r.hours > capacityWeek ? 'over' : undefined} label={`${fmtH(r.hours)} dari ${fmtH(capacityWeek)}`} />
              </div>
            ))}
          </div>
        </section>
        <div>
          <div className="ph-card-title" style={{ margin: '0 4px 10px' }}>
            <span>Log jam terbaru <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>· {fmtNum(data.log.length)} entri ({fmtH(data.log.reduce((n, l) => n + l.hours, 0))})</span></span>
            {onShowLog && <button type="button" className="ph-btn ph-btn-sm" onClick={onShowLog}>Lihat semua log</button>}
          </div>
          <LogTable log={data.log} limit={5} />
        </div>
      </div>
    </>
  );
}

function addDaysIso(iso: string, n: number) { return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10); }
function addWeekBefore(iso: string) { return addDaysIso(iso, -7); }
