'use client';

// Timeline (Talmo "Planner"): a week per PIC — solid = logged, outlined = planned (MS Project window of a
// work type not finished yet, on the row of its last PIC) — and a Gantt of plan vs actual per project × type.
import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { addDays, allLogPics, fmtDate, fmtH, fmtNum, mondayOf, picDays, type PhData } from '@/lib/projectHours/explorer';
import { Bar } from './ui';

// from / to: the filter bar's period; when both are set, the Gantt shows that window instead of the 12 months around the reference date.
export function TimelineTab({ data, from = '', to = '' }: { data: PhData; from?: string; to?: string }) {
  const [mode, setMode] = useState<'week' | 'gantt'>('week');
  const [monday, setMonday] = useState(() => mondayOf(data.ref_date));
  return (
    <>
      <header className="ph-head">
        <div>
          <h1 className="ph-title">Timeline</h1>
          <p className="ph-sub">{mode === 'week' ? 'Siapa mengerjakan apa, per hari' : 'Rencana (MS Project) vs aktual (Log Harian) per tipe pekerjaan'}</p>
        </div>
        <div className="ph-head-actions">
          <button className="ph-chip" aria-pressed={mode === 'week'} onClick={() => setMode('week')}>Timeline</button>
          <button className="ph-chip" aria-pressed={mode === 'gantt'} onClick={() => setMode('gantt')}>Gantt</button>
        </div>
      </header>
      {mode === 'week' ? <WeekView data={data} monday={monday} setMonday={setMonday} /> : <Gantt data={data} from={from} to={to} />}
    </>
  );
}

