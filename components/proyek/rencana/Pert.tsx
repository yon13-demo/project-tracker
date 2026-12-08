'use client';

// PERT of one project (GANTT_RESEARCH.md §8 #19, owner 8 Dec: "build it"): the work types as boxes, linked types left to
// right by how many links lead to them, the links as arrows; the critical path (no slack) drawn heavier. Durations are the
// types' working days (a split type counts only its parts); slack and the critical path come from our own pass over the
// links (lib/projectHours/rencanaPert.ts). Types without links are listed under the drawing. A double click opens the
// task editor, as on the Gantt.
import { useMemo } from 'react';
import { fmtDate } from '@/lib/projectHours/explorer';
import { cpm, type PEdge } from '@/lib/projectHours/rencanaPert';
import { workedDays } from '@/lib/projectHours/rencanaLoad';

type Node = { id: string; text: string; start: string; finish: string; segments?: { start: string; finish: string }[]; pic: string; kind?: string; planned: boolean };
type Link = { source: string | number; target: string | number; type: string | number; lag?: number };
type Props = { projectName: string; nodes: Node[]; links: Link[]; wpw: number; holidays: Set<string>; onOpen: (id: string) => void };
const TYPE: Record<string, PEdge['type']> = { 0: 'FS', 1: 'SS', 2: 'FF', 3: 'SF' };
const W = 200, H = 92, GX = 72, GY = 26, PAD = 16;

export default function Pert({ projectName, nodes, links, wpw, holidays, onOpen }: Props) {
  const m = useMemo(() => {
    const dur = new Map(nodes.map(n => [n.id, workedDays(n, wpw, holidays).length]));
    const edges: PEdge[] = links.map(l => ({ from: String(l.source), to: String(l.target), type: TYPE[String(l.type)] ?? 'FS', lag: Math.round(Number(l.lag) || 0) }));
    const r = cpm(nodes.map(n => ({ id: n.id, dur: dur.get(n.id) ?? 0 })), edges);
    const linked = nodes.filter(n => r.linked.has(n.id));
    // columns by rank; inside a column in plan order (start date)
    const cols = new Map<number, Node[]>();
    for (const n of [...linked].sort((a, b) => (a.start < b.start ? -1 : 1))) {
      const k = r.rank.get(n.id) ?? 0;
      cols.set(k, [...(cols.get(k) ?? []), n]);
    }
    const pos = new Map<string, { x: number; y: number }>();
    for (const [k, list] of cols) list.forEach((n, i) => pos.set(n.id, { x: PAD + k * (W + GX), y: PAD + i * (H + GY) }));
    const width = PAD * 2 + Math.max(1, cols.size) * (W + GX) - GX;
    const height = PAD * 2 + Math.max(1, ...[...cols.values()].map(l => l.length)) * (H + GY) - GY;
    return { r, dur, edges: edges.filter(e => pos.has(e.from) && pos.has(e.to)), pos, width, height, loose: nodes.filter(n => !r.linked.has(n.id)) };
  }, [nodes, links, wpw, holidays]);

  if (!m.edges.length) return (
    <div className="ph-pert"><p className="ph-note">{projectName} belum punya link antar tipe pekerjaan. PERT butuh link: impor XML MS Project yang punya predecessor,
      atau tarik link antar bar di Gantt lalu Simpan.</p></div>
  );
  const crit = (e: PEdge) => m.r.critical.has(e.from) && m.r.critical.has(e.to) && (m.r.slack.get(e.to) ?? 1) <= 0;
  return (
    <div className="ph-pert">
      <div className="ph-pert-head">
        <h3>PERT · {projectName}</h3>
        <p className="ph-muted">Jalur kritis {m.r.finish} hari kerja{m.r.cycle ? ' · ada link yang membentuk lingkaran' : ''}. Kotak tebal = kritis (slack 0): terlambat sehari di sana, proyek ikut terlambat. Klik dua kali untuk mengubah.</p>
      </div>
      <div className="ph-pert-scroll">
        <svg width={m.width} height={m.height} role="img" aria-label={`PERT ${projectName}: ${m.pos.size} tipe pekerjaan, ${m.edges.length} link`}>
          <defs>
            <marker id="ph-pert-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="arr" /></marker>
            <marker id="ph-pert-arrow-c" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="arr c" /></marker>
          </defs>
          {m.edges.map((e, i) => {
            const a = m.pos.get(e.from)!, b = m.pos.get(e.to)!;
            const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
            const c = crit(e);
            return <g key={i}>
              <path className={`edge${c ? ' c' : ''}`} d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 2},${y2}`} markerEnd={`url(#ph-pert-arrow${c ? '-c' : ''})`} />
              {(e.type !== 'FS' || e.lag !== 0) && <text className="elbl" x={mx} y={(y1 + y2) / 2 - 5} textAnchor="middle">{e.type}{e.lag ? `${e.lag > 0 ? '+' : ''}${e.lag}` : ''}</text>}
            </g>;
          })}
          {[...m.pos].map(([id, p]) => {
            const n = nodes.find(x => x.id === id)!, s = m.r.slack.get(id) ?? 0, c = m.r.critical.has(id);
            return (
              <g key={id} className={`node${c ? ' c' : ''}${n.kind === 'done' ? ' done' : ''}`} transform={`translate(${p.x} ${p.y})`} onDoubleClick={() => onOpen(id)}>
                <rect width={W} height={H} rx={12} />
                <text x={12} y={22} className="t">{n.text.length > 26 ? `${n.text.slice(0, 25)}…` : n.text}</text>
                <text x={12} y={41} className="m">{n.pic || 'belum ada PIC'}</text>
                <text x={12} y={60} className="m">{fmtDate(n.start)} – {fmtDate(n.finish)}</text>
                <text x={12} y={79} className="m"><tspan className="v">{m.dur.get(id)}</tspan> hari kerja · slack <tspan className={`v${s <= 0 ? ' z' : ''}`}>{Math.max(0, s)}</tspan></text>
              </g>
            );
          })}
        </svg>
      </div>
      {m.loose.length > 0 && <p className="ph-muted">Tanpa link: {m.loose.map(n => n.text).join(', ')}.</p>}
    </div>
  );
}
