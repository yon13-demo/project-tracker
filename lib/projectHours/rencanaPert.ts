// PERT for one project (GANTT_RESEARCH.md §8 #19, owner 8 Dec: build it ourselves): the work types as boxes, the links as
// arrows, laid out left to right by how many links lead to them; the critical path from a forward and backward pass in
// working days (all four link types, with lag). Pure, so it is tested without the drawing.
export type PNode = { id: string; dur: number };
export type PEdge = { from: string; to: string; type: 'FS' | 'SS' | 'FF' | 'SF'; lag: number };
export type Cpm = {
  rank: Map<string, number>; es: Map<string, number>; ef: Map<string, number>; slack: Map<string, number>;
  critical: Set<string>; finish: number; cycle: boolean; linked: Set<string>;
};

export function cpm(nodes: PNode[], edges: PEdge[]): Cpm {
  const ids = new Set(nodes.map(n => n.id));
  const es0 = edges.filter(e => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const dur = new Map(nodes.map(n => [n.id, Math.max(0, n.dur)]));
  const preds = new Map(nodes.map(n => [n.id, [] as PEdge[]])), succs = new Map(nodes.map(n => [n.id, [] as PEdge[]]));
  for (const e of es0) { preds.get(e.to)!.push(e); succs.get(e.from)!.push(e); }
  // topological order (Kahn); a loop leaves nodes out
  const indeg = new Map(nodes.map(n => [n.id, preds.get(n.id)!.length]));
  const queue = nodes.filter(n => indeg.get(n.id) === 0).map(n => n.id), order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of succs.get(id)!) { indeg.set(e.to, indeg.get(e.to)! - 1); if (indeg.get(e.to) === 0) queue.push(e.to); }
  }
  const cycle = order.length < nodes.length;
  if (cycle) for (const n of nodes) if (!order.includes(n.id)) order.push(n.id);
  const rank = new Map<string, number>(), es = new Map<string, number>(), ef = new Map<string, number>();
  for (const id of order) {
    const d = dur.get(id)!;
    let r = 0, s = 0;
    for (const e of preds.get(id)!) {
      if (!es.has(e.from)) continue;
      r = Math.max(r, rank.get(e.from)! + 1);
      const pes = es.get(e.from)!, pef = ef.get(e.from)!;
      s = Math.max(s, e.type === 'FS' ? pef + e.lag : e.type === 'SS' ? pes + e.lag : e.type === 'FF' ? pef + e.lag - d : pes + e.lag - d);
    }
    rank.set(id, r); es.set(id, s); ef.set(id, s + d);
  }
  const finish = Math.max(0, ...[...ef.values()]);
  const lf = new Map<string, number>();
  for (const id of [...order].reverse()) {
    const d = dur.get(id)!;
    let f = finish;
    for (const e of succs.get(id)!) {
      if (!lf.has(e.to)) continue;
      const sd = dur.get(e.to)!, slf = lf.get(e.to)!, sls = slf - sd;
      f = Math.min(f, e.type === 'FS' ? sls - e.lag : e.type === 'SS' ? sls - e.lag + d : e.type === 'FF' ? slf - e.lag : slf - e.lag + d);
    }
    lf.set(id, f);
  }
  const slack = new Map(order.map(id => [id, lf.get(id)! - dur.get(id)! - es.get(id)!]));
  const linked = new Set(es0.flatMap(e => [e.from, e.to]));
  const critical = new Set(order.filter(id => linked.has(id) && slack.get(id)! <= 0));
  return { rank, es, ef, slack, critical, finish, cycle, linked };
}
