'use client';

// The S-curve of one project (GANTT_RESEARCH.md §8 #14, spec §13.4 step 2), under the Rencana Gantt when one project is
// chosen: cumulative hours per week.
//   Rencana     — the allocated hours spread over each type's working days, from the chart as it is now (unsaved moves too);
//   Nilai hasil — each type's allocated hours × its approved progress at that week's end (ph_curve, v21);
//   Tercatat    — the hours logged in Weave on the Automation types (ph_curve, v21).
// One axis (hours). Colours validated with the dataviz validator (blue/orange, light and dark); identity is never colour
// alone: a legend, direct labels at the line ends, a dashed plan line, and a table view.
import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { type PhDiscipline } from '@/lib/projectHours/discipline';
import { fmtDate } from '@/lib/projectHours/explorer';
import { plannedCurve, weekOf, weeksBetween } from '@/lib/projectHours/rencanaLoad';

type Item = { start: string; finish: string; alloc: number };
type Curve = { today: string; alloc: number; weeks: { week: string; logged: number; earned: number }[] };
type Props = { projectId: string; projectName: string; items: Item[]; wpw: number; holidays: Set<string>; today: string; division?: PhDiscipline };
const nf = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const MONTH = new Intl.DateTimeFormat('id-ID', { month: 'short', year: '2-digit' });
const SERIES = [
  { key: 'plan', label: 'Rencana', cls: 'plan' },
  { key: 'earned', label: 'Nilai hasil', cls: 'earn' },
  { key: 'logged', label: 'Tercatat', cls: 'log' },
] as const;

function niceMax(v: number) {
  if (v <= 0) return 10;
  const p = 10 ** Math.floor(Math.log10(v)), n = v / p;
  return ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(k => n <= k) ?? 10) * p;
}

