'use client';

// Ketersediaan (GANTT_RESEARCH.md §8 #15 step 2; owner 8 Dec: a view of its own, not on the main chart). Six weeks of the
// Automation team: per person per day the hours planned (red over hours/day), the days they are off (Log Harian leave,
// approved leave from attendance, ph_leave — v22), holidays and weekends. A day off with work planned on it is marked:
// that is what a planner has to move. Visibility (ph_availability): planners and admins see names; other viewers only
// how many are off per day. Nobody sees the kind of leave.
import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { type PhDiscipline } from '@/lib/projectHours/discipline';
import { fmtDate } from '@/lib/projectHours/explorer';
import { cellLoad, isWorkday, weekOf, type Loads } from '@/lib/projectHours/rencanaLoad';

type Avail = { level: 'names'; people: { id: string; days: { day: string; half: boolean }[] }[] } | { level: 'counts'; counts: { day: string; n: number }[] };
type Props = { members: { id: string; name: string }[]; colorOf: Map<string, string>; loads: Loads; hpd: number; wpw: number; holidays: Set<string>;
  today: string; labelOf: (id: string) => string; division?: PhDiscipline };
const WEEKS = 6;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const nf = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
const DOW = ['S', 'S', 'R', 'K', 'J', 'S', 'M'];   // Senin … Minggu
const initials = (s: string) => s.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('');

export default function Availability({ members, colorOf, loads, hpd, wpw, holidays, today, labelOf, division = 'electrical_automation' }: Props) {
  const [offset, setOffset] = useState(0);
  const from = addDays(weekOf(today), offset * 7 * WEEKS), to = addDays(from, WEEKS * 7 - 1);
  const days = useMemo(() => Array.from({ length: WEEKS * 7 }, (_, i) => addDays(from, i)), [from]);
  const [av, setAv] = useState<Avail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let off = false;
    setErr(null);
    const args: Record<string, string> = { p_from: from, p_to: to };
    if (division !== 'electrical_automation') args.p_discipline = division;
    supabase.rpc('ph_availability', args).then(({ data, error }) => {
      if (off) return;
      if (error) { setAv(null); setErr(/ph_availability|function/i.test(error.message) ? 'Ketersediaan perlu migration v22 di Supabase.' : error.message); }
      else setAv(data as Avail);
    });
    return () => { off = true; };
  }, [from, to, division]);

  const offOf = useMemo(() => {
    const m = new Map<string, Map<string, boolean>>();
    if (av?.level === 'names') for (const p of av.people) m.set(p.id, new Map(p.days.map(d => [d.day, d.half])));
    return m;
  }, [av]);
  const clashes = useMemo(() => {
    let n = 0;
    for (const [pid, m] of offOf) for (const [d] of m) if ((loads.get(pid)?.get(d)?.hours ?? 0) > 0 && d >= today) n++;
    return n;
  }, [offOf, loads, today]);
  const weeks = Array.from({ length: WEEKS }, (_, w) => days.slice(w * 7, w * 7 + 7));

  return (
    <div className="ph-av-view">
      <div className="ph-av-head">
        <div>
          <h3>Ketersediaan tim Automation</h3>
          <p className="ph-muted">
            {fmtDate(from)} – {fmtDate(to)}.{' '}
            {av?.level === 'names' ? <>{offOf.size} orang punya hari tidak tersedia{clashes ? <> · <b className="ph-rg-late">{clashes} hari bentrok dengan rencana</b></> : ''}. Jenis cuti tidak ditampilkan.</>
              : av?.level === 'counts' ? 'Jumlah orang yang tidak tersedia per hari. Nama hanya terlihat oleh planner dan admin.' : ''}
          </p>
        </div>
        <span className="ph-rg-seg">
          <button className="ph-iconbtn" aria-label="Enam minggu sebelumnya" onClick={() => setOffset(o => o - 1)}><ChevronLeft size={15} /></button>
          <button className="ph-chip" disabled={offset === 0} onClick={() => setOffset(0)}>Minggu ini</button>
          <button className="ph-iconbtn" aria-label="Enam minggu berikutnya" onClick={() => setOffset(o => o + 1)}><ChevronRight size={15} /></button>
        </span>
      </div>
      {err && <p className="ph-note">{err}</p>}
      <div className="ph-av-scroll">
        <table className="ph-av-grid">
          <thead>
            <tr><th rowSpan={2} className="who">Orang</th>
              {weeks.map(w => <th key={w[0]} colSpan={7} className="wk">{fmtDate(w[0])}</th>)}</tr>
            <tr>{days.map((d, i) => <th key={d} className={`d${isWorkday(d, wpw, holidays) ? '' : ' off'}${d === today ? ' today' : ''}`}>
              {DOW[i % 7]}<small>{Number(d.slice(8))}</small></th>)}</tr>
          </thead>
          <tbody>
            {av?.level === 'counts' ? (
              <tr><th className="who">Tidak tersedia</th>
                {days.map(d => { const n = av.counts.find(c => c.day === d)?.n ?? 0;
                  return <td key={d} className={`${isWorkday(d, wpw, holidays) ? '' : 'off'}${n ? ' away' : ''}`}>{n || ''}</td>; })}</tr>
            ) : members.map(m => (
              <tr key={m.id}>
                <th className="who"><span className="ph-av" style={{ background: colorOf.get(m.id) ?? '#64748b' }}>{initials(m.name)}</span>{m.name}</th>
                {days.map(d => {
                  const work = isWorkday(d, wpw, holidays), half = offOf.get(m.id)?.get(d), away = half !== undefined;
                  const c = cellLoad(loads, m.id, d, addDays(d, 1));
                  const clash = away && c.hours > 0;
                  const title = [fmtDate(d), holidays.has(d) ? 'hari libur' : !work ? 'akhir pekan' : '', away ? `tidak tersedia${half ? ' (setengah hari)' : ''}` : '',
                    c.hours ? `rencana ${nf.format(c.hours)} j: ${c.items.map(i => labelOf(i.id)).join(', ')}` : ''].filter(Boolean).join(' · ');
                  return <td key={d} title={title} className={`${work ? '' : 'off'}${holidays.has(d) ? ' hol' : ''}${away ? ' away' : ''}${clash ? ' clash' : ''}${c.hours > hpd + 1e-9 ? ' over' : ''}`}>
                    {away ? (half ? '½' : 'C') : c.hours ? nf.format(c.hours) : ''}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="ph-rg-legend">
        <span><i className="ph-av-key away" />C = tidak tersedia (½ = setengah hari)</span>
        <span><i className="ph-av-key clash" />tidak tersedia tapi ada rencana</span>
        <span><i className="ph-av-key over" />rencana lebih dari {nf.format(hpd)} j</span>
        <span><i className="ph-av-key hol" />libur / akhir pekan</span>
        <span className="ph-muted">Angka = jam rencana hari itu (dari plan Weave dan PIC-nya).</span>
      </div>
    </div>
  );
}
