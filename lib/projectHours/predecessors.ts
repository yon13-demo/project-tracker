// Workbook v24, MPP Mapping column P "Predecessors": links between the 8 work types of one project, written in
// MS Project's syntax with work type numbers instead of task IDs (PROJECT_HOURS_DASHBOARD.md §13.3).
//   "2"  "2FS"  "2FS+3d"  "3SS"  "4FF-1d"  "3SS;4FF-1d"  "2FS+4h" (hours → working days at Setup C4, rounded up)

export const LINK_TYPES = ['FS', 'SS', 'FF', 'SF'] as const;
export type PhLinkType = (typeof LINK_TYPES)[number];
// One link INTO a row: work type `from` of the same project is the predecessor.
export type PhTypeLink = { from: number; type: PhLinkType; lag_days: number };
export type PredecessorParse = { links: PhTypeLink[]; problems: string[] };

const ITEM = /^(\d+)\s*(FS|SS|FF|SF)?\s*(?:([+-])\s*(\d+(?:[.,]\d+)?)\s*(d|days?|hari|h|hrs?|jam)?)?$/i;
export const MAX_LAG_DAYS = 365;

// One cell of column P. `self` is the row's own work type (1–8). Bad items are reported and left out; good ones are kept.
export function parsePredecessors(raw: string | null | undefined, self: number, hoursPerDay: number): PredecessorParse {
  const links: PhTypeLink[] = [];
  const problems: string[] = [];
  const s = (raw ?? '').trim();
  if (!s) return { links, problems };
  for (const part of s.split(/[;,]/).map(x => x.trim()).filter(Boolean)) {
    const m = ITEM.exec(part);
    if (!m) { problems.push(`"${part}" tidak terbaca`); continue; }
    const from = Number(m[1]);
    if (from < 1 || from > 8) { problems.push(`"${part}": tipe ${from} di luar 1–8`); continue; }
    if (from === self) { problems.push(`"${part}": link ke dirinya sendiri`); continue; }
    if (links.some(l => l.from === from)) { problems.push(`"${part}": tipe ${from} sudah disebut`); continue; }
    let lag = 0;
    if (m[3]) {
      const amount = Number(m[4].replace(',', '.'));
      const inHours = /^(h|hrs?|jam)$/i.test(m[5] ?? '');
      const d = inHours ? amount / (hoursPerDay > 0 ? hoursPerDay : 8) : amount;
      lag = (m[3] === '-' ? -1 : 1) * Math.ceil(d - 1e-9);
      if (Math.abs(lag) > MAX_LAG_DAYS) { problems.push(`"${part}": jeda lebih dari ${MAX_LAG_DAYS} hari`); continue; }
    }
    links.push({ from, type: (m[2]?.toUpperCase() ?? 'FS') as PhLinkType, lag_days: lag === 0 ? 0 : lag });
  }
  return { links, problems };
}

// The work types of one project that sit in a loop (strongly connected components with more than one type).
// `rows` = for each work type, its incoming links.
export function findLoops(rows: { type: number; links: PhTypeLink[] }[]): number[][] {
  const next = new Map<number, number[]>();               // predecessor → successors
  for (const r of rows) for (const l of r.links) next.set(l.from, [...(next.get(l.from) ?? []), r.type]);
  const nodes = [...new Set(rows.flatMap(r => [r.type, ...r.links.map(l => l.from)]))].sort((a, b) => a - b);
  let i = 0;
  const index = new Map<number, number>(), low = new Map<number, number>(), on = new Set<number>(), stack: number[] = [];
  const loops: number[][] = [];
  const visit = (v: number) => {
    index.set(v, i); low.set(v, i); i++; stack.push(v); on.add(v);
    for (const w of next.get(v) ?? []) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); }
      else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) === index.get(v)) {
      const c: number[] = [];
      let w: number;
      do { w = stack.pop()!; on.delete(w); c.push(w); } while (w !== v);
      if (c.length > 1) loops.push(c.sort((a, b) => a - b));
    }
  };
  for (const v of nodes) if (!index.has(v)) visit(v);
  return loops.sort((a, b) => a[0] - b[0]);
}

// Links that close a loop are dropped (both ends in the same loop); the others stay.
export function dropLoopLinks<T extends { type: number; links: PhTypeLink[] }>(rows: T[]): { rows: T[]; loops: number[][] } {
  const loops = findLoops(rows);
  if (!loops.length) return { rows, loops };
  const loopOf = new Map<number, number>();
  loops.forEach((c, k) => c.forEach(t => loopOf.set(t, k)));
  return {
    rows: rows.map(r => ({ ...r, links: r.links.filter(l => !(loopOf.has(r.type) && loopOf.get(r.type) === loopOf.get(l.from))) })),
    loops,
  };
}

export const formatLink = (l: PhTypeLink) => `${l.from}${l.type}${l.lag_days > 0 ? `+${l.lag_days}d` : l.lag_days < 0 ? `${l.lag_days}d` : ''}`;
