// View helpers of the Rencana Gantt (REWORK-PLAN / GANTT_RESEARCH.md §8, batch 1): search and PIC filter, zoom to fit,
// the progress line's bend and the pinned hours panel. Pure, so they are tested without the chart.

type FilterRow = { id: string | number; parent: string | number; type: string; text: string; project: string; pic: string; assigned?: string[] };

// Which rows to show for a search text and a PIC (profile id, or 'none' = nobody planned). null = no filter.
// A work type matches on its own text, its project or its PIC (planned names, else the last Weave log name); a project row
// matching the search shows with all its types; a project row stays whenever one of its types shows.
export function shownIds(rows: FilterRow[], q: string, pic: string, nameOf: Map<string, string>): Set<string> | null {
  const k = q.trim().toLowerCase();
  if (!k && !pic) return null;
  const has = (s: string) => s.toLowerCase().includes(k);
  const projHit = new Set(rows.filter(r => r.type === 'project' && k && has(r.text)).map(r => String(r.id)));
  const out = new Set<string>();
  for (const r of rows) {
    if (r.type === 'project') continue;
    const names = (r.assigned ?? []).map(id => nameOf.get(id) ?? '').join(' ');
    const textOk = !k || projHit.has(String(r.parent)) || has(r.text) || has(r.project) || has(names) || has(r.pic);
    const picOk = !pic || (pic === 'none' ? !(r.assigned ?? []).length : (r.assigned ?? []).includes(pic));
    if (textOk && picOk) { out.add(String(r.id)); if (r.parent) out.add(String(r.parent)); }
  }
  return out;
}

// Zoom levels from fine to coarse, with about how many pixels one day takes (their min column widths).
export const FIT_LEVELS = [
  { name: 'hari', pxPerDay: 56 }, { name: 'minggu', pxPerDay: 34 }, { name: 'bulan', pxPerDay: 10 },
  { name: 'kuartal', pxPerDay: 3 }, { name: 'tahun', pxPerDay: 0.9 },
] as const;
export function fitLevel(start: string, end: string, widthPx: number): (typeof FIT_LEVELS)[number]['name'] {
  const days = Math.max(1, (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 864e5 + 1);
  return (FIT_LEVELS.find(l => days * l.pxPerDay <= widthPx) ?? FIT_LEVELS[FIT_LEVELS.length - 1]).name;
}

// The date a bar's progress has reached (start + progress × length): the progress line bends to it. None for a bar that
// has not started, is done, or has no dates; the line stays on today there.
export function progressDate(start: Date | null, end: Date | null, progress: number, today: Date): Date | null {
  if (!start || !end || +start > +today || progress >= 1) return null;
  return new Date(+start + (+end - +start) * Math.max(0, progress));
}

// Allocated, logged, left and the share used, for the pinned hours panel ("splitter panels").
export function hoursCells(alloc: number | undefined, actual: number | undefined) {
  if (alloc == null && actual == null) return null;
  const a = Number(alloc ?? 0), h = Number(actual ?? 0);
  return { alloc: a, actual: h, left: Math.max(0, a - h), pct: a > 0 ? h / a : null, over: a > 0 && h > a };
}
