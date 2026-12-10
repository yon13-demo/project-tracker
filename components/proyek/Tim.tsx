'use client';

// Tim (Talmo "Team"): one card per PIC with load against capacity; the drawer has a daily heat map,
// bentrok and multi-task days, and the project mix.
import { useMemo, useState } from 'react';
import { addDays, allLogPics, fmtDate, fmtH, fmtNum, fmtPctF, mondayOf, weeksBack, type PhData, type PhPic } from '@/lib/projectHours/explorer';
import { Bar, Drawer, Status } from './ui';
import { initials } from '@/lib/projectHours/explorer';

export function TimTab({ data }: { data: PhData }) {
  const [open, setOpen] = useState<string | null>(null);
  const s = data.settings!;
  const pics = useMemo(() => allLogPics(data), [data]);
  const cap = s.hours_per_day * s.workdays_per_week;
  const monday = mondayOf(data.ref_date);
  const stats = useMemo(() => pics.map(p => {
    const rows = data.log.filter(l => l.pic === p.name);
    return {
      pic: p,
      projects: new Set(rows.map(l => l.project)).size,
      week: rows.filter(l => l.date && l.date >= monday && l.date <= addDays(monday, 6)).reduce((n, l) => n + l.hours, 0),
      hours: rows.reduce((n, l) => n + l.hours, 0),
    };
  }), [pics, data.log, monday]);
  const pic = pics.find(p => p.name === open);
  return (
    <>
      <header className="ph-head">
        <div>
          <h1 className="ph-title">Tim</h1>
          <p className="ph-sub">{pics.length} PIC · {fmtH(stats.reduce((n, x) => n + x.hours, 0))} tercatat · kapasitas {fmtH(cap)} per orang per minggu</p>
        </div>
      </header>
      <div className="ph-grid ph-g3">
        {stats.map(({ pic: p, projects, week, hours }) => (
          <button key={p.name} className="ph-card ph-pcard" onClick={() => setOpen(p.name)} aria-label={`${p.name}, buka detail`}>
            <div className="ph-pcard-top">
              <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span className="ph-avatar" style={{ width: 44, height: 44 }}>{initials(p.name)}</span><span className="ph-pname" style={{ fontSize: 20 }}>{p.name}</span></span>
              {p.alert && p.alert !== '-' && <Status value={p.alert} />}
            </div>
            <div className="ph-grid ph-g3" style={{ gap: 6 }}>
              {[['proyek', projects], ['pekerjaan', p.jobs ?? 0], ['jam', fmtNum(hours)]].map(([k, v]) => (
                <div key={k} className="ph-card-2" style={{ padding: '8px 10px' }}><div style={{ fontSize: 20, fontWeight: 600 }} className="ph-num">{v}</div><div className="ph-muted" style={{ fontSize: 12 }}>{k}</div></div>
              ))}
            </div>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}><span>Minggu ini</span><span className="ph-num">{fmtNum(week)} / {fmtNum(cap)} h</span></div>
              <Bar value={week / cap} tone={week > cap ? 'over' : undefined} />
            </div>
            <span className="ph-muted" style={{ fontSize: 13 }}>{p.bentrok_days ?? 0} hari bentrok · {p.multi_days ?? 0} hari multi-task · {p.work_days ?? 0} hari kerja</span>
          </button>
        ))}
      </div>
      {pic && <PicDrawer pic={pic} data={data} onClose={() => setOpen(null)} />}
    </>
  );
}