function WeekView({ data, monday, setMonday }: { data: PhData; monday: string; setMonday: (d: string) => void }) {
  const s = data.settings!;
  const pics = useMemo(() => allLogPics(data), [data]);
  const cap = s.hours_per_day * s.workdays_per_week;
  const planned = useMemo(() => data.projects.flatMap(p => p.types
    .filter(t => t.status !== 'Selesai' && t.plan_start && t.plan_finish && t.pic_last)
    .map(t => ({ pic: t.pic_last!, project: p.name, work_type: t.name, from: t.plan_start!, to: t.plan_finish! }))), [data.projects]);
  const today = data.ref_date;
  const todayRows = data.log.filter(l => l.date === today);
  const weekRows = data.log.filter(l => l.date && l.date >= monday && l.date <= addDays(monday, 6));
  return (
    <div className="ph-grid ph-g-main" style={{ alignItems: 'start' }}>
      <section className="ph-card">
        <div className="ph-card-title">
          <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <button className="ph-iconbtn" onClick={() => setMonday(addDays(monday, -7))} aria-label="Minggu sebelumnya"><ChevronLeft size={16} /></button>
            <span>{fmtDate(monday)} – {fmtDate(addDays(monday, 4))}</span>
            <button className="ph-iconbtn" onClick={() => setMonday(addDays(monday, 7))} aria-label="Minggu berikutnya"><ChevronRight size={16} /></button>
          </span>
          {monday !== mondayOf(data.ref_date) && <button className="ph-btn ph-btn-sm" onClick={() => setMonday(mondayOf(data.ref_date))}>Minggu ini</button>}
        </div>
        <div className="ph-week" style={{ marginBottom: 6 }}>
          <span />{[0, 1, 2, 3, 4].map(i => { const d = addDays(monday, i); return <span key={i} className="ph-week-head" style={d === today ? { color: 'var(--ph-ink)', fontWeight: 700 } : undefined}>{fmtDate(d, 'day').split(' ').slice(0, 2).join(' ')}</span>; })}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {pics.map(p => {
            const days = picDays(data.log, p.name, monday, 5);
            return (
              <div key={p.name} className="ph-week">
                <span className="ph-week-name">{p.name}</span>
                {days.map(d => {
                  const plans = planned.filter(x => x.pic === p.name && x.from <= d.date && x.to >= d.date && !d.blocks.some(b => b.project === x.project && b.work_type === x.work_type));
                  return (
                    <div key={d.date} className={`ph-week-cell${d.hours > s.hours_per_day ? ' bentrok' : ''}`} title={d.hours ? `${fmtNum(d.hours)} h` : undefined}>
                      {d.blocks.map(b => <span key={b.project + b.work_type} className="ph-block" title={`${fmtNum(b.hours)} h`}><span>{b.project} <small>· {b.work_type}</small></span><b className="ph-block-h">{fmtNum(b.hours)}h</b></span>)}
                      {d.date > today && plans.slice(0, 2).map(x => <span key={x.project + x.work_type} className="ph-block plan" title="Rencana MS Project (PIC terakhir)">{x.project} <small>· {x.work_type}</small></span>)}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <p className="ph-legend" style={{ marginTop: 10 }}>
          <span><i style={{ background: 'var(--ph-ink)' }} />tercatat</span>
          <span><i style={{ border: '1.5px dashed var(--ph-muted)' }} />rencana MS Project (pada PIC terakhir tipe itu)</span>
          <span><i style={{ boxShadow: 'inset 0 0 0 1.5px var(--ph-red)' }} />bentrok</span>
        </p>
      </section>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <section className="ph-card ph-hero">
          <div className="ph-card-title">Hari ini dalam angka <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>{fmtDate(today, 'day')}</span></div>
          <div className="ph-grid ph-g2" style={{ gap: 8 }}>
            {[['Jam tercatat', fmtNum(todayRows.reduce((n, l) => n + l.hours, 0))], ['PIC mencatat', new Set(todayRows.map(l => l.pic)).size],
              ['Entri bentrok', todayRows.filter(l => l.flag === 'BENTROK (overload)').length], ['Jam minggu ini', fmtNum(weekRows.reduce((n, l) => n + l.hours, 0))]]
              .map(([k, v]) => <div key={k} className="ph-card-2"><div style={{ fontSize: 24, fontWeight: 600 }} className="ph-num">{v}</div><div className="ph-muted" style={{ fontSize: 12 }}>{k}</div></div>)}
          </div>
        </section>
        <section className="ph-card">
          <div className="ph-card-title">Masih ada ruang <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>minggu ini</span></div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {pics.map(p => ({ name: p.name, h: weekRows.filter(l => l.pic === p.name).reduce((n, l) => n + l.hours, 0) }))
              .sort((a, b) => a.h - b.h).map(x => (
                <div key={x.name}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}><strong>{x.name}</strong><span className="ph-muted ph-num">{fmtH(Math.max(0, cap - x.h))} ruang</span></div>
                  <Bar value={x.h / cap} tone={x.h > cap ? 'over' : undefined} />
                </div>
              ))}
          </div>
        </section>
      </div>
    </div>
  );
}

// The workbook's timeline default: 12 months, 6 back and 6 ahead of the reference date. Bars outside are clipped.
function Gantt({ data, from, to }: { data: PhData; from: string; to: string }) {
  const ref = data.ref_date;
  const period = Boolean(from && to && from <= to);
  const min = period ? from : new Date(Date.UTC(+ref.slice(0, 4), +ref.slice(5, 7) - 7, 1)).toISOString().slice(0, 10);
  const max = period ? to : new Date(Date.UTC(+ref.slice(0, 4), +ref.slice(5, 7) + 5, 0)).toISOString().slice(0, 10);   // start + 12 months − 1 day (Setup C12/C76)
  const end = (t: PhData['projects'][number]['types'][number]) => t.actual_finish ?? (t.status === 'Berjalan' ? ref : t.last_log);
  const inWindow = (a: string | null, b: string | null) => Boolean(a && b && a <= max && b >= min);
  const all = data.projects.flatMap(p => p.types.filter(t => t.plan_start || t.actual_start).map(t => ({ p, t })));
  const rows = all.filter(({ t }) => inWindow(t.plan_start, t.plan_finish) || inWindow(t.actual_start, end(t)));
  if (!all.length) return <div className="ph-card ph-muted">Belum ada tanggal plan atau aktual.</div>;
  const span = (Date.parse(max) - Date.parse(min)) / 86_400_000 + 1;
  const pos = (d: string) => Math.max(0, Math.min(100, ((Date.parse(d) - Date.parse(min)) / 86_400_000 / span) * 100));
  const bar = (a: string, b: string) => ({ left: `${pos(a)}%`, width: `${Math.max(0.5, pos(b) - pos(a) + 100 / span)}%` });
  // one label per month of the window (12 by default, 1–12 for a period), centred on its month
  const months: string[] = [];
  for (let i = 0; i < 36; i++) { const m = new Date(Date.UTC(+min.slice(0, 4), +min.slice(5, 7) - 1 + i, 1)).toISOString().slice(0, 10); if (m > max) break; months.push(m); }
  const mid = (m: string) => (pos(m < min ? min : m) + pos(new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).toISOString().slice(0, 10))) / 2;
  let last = '';
  return (
    <section className="ph-card ph-gantt">
      <div className="ph-gantt-axis"><span /><div>{months.map(m => <span key={m} className="ph-gantt-month" style={{ left: `${mid(m)}%` }}>{fmtDate(m).slice(2)}</span>)}</div></div>
      {rows.map(({ p, t }) => {
        const head = p.name !== last; last = p.name;
        const late = (t.status_start ?? '').startsWith('Terlambat') || (t.status_finish ?? '').startsWith('Terlambat');
        const e = end(t);
        return (
          <div key={`${p.slot}-${t.slot}`}>
            {head && <div style={{ fontWeight: 600, margin: '10px 0 2px' }}>{p.name}</div>}
            <div className="ph-gantt-row">
              <span className="ph-gantt-label" title={`${t.name}: ${t.status_start} / ${t.status_finish}`}>{t.name}</span>
              <div className="ph-gantt-track">
                {inWindow(t.plan_start, t.plan_finish) && <span className="ph-gantt-bar plan" style={bar(t.plan_start!, t.plan_finish!)} title={`Plan ${fmtDate(t.plan_start)} – ${fmtDate(t.plan_finish)}`} />}
                {inWindow(t.actual_start, e) && <span className={`ph-gantt-bar actual${late ? ' late' : ''}`} style={bar(t.actual_start!, e!)} title={`Aktual ${fmtDate(t.actual_start)} – ${t.actual_finish ? fmtDate(t.actual_finish) : '…'}`} />}
                {ref >= min && ref <= max && <span className="ph-gantt-today" style={{ left: `${pos(ref)}%` }} />}
              </div>
            </div>
          </div>
        );
      })}
      <p className="ph-legend" style={{ marginTop: 12 }}>
        <span><i style={{ border: '1.5px dashed var(--ph-muted)' }} />plan</span><span><i style={{ background: 'var(--ph-ink)' }} />aktual</span>
        <span><i style={{ background: 'var(--ph-red)' }} />aktual, terlambat</span><span><i style={{ background: 'var(--ph-red)', width: 2 }} />tanggal acuan</span>
        <span>{fmtDate(min)} – {fmtDate(max)}{all.length > rows.length ? ` · ${all.length - rows.length} tipe di luar ${period ? 'periode ini' : 'jendela 12 bulan'}` : ''}</span>
      </p>
    </section>
  );
}
