'use client';

import { DAY_HOURS, type TaskRow, type TaskStatus } from '@/lib/hoursStats';
import { shortDay } from '@/lib/dashboard';

const fmt = (n: number) => String(Math.round(n * 10) / 10);
const STATUS_ICON: Record<TaskStatus, string> = { done: '✓', running: '▸', not_started: '–' };

// "Per proyek" → per work type: hours, man-days, who, first–last day, approved progress and status
// (the Automation workbook's project sheet, from Weave's own logs).
export function ProjectTaskHours({ t, rows, unassigned }: { t: any; rows: TaskRow[]; unassigned: number }) {
  if (!rows.length) return null;
  const statusLabel: Record<TaskStatus, string> = { done: t.statusDone, running: t.statusRunning, not_started: t.statusNotStarted };
  return (
    <div className="ttask">
      <div className="insights-sub insights-gap">
        <strong>{t.perWorkType}</strong>
        {unassigned > 0 && <span title={t.unassignedHoursTitle}>{t.unassignedHours.replace('{h}', fmt(unassigned))}</span>}
      </div>
      <div className="ttask-scroll">
        <table className="ttask-table">
          <thead>
            <tr>
              <th>{t.colType}</th><th className="num">{t.hoursUnit}</th><th className="num" title={t.manDayTitle.replace('{h}', String(DAY_HOURS))}>{t.manDay}</th>
              <th>{t.colPic}</th><th>{t.colPeriod}</th><th>{t.progress}</th><th>{t.colStatus}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => {
              const pct = Math.round(r.progress * 100);
              const names = r.people.map(p => p.name.split(/\s+/)[0]);
              return (
                <tr key={r.task.id} className={r.hours ? '' : 'idle'}>
                  <td className="ttask-name">{r.task.name}{r.task.archived_at ? <span className="hbar-sub"> ({t.archived})</span> : null}</td>
                  <td className="num c-hours" data-unit={r.hours ? t.hoursUnit : undefined}>{r.hours ? fmt(r.hours) : '–'}</td>
                  <td className="num c-md" data-unit={r.hours ? t.manDay : undefined}>{r.hours ? fmt(r.manDays) : '–'}</td>
                  <td className="c-pic" title={r.people.map(p => `${p.name}: ${fmt(p.hours)} ${t.hoursUnit}`).join('\n')}>
                    {names.length ? <>{names.slice(0, 2).join(', ')}{names.length > 2 && <span className="hbar-sub"> +{names.length - 2}</span>}</> : '–'}
                  </td>
                  <td className="ttask-dates">{r.first ? (r.first === r.last ? shortDay(r.first) : `${shortDay(r.first)} – ${shortDay(r.last!)}`) : '–'}</td>
                  <td className="c-prog">
                    <span className="ttask-progress" role="img" aria-label={`${t.progress} ${pct}%`}>
                      <span className="ttask-progress-track"><i style={{ width: `${pct}%` }} /></span>{pct}%
                    </span>
                  </td>
                  <td className="c-status"><span className={`ttask-status ${r.status}`}><span aria-hidden>{STATUS_ICON[r.status]}</span> {statusLabel[r.status]}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
