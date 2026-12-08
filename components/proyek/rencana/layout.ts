// Layouts of the Rencana Gantt (DHTMLX layout config). Two optional parts, each with its own toggle:
//   - the pinned hours panel right of the timeline (batch 1, #9: Alokasi · Tercatat · Sisa · %);
//   - the person load panel under the chart (batch 2, #10: one row per Automation person, a histogram of planned hours
//     per day against hours/day, red where it is over), as DHTMLX's enterprise demo.
// The top and bottom grids share their width (group "grids") and both timelines the horizontal scrollbar, so a day
// sits at the same x in both. A layout whose shape changes re-initialises the same chart (the wrapper does that).
import { hoursCells } from '@/lib/projectHours/rencanaView';

type HRow = { $group_id?: string; $virtual?: boolean; alloc?: number; actual?: number };
const nfH = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1 });
const hcell = (t: HRow) => (t.$group_id || t.$virtual ? null : hoursCells(t.alloc, t.actual));
export const HOURS_COLUMNS = [
  { name: 'h_alloc', label: 'Alokasi', align: 'right', width: 72, template: (t: HRow) => { const c = hcell(t); return c ? nfH.format(c.alloc) : ''; } },
  { name: 'h_actual', label: 'Tercatat', align: 'right', width: 74, template: (t: HRow) => { const c = hcell(t); return c ? `<span class="${c.over ? 'ph-rg-neg' : ''}">${nfH.format(c.actual)}</span>` : ''; } },
  { name: 'h_left', label: 'Sisa', align: 'right', width: 64, template: (t: HRow) => { const c = hcell(t); return c ? nfH.format(c.left) : ''; } },
  { name: 'h_pct', label: '%', align: 'right', width: 60, template: (t: HRow) => { const c = hcell(t); return c && c.pct != null ? `<span class="${c.over ? 'ph-rg-neg' : ''}">${Math.round(c.pct * 100)}%</span>` : ''; } },
];

export function buildLayout(o: { hours: boolean; load: boolean; resColumns: unknown[] }) {
  const top = {
    ...(o.load ? { gravity: 2 } : {}),
    cols: [
      { view: 'grid', scrollX: 'scrollHor', scrollY: 'scrollVer', ...(o.load ? { group: 'grids' } : {}) },
      { resizer: true, width: 1 },
      { view: 'timeline', scrollX: 'scrollHor', scrollY: 'scrollVer' },
      ...(o.hours ? [{ resizer: true, width: 1 }, { view: 'grid', id: 'hoursGrid', bind: 'task', width: 300, scrollY: 'scrollVer', config: { columns: HOURS_COLUMNS } }] : []),
      { view: 'scrollbar', id: 'scrollVer', ...(o.load ? { group: 'vertical' } : {}) },
    ],
  };
  const load = o.load ? [
    { resizer: true, width: 1, next: 'res_panel' },
    { gravity: 1, id: 'res_panel', config: { columns: o.resColumns, row_height: 46, scale_height: 30 },
      cols: [
        { view: 'resourceGrid', group: 'grids', scrollY: 'resVer' },
        { resizer: true, width: 1 },
        { view: 'resourceHistogram', capacity: 16, scrollX: 'scrollHor', scrollY: 'resVer' },
        // the hours panel's width, so both timelines end at the same x
        ...(o.hours ? [{ resizer: true, width: 1 }, { html: '', width: 300 }] : []),
        { view: 'scrollbar', id: 'resVer', group: 'vertical' },
      ] },
  ] : [];
  return { css: 'gantt_container', rows: [top, ...load, { view: 'scrollbar', id: 'scrollHor', height: 20 }] };
}
