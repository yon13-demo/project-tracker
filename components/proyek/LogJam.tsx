'use client';

// Log Jam (/proyek?tab=log): dedicated daily work-log hours explorer for management and PMs.
// Shows total logged hours, weekly trend, breakdown per project & PIC, daily grouped log cards,
// and a full searchable / sortable / exportable log table — using the live log rows from ph_explorer().
import { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import {
  fmtDate, fmtH, fmtNum, fmtPctF, summarizeLog, weeklyHours, weeksBack,
  type PhData, type PhLogEntry,
} from '@/lib/projectHours/explorer';
import { Avatars, Bar, Status } from './ui';
import { Sparkline } from './charts';
import { downloadXlsx } from './exportXlsx';

type ViewMode = 'daily' | 'table';
type FlagFilter = 'all' | 'bentrok' | 'multi' | 'progress';
type SortOrder = 'new' | 'old' | 'hours';

export function LogJamTab({ data, onOpenProject, onFilterPic }: {
  data: PhData;
  onOpenProject: (slot: number) => void;
  onFilterPic: (pic: string) => void;
}) {
  const [mode, setMode] = useState<ViewMode>('daily');
  const [flagFilter, setFlagFilter] = useState<FlagFilter>('all');
  const [order, setOrder] = useState<SortOrder>('new');
  const [query, setQuery] = useState('');

  const hpd = data.settings?.hours_per_day ?? 8;
  const weeks = useMemo(() => weeksBack(data.ref_date, 8), [data.ref_date]);
  const perWeek = useMemo(() => weeklyHours(data.log, weeks), [data.log, weeks]);
  const thisWeek = perWeek[perWeek.length - 1] ?? 0;
  const prevWeek = perWeek[perWeek.length - 2] ?? 0;

  const summary = useMemo(() => summarizeLog(data.log, hpd), [data.log, hpd]);
  const progressCount = useMemo(() => data.log.filter(l => l.done || l.progress != null).length, [data.log]);
  const projectSlotByName = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of data.projects) m.set(p.name.trim().toLowerCase(), p.slot);
    return m;
  }, [data.projects]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.log.filter(l => {
      if (flagFilter === 'bentrok' && l.flag !== 'BENTROK (overload)') return false;
      if (flagFilter === 'multi' && l.flag !== 'Multi-task') return false;
      if (flagFilter === 'progress' && !l.done && l.progress == null) return false;
      if (q && ![l.project, l.work_type, l.pic, l.note, l.flag, l.date].some(v => (v ?? '').toLowerCase().includes(q))) return false;
      return true;
    });
  }, [data.log, flagFilter, query]);

  const filteredSummary = useMemo(() => summarizeLog(filtered, hpd), [filtered, hpd]);
  const sortedRows = useMemo(() => {
    const r = [...filtered];
    if (order === 'hours') r.sort((a, b) => b.hours - a.hours || (b.date ?? '').localeCompare(a.date ?? ''));
    else r.sort((a, b) => (order === 'new' ? -1 : 1) * ((a.date ?? '').localeCompare(b.date ?? '') || a.row_no - b.row_no));
    return r;
  }, [filtered, order]);

  const dateSpan = summary.firstDate && summary.lastDate
    ? (summary.firstDate === summary.lastDate ? fmtDate(summary.lastDate) : `${fmtDate(summary.firstDate)} – ${fmtDate(summary.lastDate)}`)
    : 'belum ada log';

  return (
    <>
      <header className="ph-head">
        <div>
          <h1 className="ph-title">Log Jam</h1>
          <p className="ph-sub">
            {fmtNum(summary.entries)} entri · {fmtH(summary.totalHours)} tercatat · {fmtNum(summary.picCount)} PIC · {dateSpan}
          </p>
        </div>
        <div className="ph-head-actions">
          <button className="ph-btn" onClick={() => exportLogExcel(filtered, data.ref_date)} disabled={!filtered.length}>
            <Download size={15} />Export Excel{filtered.length !== data.log.length ? ` (${filtered.length})` : ''}
          </button>
        </div>
      </header>

      <div className="ph-grid ph-g4">
        <div className="ph-card ph-hero ph-kpi">
          <span className="ph-kpi-label">Total jam tercatat</span>
          <span className="ph-kpi-value">{fmtNum(summary.totalHours)} <small>h</small></span>
          <span className="ph-kpi-foot">{fmtNum(summary.entries)} entri dari {fmtNum(summary.workDays)} hari kerja</span>
        </div>
        <div className="ph-card ph-kpi">
          <span className="ph-kpi-label">Jam minggu ini</span>
          <span className="ph-kpi-value">{fmtNum(thisWeek)} <small>h</small></span>
          <span className="ph-kpi-foot" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
            minggu lalu {fmtH(prevWeek)}<Sparkline values={perWeek} />
          </span>
        </div>
        <div className="ph-card ph-kpi">
          <span className="ph-kpi-label">PIC aktif mencatat</span>
          <span className="ph-kpi-value">{fmtNum(summary.picCount)} <small>orang</small></span>
          <span className="ph-kpi-foot">rata-rata {summary.workDays ? fmtH(summary.totalHours / summary.workDays) : '0 h'} per hari kerja</span>
        </div>
        <div className="ph-card ph-kpi">
          <span className="ph-kpi-label">Entri bentrok</span>
          <span className="ph-kpi-value" style={summary.bentrokCount > 0 ? { color: 'var(--ph-red)' } : undefined}>{fmtNum(summary.bentrokCount)}</span>
          <span className="ph-kpi-foot">&gt; {fmtNum(hpd)} jam/hari · {fmtNum(summary.multiCount)} entri multi-task</span>
        </div>
      </div>

      {summary.entries > 0 && (
        <div className="ph-grid ph-g2" style={{ marginTop: 16 }}>
          <section className="ph-card">
            <div className="ph-card-title">
              Jam tercatat per proyek
              <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>{fmtNum(summary.byProject.length)} proyek</span>
            </div>
            <div className="ph-log-bars">
              {summary.byProject.map(item => {
                const slot = projectSlotByName.get(item.name.trim().toLowerCase());
                const max = summary.byProject[0]?.hours || 1;
                return (
                  <div key={item.name} className="ph-log-bar-row">
                    <div className="ph-log-bar-head">
                      {slot != null
                        ? <button type="button" className="ph-link-btn" onClick={() => onOpenProject(slot)}><strong>{item.name}</strong></button>
                        : <strong>{item.name}</strong>}
                      <span className="ph-num"><strong>{fmtH(item.hours)}</strong> <span className="ph-muted">({fmtPctF(item.share)} · {item.entries} entri)</span></span>
                    </div>
                    <Bar value={item.hours / max} label={`${item.name}: ${fmtH(item.hours)}`} />
                  </div>
                );
              })}
            </div>
          </section>

          <section className="ph-card">
            <div className="ph-card-title">
              Jam tercatat per PIC
              <span className="ph-muted" style={{ fontWeight: 500, fontSize: 13 }}>klik nama untuk memfilter</span>
            </div>
            <div className="ph-log-bars">
              {summary.byPic.map(item => {
                const max = summary.byPic[0]?.hours || 1;
                return (
                  <div key={item.name} className="ph-log-bar-row">
                    <div className="ph-log-bar-head">
                      <button type="button" className="ph-link-btn" onClick={() => item.name !== 'Tanpa PIC' && onFilterPic(item.name)}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <Avatars names={[item.name]} max={1} />
                        <strong>{item.name}</strong>
                      </button>
                      <span className="ph-num">
                        <strong>{fmtH(item.hours)}</strong>{' '}
                        <span className="ph-muted">({item.days} hr{item.bentrokDays > 0 ? <span style={{ color: 'var(--ph-red)', fontWeight: 600 }}> · {item.bentrokDays} bentrok</span> : ''})</span>
                      </span>
                    </div>
                    <Bar value={item.hours / max} tone={item.bentrokDays > 0 ? 'over' : undefined} label={`${item.name}: ${fmtH(item.hours)}`} />
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      <section className="ph-card" style={{ marginTop: 16 }}>
        <div className="ph-log-toolbar">
          <div className="ph-log-chips">
            <button className="ph-chip" aria-pressed={mode === 'daily'} onClick={() => setMode('daily')}>Per hari</button>
            <button className="ph-chip" aria-pressed={mode === 'table'} onClick={() => setMode('table')}>Tabel</button>
            <span className="ph-tab-sep" aria-hidden="true" />
            <button className="ph-chip" aria-pressed={flagFilter === 'all'} onClick={() => setFlagFilter('all')}>
              Semua <span className="ph-count">{data.log.length}</span>
            </button>
            <button className="ph-chip" aria-pressed={flagFilter === 'bentrok'} onClick={() => setFlagFilter(flagFilter === 'bentrok' ? 'all' : 'bentrok')}>
              Bentrok <span className="ph-count">{summary.bentrokCount}</span>
            </button>
            <button className="ph-chip" aria-pressed={flagFilter === 'multi'} onClick={() => setFlagFilter(flagFilter === 'multi' ? 'all' : 'multi')}>
              Multi-task <span className="ph-count">{summary.multiCount}</span>
            </button>
            <button className="ph-chip" aria-pressed={flagFilter === 'progress'} onClick={() => setFlagFilter(flagFilter === 'progress' ? 'all' : 'progress')}>
              Ada progress <span className="ph-count">{progressCount}</span>
            </button>
          </div>
          <div className="ph-log-tools">
            <label className="ph-search" style={{ height: 34 }}>
              <Search size={14} aria-hidden="true" />
              <input placeholder="Cari catatan, PIC, proyek…" value={query} onChange={e => setQuery(e.target.value)} aria-label="Cari log jam" style={{ width: 190 }} />
            </label>
            {mode === 'table' && (
              <select className="ph-select" value={order} onChange={e => setOrder(e.target.value as SortOrder)} aria-label="Urutkan log">
                <option value="new">Terbaru</option>
                <option value="old">Terlama</option>
                <option value="hours">Jam terbanyak</option>
              </select>
            )}
          </div>
        </div>

        {!filtered.length ? (
          <p className="ph-muted" style={{ padding: '20px 4px' }}>
            {data.log.length ? 'Tidak ada entri log jam yang cocok dengan filter ini.' : 'Belum ada log jam tercatat pada proyek yang aktif.'}
          </p>
        ) : mode === 'daily' ? (
          <div className="ph-log-days">
            {filteredSummary.byDate.map(day => (
              <div key={day.date} className="ph-log-day">
                <div className="ph-log-day-hd">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <strong>{fmtDate(day.date, 'day')} {day.date.slice(0, 4)}</strong>
                    <span className="ph-muted" style={{ fontSize: 13 }}>{day.entries.length} entri · {day.pics.join(', ')}</span>
                    {day.bentrok && <Status value="BENTROK" />}
                  </div>
                  <strong className="ph-num" style={{ fontSize: 15 }}>{fmtH(day.hours)}</strong>
                </div>
                <div className="ph-log-day-rows">
                  {day.entries.map(l => {
                    const slot = l.project ? projectSlotByName.get(l.project.trim().toLowerCase()) : undefined;
                    return (
                      <div key={l.row_no} className="ph-log-entry">
                        <div className="ph-log-entry-pic">
                          <Avatars names={[l.pic ?? '?']} max={1} />
                          <span>{l.pic ?? 'Tanpa PIC'}</span>
                        </div>
                        <div className="ph-log-entry-main">
                          <div>
                            {slot != null
                              ? <button type="button" className="ph-link-btn" onClick={() => onOpenProject(slot)}><strong>{l.project}</strong></button>
                              : <strong>{l.project ?? '–'}</strong>}
                            <span className="ph-muted"> · {l.work_type ?? '–'}</span>
                          </div>
                          {l.note && <div className="ph-muted" style={{ fontSize: 12, marginTop: 2 }}>{l.note}</div>}
                        </div>
                        <div className="ph-log-entry-meta">
                          {(l.done || l.progress != null) && (
                            <span className="ph-tag">{l.done ? 'Selesai' : fmtPctF(l.progress)}</span>
                          )}
                          {l.flag && l.flag !== 'OK'
                            ? <Status value={l.flag} label={l.flag === 'BENTROK (overload)' ? 'BENTROK' : l.flag} />
                            : <span className="ph-muted" style={{ fontSize: 12 }}>OK</span>}
                          <strong className="ph-num ph-log-entry-h">{fmtH(l.hours)}</strong>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="ph-table-wrap" style={{ maxHeight: '68vh' }}>
            <table className="ph-table">
              <thead>
                <tr><th>Tanggal</th><th>Proyek</th><th>Tipe</th><th>PIC</th><th className="r">Jam</th><th className="r">Progress</th><th>Flag</th><th>Catatan</th></tr>
              </thead>
              <tbody>
                {sortedRows.map(l => {
                  const slot = l.project ? projectSlotByName.get(l.project.trim().toLowerCase()) : undefined;
                  return (
                    <tr key={l.row_no}>
                      <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(l.date)}</td>
                      <td>{slot != null ? <button type="button" className="ph-link-btn" onClick={() => onOpenProject(slot)}><strong>{l.project}</strong></button> : (l.project ?? '–')}</td>
                      <td>{l.work_type ?? '–'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{l.pic ?? '–'}</td>
                      <td className="r"><strong>{fmtNum(l.hours)} h</strong></td>
                      <td className="r">{l.done ? 'Selesai' : l.progress != null ? fmtPctF(l.progress) : '–'}</td>
                      <td>{l.flag && l.flag !== 'OK' ? <Status value={l.flag} label={l.flag === 'BENTROK (overload)' ? 'BENTROK' : l.flag} /> : <span className="ph-muted">OK</span>}</td>
                      <td className="ph-muted">{l.note ?? ''}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="ph-tfoot-row">
                  <td colSpan={4}><strong>Total ({fmtNum(sortedRows.length)} entri)</strong></td>
                  <td className="r"><strong>{fmtH(filteredSummary.totalHours)}</strong></td>
                  <td colSpan={3} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function exportLogExcel(log: PhLogEntry[], refDate: string) {
  downloadXlsx(`log-jam-${refDate}.xlsx`, [{
    name: 'Log Jam',
    columns: [
      { header: 'Tanggal', key: 'date', width: 12 },
      { header: 'Proyek', key: 'project', width: 22 },
      { header: 'Tipe', key: 'work_type', width: 30 },
      { header: 'PIC', key: 'pic', width: 16 },
      { header: 'Jam', key: 'hours', width: 8 },
      { header: 'Progress', key: 'progress', width: 10 },
      { header: 'Selesai', key: 'done', width: 8 },
      { header: 'Flag', key: 'flag', width: 20 },
      { header: 'Catatan', key: 'note', width: 42 },
    ],
    rows: log as unknown as Record<string, unknown>[],
  }]);
}
