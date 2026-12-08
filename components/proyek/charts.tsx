'use client';

// Small SVG charts in the Project Hours look: monochrome, solid = actual, dashed = earned / plan.
import { fmtNum } from '@/lib/projectHours/explorer';

type Series = { label: string; values: number[]; style: 'solid' | 'dashed' };

export function LineChart({ labels, series, height = 200, unit = 'h' }: { labels: string[]; series: Series[]; height?: number; unit?: string }) {
  const W = 640, H = height, L = 36, R = 10, T = 12, B = 24;
  const max = Math.max(1, ...series.flatMap(s => s.values)) * 1.1;
  const x = (i: number) => L + (labels.length <= 1 ? 0 : (i * (W - L - R)) / (labels.length - 1));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, max / 2, max].map(v => Math.round(v));
  return (
    <figure style={{ margin: 0 }}>
      <svg className="ph-svgchart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img"
        aria-label={series.map(s => `${s.label}: ${s.values.map(fmtNum).join(', ')} ${unit}`).join('. ')}>
        {ticks.map(t => <g key={t}><line className="grid" x1={L} x2={W - R} y1={y(t)} y2={y(t)} /><text x={L - 6} y={y(t) + 4} textAnchor="end">{fmtNum(t)}</text></g>)}
        {labels.map((l, i) => (i % Math.ceil(labels.length / 8) === 0 || i === labels.length - 1) && <text key={i} x={x(i)} y={H - 6} textAnchor={i === labels.length - 1 ? 'end' : i === 0 ? 'start' : 'middle'}>{l}</text>)}
        {series.map(s => <polyline key={s.label} className={s.style} points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} />)}
        {series.map(s => s.values.length > 0 && <circle key={s.label} cx={x(s.values.length - 1)} cy={y(s.values[s.values.length - 1])} r={3.5} fill="var(--ph-ink)" />)}
      </svg>
      <figcaption className="ph-legend">
        {series.map(s => <span key={s.label}><svg width="22" height="8" style={{ marginRight: 6 }}><line x1="0" x2="22" y1="4" y2="4" stroke="var(--ph-ink)" strokeWidth="2" strokeDasharray={s.style === 'dashed' ? '5 4' : undefined} /></svg>{s.label}</span>)}
      </figcaption>
    </figure>
  );
}

export function Bars({ labels, values, height = 160, highlight }: { labels: string[]; values: number[]; height?: number; highlight?: number }) {
  const W = 640, H = height, L = 36, R = 10, T = 10, B = 24;
  const max = Math.max(1, ...values) * 1.1;
  const bw = (W - L - R) / Math.max(1, values.length);
  return (
    <svg className="ph-svgchart" viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={labels.map((l, i) => `${l}: ${fmtNum(values[i])}`).join(', ')}>
      {[0, max / 2, max].map(t => <g key={t}><line className="grid" x1={L} x2={W - R} y1={T + (H - T - B) * (1 - t / max)} y2={T + (H - T - B) * (1 - t / max)} /><text x={L - 6} y={T + (H - T - B) * (1 - t / max) + 4} textAnchor="end">{fmtNum(Math.round(t))}</text></g>)}
      {values.map((v, i) => {
        const h = ((H - T - B) * v) / max;
        return <g key={i}>
          <rect className="barfill" x={L + i * bw + bw * 0.18} y={H - B - h} width={bw * 0.64} height={Math.max(0, h)} rx={4} opacity={highlight === undefined || highlight === i ? 1 : 0.35} />
          {(i % Math.ceil(values.length / 8) === 0 || i === values.length - 1) && <text x={L + i * bw + bw / 2} y={H - 6} textAnchor="middle">{labels[i]}</text>}
        </g>;
      })}
    </svg>
  );
}

export function Sparkline({ values, width = 120, height = 34 }: { values: number[]; width?: number; height?: number }) {
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => `${(i * width) / Math.max(1, values.length - 1)},${height - 3 - ((height - 6) * v) / max}`).join(' ');
  return <svg width={width} height={height} aria-hidden="true"><polyline points={pts} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" /></svg>;
}
