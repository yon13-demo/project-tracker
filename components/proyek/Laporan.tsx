'use client';

// Laporan (Talmo "Reports"): hours logged, progress against hours, schedule, bentrok — over 6 or 12 weeks.
import { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { addDays, earnedByWeek, fmtDate, fmtH, fmtIdx, fmtNum, fmtPctF, hoursGapNote, weeklyHours, weeksBack, type PhData } from '@/lib/projectHours/explorer';
import { Bar, Status } from './ui';
import { Bars, LineChart } from './charts';
import { downloadXlsx } from './exportXlsx';

type View = 'jam' | 'progress' | 'jadwal' | 'bentrok';
const VIEWS: { id: View; label: string }[] = [
  { id: 'jam', label: 'Jam tercatat' }, { id: 'progress', label: 'Progress vs jam' }, { id: 'jadwal', label: 'Ketepatan jadwal' }, { id: 'bentrok', label: 'Bentrok' },
];

export function LaporanTab({ data }: { data: PhData }) {
  const [view, setView] = useState<View>('jam');
  const [n, setN] = useState<6 | 12>(12);
  const weeks = useMemo(() => weeksBack(data.ref_date, n), [data.ref_date, n]);
  const labels = weeks.map(w => fmtDate(w).slice(0, -3));
  const inRange = data.log.filter(l => l.date && l.date >= weeks[0] && l.date <= addDays(weeks[weeks.length - 1], 6));
  const hours = useMemo(() => weeklyHours(data.log, weeks), [data.log, weeks]);
  const earnedCum = useMemo(() => earnedByWeek(data.projects, data.log, [addDays(weeks[0], -7), ...weeks]), [data.projects, data.log, weeks]);
  const earned = earnedCum.slice(1).map((v, i) => Math.max(0, v - earnedCum[i]));
  const types = data.projects.flatMap(p => p.types.map(t => ({ ...t, project: p.name })));
  const bentrokRows = inRange.filter(l => l.flag === 'BENTROK (overload)');
  const bentrokDays = [...bentrokRows.reduce((m, l) => {
    const k = `${l.date}|${l.pic}`;
    const x = m.get(k) ?? { date: l.date!, pic: l.pic ?? '–', hours: 0, projects: new Set<string>() };
    x.hours += l.hours; x.projects.add(`${l.project} · ${l.work_type}`);
    return m.set(k, x);
  }, new Map<string, { date: string; pic: string; hours: number; projects: Set<string> }>()).values()].sort((a, b) => b.date.localeCompare(a.date));
  const total = hours.reduce((a, b) => a + b, 0);
  const allocated = data.projects.reduce((s, p) => s + p.allocated, 0);
  const actual = data.projects.reduce((s, p) => s + p.actual, 0);
  const late = types.filter(t => (t.status_start ?? '').startsWith('Terlambat') || (t.status_finish ?? '').startsWith('Terlambat'));

  const kpis: [string, string, string][] = view === 'jam' ? [
    ['Jam tercatat', fmtH(total), `${n} minggu terakhir`],
    ['Rata-rata per minggu', fmtH(total / n), `${new Set(inRange.map(l => l.pic)).size} PIC mencatat`],
    ['Earned', fmtH(earned.reduce((a, b) => a + b, 0)), 'progress × allocated'],
    ['Proyek tersibuk', topBy(inRange, l => l.project), 'jam terbanyak'],
  ] : view === 'progress' ? [
    ['Progress portofolio', fmtPctF(allocated ? data.projects.reduce((s, p) => s + p.progress * p.allocated, 0) / allocated : 0), 'tertimbang allocated'],
    ['Jam terpakai', fmtPctF(allocated ? actual / allocated : 0), `${fmtH(actual)} dari ${fmtH(allocated)}`],
    ['Indeks', fmtIdx(data.portfolio?.idx ?? null), '1,00 = sebanding'],
    ['Tipe tidak sebanding', String(types.filter(t => t.prog_vs_hours === 'Tidak sebanding').length), 'jam jauh di depan progress'],
  ] : view === 'jadwal' ? [
    ['Jadwal terlambat', String(late.length), 'tipe pekerjaan'],
    ['Start terlambat', String(types.filter(t => (t.status_start ?? '').startsWith('Terlambat')).length), 'mulai setelah Plan Start'],
    ['Finish terlambat', String(types.filter(t => (t.status_finish ?? '').startsWith('Terlambat')).length), 'belum/selesai setelah Plan Finish'],
    ['Tepat waktu', String(types.filter(t => t.status_finish === 'Tepat waktu').length), 'selesai sebelum Plan Finish'],
  ] : [
    ['Entri bentrok', String(bentrokRows.length), `${n} minggu terakhir`],
    ['Hari bentrok', String(bentrokDays.length), 'PIC × hari'],
    ['PIC terdampak', String(new Set(bentrokDays.map(d => d.pic)).size), `lebih dari ${data.settings?.hours_per_day} jam sehari`],
    ['Jam di hari bentrok', fmtH(bentrokDays.reduce((s, d) => s + d.hours, 0)), 'total'],
  ];

  return (
    <>
      <header className="ph-head">
        <div><h1 className="ph-title">Laporan</h1><p className="ph-sub">{fmtDate(weeks[0])} – {fmtDate(addDays(weeks[weeks.length - 1], 6))}</p></div>
        <div className="ph-head-actions">
          <button className="ph-chip" aria-pressed={n === 6} onClick={() => setN(6)}>6 minggu</button>
          <button className="ph-chip" aria-pressed={n === 12} onClick={() => setN(12)}>12 minggu</button>
          <button className="ph-btn" onClick={() => exportReport(data, weeks, hours, earned, bentrokDays)}><Download size={15} />Export</button>
        </div>
      </header>
      <div className="ph-filters">{VIEWS.map(v => <button key={v.id} className="ph-chip" aria-pressed={view === v.id} onClick={() => setView(v.id)}>{v.label}</button>)}</div>
      <div className="ph-grid ph-g4">
        {kpis.map(([label, value, foot], i) => (
          <div key={label} className={`ph-card ph-kpi${i === 0 ? ' ph-hero' : ''}`}><span className="ph-kpi-label">{label}</span><span className="ph-kpi-value" style={{ fontSize: 30 }}>{value}</span><span className="ph-kpi-foot">{foot}</span></div>
        ))}
      </div>

      {view === 'jam' && <div className="ph-grid ph-g2" style={{ marginTop: 16 }}>
        <section className="ph-card"><div className="ph-card-title">Jam tercatat vs earned</div>
          <LineChart labels={labels} series={[{ label: 'Jam tercatat', values: hours, style: 'solid' }, { label: 'Earned', values: earned, style: 'dashed' }]} /></section>
        <section className="ph-card"><div className="ph-card-title">Jam per minggu</div><Bars labels={labels} values={hours} /></section>
      </div>}
      {view === 'bentrok' && <section className="ph-card" style={{ marginTop: 16 }}><div className="ph-card-title">Entri bentrok per minggu</div>
        <Bars labels={labels} values={weeks.map(w => bentrokRows.filter(l => l.date! >= w && l.date! < addDays(w, 7)).length)} /></section>}

      {(view === 'jam' || view === 'progress') && (
        <section className="ph-card" style={{ marginTop: 16 }}>
          <div className="ph-card-title">Jam vs progress per proyek</div>
          <div className="ph-table-wrap"><table className="ph-table">
            <thead><tr><th>Proyek</th><th style={{ width: '24%' }}>Progress</th><th style={{ width: '24%' }}>Jam terpakai</th><th>Selisih</th><th className="r">Indeks</th><th>Status</th></tr></thead>
            <tbody>{data.projects.map(p => {
              const gap = hoursGapNote(p);
              const used = p.pct_used ?? 0;
              return (
                <tr key={p.slot}>
                  <td><strong>{p.name}</strong><div className="ph-muted" style={{ fontSize: 12 }}>{fmtH(p.actual)} / {fmtH(p.allocated)}</div></td>
                  <td><div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><div style={{ flex: 1 }}><Bar value={p.progress} /></div><span className="ph-num" style={{ width: 44 }}>{fmtPctF(p.progress)}</span></div></td>
                  <td><div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><div style={{ flex: 1 }}><Bar value={used} tone={gap.behind ? 'over' : undefined} /></div><span className="ph-num" style={{ width: 44 }}>{fmtPctF(used)}</span></div></td>
                  <td className={gap.behind ? 'bad' : ''}>{gap.text}</td>
                  <td className="r">{fmtIdx(p.idx)}</td>
                  <td>{p.prog_vs_hours}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        </section>
      )}
      {view === 'jadwal' && (
        <section className="ph-card" style={{ marginTop: 16 }}>
          <div className="ph-card-title">Jadwal per tipe pekerjaan <span className="ph-muted" style={{ fontWeight: 500 }}>{late.length} terlambat</span></div>
          <div className="ph-table-wrap"><table className="ph-table">
            <thead><tr><th>Proyek</th><th>Tipe</th><th>Plan</th><th>Aktual</th><th>Start</th><th>Finish</th></tr></thead>
            <tbody>{types.filter(t => t.plan_start).sort((a, b) => Number((b.status_finish ?? '').startsWith('Terlambat')) - Number((a.status_finish ?? '').startsWith('Terlambat'))).map(t => (
              <tr key={`${t.project}-${t.slot}`}>
                <td>{t.project}</td><td>{t.name}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(t.plan_start)} – {fmtDate(t.plan_finish)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{t.actual_start ? `${fmtDate(t.actual_start)} – ${t.actual_finish ? fmtDate(t.actual_finish) : '…'}` : '–'}</td>
                <td className={(t.status_start ?? '').startsWith('Terlambat') ? 'bad' : ''}>{t.status_start}</td>
                <td className={(t.status_finish ?? '').startsWith('Terlambat') ? 'bad' : ''}>{t.status_finish}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </section>
      )}
      {view === 'bentrok' && (
        <section className="ph-card" style={{ marginTop: 16 }}>
          <div className="ph-card-title">Hari bentrok</div>
          {bentrokDays.length ? <div className="ph-table-wrap"><table className="ph-table">
            <thead><tr><th>Tanggal</th><th>PIC</th><th className="r">Jam</th><th>Pekerjaan</th></tr></thead>
            <tbody>{bentrokDays.map(d => <tr key={`${d.date}-${d.pic}`}><td>{fmtDate(d.date, 'day')}</td><td><strong>{d.pic}</strong></td><td className="r bad">{fmtNum(d.hours)}</td><td>{[...d.projects].join(' / ')}</td></tr>)}</tbody>
          </table></div> : <p className="ph-muted">Tidak ada hari bentrok di periode ini.</p>}
        </section>
      )}
    </>
  );
}

function topBy<T>(rows: T[], key: (r: T) => string | null): string {
  const m = new Map<string, number>();
  for (const r of rows) { const k = key(r) ?? '–'; m.set(k, (m.get(k) ?? 0) + ((r as unknown as { hours: number }).hours ?? 0)); }
  const top = [...m].sort((a, b) => b[1] - a[1])[0];
  return top ? top[0] : '–';
}

function exportReport(d: PhData, weeks: string[], hours: number[], earned: number[], bentrok: { date: string; pic: string; hours: number; projects: Set<string> }[]) {
  downloadXlsx(`laporan-project-hours-${d.ref_date}.xlsx`, [
    { name: 'Per minggu', columns: [{ header: 'Minggu (Senin)', key: 'week', width: 14 }, { header: 'Jam tercatat', key: 'hours' }, { header: 'Earned', key: 'earned' }],
      rows: weeks.map((w, i) => ({ week: w, hours: hours[i], earned: earned[i] })) },
    { name: 'Per proyek', columns: [{ header: 'Proyek', key: 'name', width: 24 }, { header: 'Allocated', key: 'allocated' }, { header: 'Actual', key: 'actual' },
      { header: '% jam', key: 'pct_used' }, { header: 'Progress', key: 'progress' }, { header: 'Indeks', key: 'idx' }, { header: 'Progress vs jam', key: 'prog_vs_hours', width: 24 }, { header: 'HEALTH', key: 'health' }],
      rows: d.projects as unknown as Record<string, unknown>[] },
    { name: 'Bentrok', columns: [{ header: 'Tanggal', key: 'date', width: 12 }, { header: 'PIC', key: 'pic' }, { header: 'Jam', key: 'hours' }, { header: 'Pekerjaan', key: 'projects', width: 60 }],
      rows: bentrok.map(b => ({ ...b, projects: [...b.projects].join(' / ') })) },
  ]);
}