function PicDrawer({ pic, data, onClose }: { pic: PhPic; data: PhData; onClose: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const s = data.settings!;
  const rows = useMemo(() => data.log
    .filter(l => l.pic === pic.name && l.date)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.row_no - a.row_no), [data.log, pic.name]);
  const weeks = weeksBack(data.ref_date, 8);
  const max = Math.max(s.hours_per_day * 1.5, ...rows.map(l => l.hours));
  const byDay = new Map<string, { hours: number; projects: Set<string> }>();
  for (const l of rows) {
    const d = byDay.get(l.date!) ?? { hours: 0, projects: new Set<string>() };
    d.hours += l.hours; d.projects.add(`${l.project} · ${l.work_type}`);
    byDay.set(l.date!, d);
  }
  const special = [...byDay].filter(([, d]) => d.hours > s.hours_per_day || d.projects.size > 1).sort((a, b) => b[0].localeCompare(a[0]));
  const mix = [...rows.reduce((m, l) => m.set(l.project ?? '–', (m.get(l.project ?? '–') ?? 0) + l.hours), new Map<string, number>())].sort((a, b) => b[1] - a[1]);
  const total = mix.reduce((n, [, h]) => n + h, 0);
  return (
    <Drawer onClose={onClose} label={`Detail ${pic.name}`}>
      <div className="ph-drawer-head" style={{ paddingRight: 44 }}>
        <div><span className="ph-code">PIC</span><h2 className="ph-title" style={{ fontSize: 30 }}>{pic.name}</h2></div>
        {pic.alert && pic.alert !== '-' && <Status value={pic.alert} />}
      </div>
      <section className="ph-card">
        <div className="ph-card-title">Jam per hari, 8 minggu terakhir</div>
        <div className="ph-heat" style={{ gridTemplateColumns: '70px repeat(5, minmax(0, 1fr))' }}>
          <span />{['Sen', 'Sel', 'Rab', 'Kam', 'Jum'].map(d => <span key={d} className="ph-week-head" style={{ textAlign: 'center' }}>{d}</span>)}
          {weeks.map(w => [
            <span key={w} className="ph-muted" style={{ fontSize: 11, alignSelf: 'center' }}>{fmtDate(w).slice(0, -3)}</span>,
            ...[0, 1, 2, 3, 4].map(i => {
              const d = addDays(w, i);
              const h = byDay.get(d)?.hours ?? 0;
              const over = h > s.hours_per_day;
              return <span key={d} className="ph-heat-cell" title={`${fmtDate(d, 'day')}: ${fmtNum(h)} h`}
                style={{ background: h ? `color-mix(in srgb, var(--ph-ink) ${Math.round(18 + 72 * Math.min(1, h / max))}%, transparent)` : 'var(--ph-card-2)',
                  color: h / max > 0.45 ? 'var(--ph-on-ink)' : 'var(--ph-ink)', boxShadow: over ? 'inset 0 0 0 2px var(--ph-red)' : undefined }}>{h ? fmtNum(h) : ''}</span>;
            }),
          ])}
        </div>
      </section>
      <section className="ph-card">
        <div className="ph-card-title">Hari bentrok & multi-task <span className="ph-muted" style={{ fontWeight: 500 }}>{special.length}</span></div>
        {special.length ? <div className="ph-list">{special.slice(0, 20).map(([d, x]) => (
          <div key={d} className="ph-row">
            <div className="ph-row-main"><strong>{fmtDate(d, 'day')} {d.slice(0, 4)}</strong><span className="ph-muted" style={{ fontSize: 12 }}>{[...x.projects].join(' / ')}</span></div>
            <span className="ph-num">{fmtH(x.hours)}</span>
            <Status value={x.hours > s.hours_per_day ? 'BENTROK' : 'Multi-task'} />
          </div>
        ))}</div> : <p className="ph-muted">Tidak ada.</p>}
      </section>
      <section className="ph-card">
        <div className="ph-card-title">Campuran proyek</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {mix.map(([p, h]) => <div key={p}><div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}><strong>{p}</strong><span className="ph-num">{fmtH(h)}</span></div><Bar value={total ? h / total : 0} /></div>)}
        </div>
      </section>
      <section className="ph-card">
        <div className="ph-card-title">Log jam tercatat <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>· {fmtNum(rows.length)} entri ({fmtH(total)})</span></div>
        {rows.length ? (
          <>
            <div className="ph-table-wrap">
              <table className="ph-table">
                <thead><tr><th>Tanggal</th><th>Proyek</th><th>Tipe</th><th className="r">Jam</th><th className="r">Progress</th><th>Catatan</th></tr></thead>
                <tbody>{(showAll ? rows : rows.slice(0, 12)).map(l => (
                  <tr key={l.row_no}>
                    <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(l.date)}</td>
                    <td>{l.project ?? '–'}</td>
                    <td>{l.work_type ?? '–'}</td>
                    <td className="r"><strong>{fmtNum(l.hours)} h</strong></td>
                    <td className="r">{l.done ? 'Selesai' : l.progress != null ? fmtPctF(l.progress) : '–'}</td>
                    <td className="ph-muted">{l.note ?? ''}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {rows.length > 12 && (
              <button type="button" className="ph-btn ph-btn-sm" style={{ marginTop: 10 }} onClick={() => setShowAll(v => !v)}>
                {showAll ? 'Ringkas (12 terbaru)' : `Tampilkan semua (${rows.length} entri)`}
              </button>
            )}
          </>
        ) : <p className="ph-muted">Belum ada log jam tercatat.</p>}
      </section>
    </Drawer>
  );
}