export default function SCurve({ projectId, projectName, items, wpw, holidays, today, division = 'electrical_automation' }: Props) {
  const [curve, setCurve] = useState<Curve | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [table, setTable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(900);
  useEffect(() => {
    let off = false;
    setCurve(null); setErr(null);
    const args: Record<string, string> = { p_project: projectId };
    if (division !== 'electrical_automation') args.p_discipline = division;
    supabase.rpc('ph_curve', args).then(({ data, error }) => {
      if (off) return;
      if (error) setErr(/ph_curve|function/i.test(error.message) ? 'Kurva S perlu migration v21 di Supabase.' : error.message);
      else setCurve(data as Curve);
    });
    return () => { off = true; };
  }, [projectId, division]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(320, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const data = useMemo(() => {
    const dated = items.filter(i => i.start && i.finish);
    const starts = [...dated.map(i => i.start), ...(curve?.weeks.map(x => x.week) ?? [])].sort();
    const ends = [...dated.map(i => i.finish), today].sort();
    if (!starts.length) return null;
    const weeks = weeksBetween(starts[0], ends[ends.length - 1]);
    const plan = plannedCurve(dated, weeks, wpw, holidays);
    const by = new Map((curve?.weeks ?? []).map(x => [x.week, x]));
    const thisWeek = weekOf(today);
    let lastL = 0, lastE = 0;
    const rows = weeks.map((wk, i) => {
      const c = by.get(wk);
      if (c) { lastL = Number(c.logged); lastE = Number(c.earned); }
      const past = wk <= thisWeek;
      return { week: wk, plan: plan[i], logged: past && curve ? lastL : null, earned: past && curve ? lastE : null };
    });
    const alloc = dated.reduce((s, i) => s + i.alloc, 0);
    return { rows, alloc, now: rows.findIndex(r => r.week === thisWeek) };
  }, [items, curve, wpw, holidays, today]);

  if (err) return <div className="ph-sc"><p className="ph-note">{err}</p></div>;
  if (!data) return <div className="ph-sc"><p className="ph-muted">Belum ada tanggal plan atau jam tercatat untuk {projectName}.</p></div>;

  const H = 280, m = { l: 52, r: 112, t: 16, b: 30 };
  const iw = w - m.l - m.r, ih = H - m.t - m.b;
  const n = data.rows.length;
  const yMax = niceMax(Math.max(data.alloc, ...data.rows.map(r => Math.max(r.plan, r.logged ?? 0, r.earned ?? 0))));
  const x = (i: number) => m.l + (n <= 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (v: number) => m.t + ih - (v / yMax) * ih;
  const path = (k: 'plan' | 'logged' | 'earned') => data.rows.map((r, i) => (r[k] == null ? null : `${x(i).toFixed(1)},${y(r[k] as number).toFixed(1)}`))
    .filter(Boolean).map((p, i) => `${i ? 'L' : 'M'}${p}`).join('');
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => f * yMax);
  const months = data.rows.map((r, i) => ({ i, d: new Date(`${r.week}T00:00:00`) }))
    .filter((r, k, a) => k === 0 || r.d.getMonth() !== a[k - 1].d.getMonth());
  const step = Math.max(1, Math.ceil(months.length / Math.max(1, Math.floor(iw / 64))));
  const nowRow = data.now >= 0 ? data.rows[data.now] : null;
  const last = (k: 'plan' | 'logged' | 'earned') => { for (let i = n - 1; i >= 0; i--) if (data.rows[i][k] != null) return i; return -1; };
  // direct labels at the line ends, nudged apart so they never collide
  const ends = SERIES.map(s => { const k = s.key === 'plan' ? 'plan' : s.key; const i = last(k); return { s, i, v: i >= 0 ? (data.rows[i][k] as number) : 0 }; })
    .filter(e => e.i >= 0).sort((a, b) => y(a.v) - y(b.v));
  for (let k = 1; k < ends.length; k++) {
    const prev = y(ends[k - 1].v) + ((ends[k - 1] as { dy?: number }).dy ?? 0);
    const dy = Math.max(0, prev + 16 - y(ends[k].v));
    (ends[k] as { dy?: number }).dy = dy;
  }
  const spi = nowRow && nowRow.plan > 0 && nowRow.earned != null ? nowRow.earned / nowRow.plan : null;
  const cpi = nowRow && nowRow.logged && nowRow.earned != null ? nowRow.earned / nowRow.logged : null;
  const hv = hover != null ? data.rows[hover] : null;

  return (
    <div className="ph-sc">
      <div className="ph-sc-head">
        <div>
          <h3>Kurva S · {projectName}</h3>
          {nowRow && <p className="ph-sc-sum">
            Minggu ini: rencana <b>{nf.format(nowRow.plan)} j</b>, nilai hasil <b>{nf.format(nowRow.earned ?? 0)} j</b>, tercatat <b>{nf.format(nowRow.logged ?? 0)} j</b> dari {nf.format(data.alloc)} j alokasi.
            {spi != null && <> Progress {spi >= 0.95 ? 'sesuai' : 'di belakang'} rencana (SPI {nf1.format(spi)}){cpi != null && <>; tiap jam tercatat menghasilkan {nf1.format(cpi)} jam nilai (CPI)</>}.</>}
          </p>}
        </div>
        <span className="ph-rg-seg" role="group" aria-label="Tampilan kurva">
          <button className="ph-chip" aria-pressed={!table} onClick={() => setTable(false)}>Grafik</button>
          <button className="ph-chip" aria-pressed={table} onClick={() => setTable(true)}>Tabel</button>
        </span>
      </div>
      <div className="ph-sc-legend" aria-hidden={table}>
        {SERIES.map(s => <span key={s.key}><i className={`k ${s.cls}`} />{s.label}</span>)}
        <span className="ph-muted">Nilai hasil = jam alokasi × progress yang disetujui</span>
      </div>
      <div ref={box} className="ph-sc-plot" hidden={table}>
        <svg width={w} height={H} role="img" aria-label={`Kurva S ${projectName}: rencana, nilai hasil dan jam tercatat per minggu`}
          onMouseLeave={() => setHover(null)}
          onMouseMove={e => {
            const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
            const px = e.clientX - r.left;
            setHover(Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / iw) * (n - 1)))));
          }}>
          {ticks.map(t => <g key={t}><line className="grid" x1={m.l} x2={m.l + iw} y1={y(t)} y2={y(t)} />
            <text className="ax" x={m.l - 8} y={y(t)} textAnchor="end" dominantBaseline="middle">{nf.format(t)}</text></g>)}
          <line className="alloc" x1={m.l} x2={m.l + iw} y1={y(data.alloc)} y2={y(data.alloc)} />
          {months.filter((_, k) => k % step === 0).map(mo => <text key={mo.i} className="ax" x={x(mo.i)} y={H - 8} textAnchor="middle">{MONTH.format(mo.d)}</text>)}
          {nowRow && <g><line className="now" x1={x(data.now)} x2={x(data.now)} y1={m.t} y2={m.t + ih} />
            <text className="ax" x={x(data.now) + 4} y={m.t + 10}>hari ini</text></g>}
          <path className="ln plan" d={path('plan')} />
          <path className="ln earn" d={path('earned')} />
          <path className="ln log" d={path('logged')} />
          {ends.map(e => { const yy = y(e.v) + ((e as { dy?: number }).dy ?? 0);
            return <g key={e.s.key}><line className={`tick ${e.s.cls}`} x1={x(e.i) + 4} x2={x(e.i) + 12} y1={y(e.v)} y2={yy} />
              <text className="lbl" x={x(e.i) + 14} y={yy} dominantBaseline="middle"><tspan className="v">{nf.format(e.v)}</tspan> {e.s.label}</text></g>; })}
          {hv && hover != null && <g>
            <line className="cross" x1={x(hover)} x2={x(hover)} y1={m.t} y2={m.t + ih} />
            {(['plan', 'earned', 'logged'] as const).map(k => hv[k] == null ? null :
              <circle key={k} className={`dot ${k === 'plan' ? 'plan' : k === 'earned' ? 'earn' : 'log'}`} cx={x(hover)} cy={y(hv[k] as number)} r={4.5} />)}
          </g>}
          <rect x={m.l} y={m.t} width={iw} height={ih} fill="transparent" />
        </svg>
        {hv && hover != null && (
          <div className="ph-sc-tip" style={{ left: Math.min(w - 190, Math.max(0, x(hover) + 12)), top: 18 }}>
            <b>Minggu {fmtDate(hv.week)}</b>
            <span><i className="k plan" />Rencana <b>{nf.format(hv.plan)} j</b></span>
            {hv.earned != null && <span><i className="k earn" />Nilai hasil <b>{nf.format(hv.earned)} j</b></span>}
            {hv.logged != null && <span><i className="k log" />Tercatat <b>{nf.format(hv.logged)} j</b></span>}
          </div>
        )}
      </div>
      {table && (
        <div className="ph-sc-table">
          <table>
            <thead><tr><th>Minggu</th><th>Rencana</th><th>Nilai hasil</th><th>Tercatat</th></tr></thead>
            <tbody>{data.rows.map(r => <tr key={r.week} className={nowRow?.week === r.week ? 'now' : ''}><td>{fmtDate(r.week)}</td><td>{nf.format(r.plan)}</td>
              <td>{r.earned == null ? '–' : nf.format(r.earned)}</td><td>{r.logged == null ? '–' : nf.format(r.logged)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
