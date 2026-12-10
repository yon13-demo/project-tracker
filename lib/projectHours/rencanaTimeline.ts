// Timeline coordinate math and scale-bucket generation for the open-source Rencana Gantt.
// Pure UTC ISO-day arithmetic: every bar, marker, off-day band, and histogram bucket shares one pixel coordinate system.
import { addDays } from './explorer';

export type ZoomLevel = 'hari' | 'minggu' | 'bulan' | 'kuartal' | 'tahun';

export type ZoomSpec = {
  name: ZoomLevel;
  label: string;
  pxPerDay: number;
};

export const ZOOM_LEVELS: ZoomSpec[] = [
  { name: 'hari', label: 'Hari', pxPerDay: 56 },
  { name: 'minggu', label: 'Minggu', pxPerDay: 34 },
  { name: 'bulan', label: 'Bulan', pxPerDay: 10 },
  { name: 'kuartal', label: 'Kuartal', pxPerDay: 3.4 },
  { name: 'tahun', label: 'Tahun', pxPerDay: 1.05 },
];

export type ScaleCell = {
  key: string;
  label: string;
  start: string;     // inclusive ISO day
  end: string;       // exclusive ISO day
  left: number;
  width: number;
};

export type TimelineGeometry = {
  start: string;     // inclusive ISO day
  end: string;       // exclusive ISO day
  totalDays: number;
  pxPerDay: number;
  totalWidth: number;
  topCells: ScaleCell[];
  bottomCells: ScaleCell[];
};

const DAY_MS = 864e5;
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const MONTHS_FULL = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const DAYS_SHORT = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

export function dayIndex(fromIso: string, targetIso: string): number {
  return Math.round((Date.parse(`${targetIso.slice(0, 10)}T00:00:00Z`) - Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`)) / DAY_MS);
}

export function dateToX(originIso: string, targetIso: string, pxPerDay: number): number {
  return dayIndex(originIso, targetIso) * pxPerDay;
}

export function xToDate(originIso: string, x: number, pxPerDay: number): string {
  return addDays(originIso, Math.floor(x / pxPerDay));
}

export function xToNearestDate(originIso: string, x: number, pxPerDay: number): string {
  return addDays(originIso, Math.round(x / pxPerDay));
}

function isoWeekNumber(iso: string): number {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const y0 = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - y0) / DAY_MS + 1) / 7);
}

function mondayOf(iso: string): string {
  const wd = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return addDays(iso, -((wd + 6) % 7));
}

function nextMonth(iso: string): string {
  const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7));
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-01`;
}

function nextQuarter(iso: string): string {
  const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7));
  const qm = Math.floor((m - 1) / 3) * 3 + 4;
  return qm > 12 ? `${y + 1}-01-01` : `${y}-${String(qm).padStart(2, '0')}-01`;
}

function nextYear(iso: string): string {
  return `${Number(iso.slice(0, 4)) + 1}-01-01`;
}

function buildBuckets(
  start: string,
  end: string,
  unit: 'day' | 'week' | 'month' | 'quarter' | 'year',
  labelFn: (d: string) => string,
  pxPerDay: number,
): ScaleCell[] {
  const out: ScaleCell[] = [];
  let cur = start;
  let guard = 0;
  while (cur < end && guard++ < 4000) {
    let nxt: string;
    if (unit === 'day') nxt = addDays(cur, 1);
    else if (unit === 'week') nxt = addDays(mondayOf(cur), 7);
    else if (unit === 'month') nxt = nextMonth(cur);
    else if (unit === 'quarter') nxt = nextQuarter(cur);
    else nxt = nextYear(cur);
    if (nxt <= cur) nxt = addDays(cur, 1);
    const clipEnd = nxt > end ? end : nxt;
    const left = dateToX(start, cur, pxPerDay);
    const width = dateToX(start, clipEnd, pxPerDay) - left;
    out.push({ key: `${unit}:${cur}`, label: labelFn(cur), start: cur, end: clipEnd, left, width });
    cur = clipEnd;
  }
  return out;
}

export function buildTimeline(startIso: string, endIso: string, zoom: ZoomLevel): TimelineGeometry {
  const spec = ZOOM_LEVELS.find(z => z.name === zoom) ?? ZOOM_LEVELS[1];
  const pxPerDay = spec.pxPerDay;
  const totalDays = Math.max(1, dayIndex(startIso, endIso));
  const totalWidth = Math.max(1, Math.round(totalDays * pxPerDay));

  const dayFmt = (d: string) => {
    const dt = new Date(`${d}T00:00:00Z`);
    return `${DAYS_SHORT[dt.getUTCDay()]} ${dt.getUTCDate()}`;
  };
  const dayNum = (d: string) => String(Number(d.slice(8, 10)));
  const weekLbl = (d: string) => `mg ${isoWeekNumber(d)}`;
  const weekFull = (d: string) => `mg ${isoWeekNumber(d)}, ${MONTHS_SHORT[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
  const monthFull = (d: string) => `${MONTHS_FULL[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
  const monthShort = (d: string) => MONTHS_SHORT[Number(d.slice(5, 7)) - 1];
  const quarterLbl = (d: string) => `K${Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1}`;
  const yearLbl = (d: string) => d.slice(0, 4);

  let topCells: ScaleCell[];
  let bottomCells: ScaleCell[];
  if (zoom === 'hari') {
    topCells = buildBuckets(startIso, endIso, 'week', weekFull, pxPerDay);
    bottomCells = buildBuckets(startIso, endIso, 'day', dayFmt, pxPerDay);
  } else if (zoom === 'minggu') {
    topCells = buildBuckets(startIso, endIso, 'month', monthFull, pxPerDay);
    bottomCells = buildBuckets(startIso, endIso, 'day', dayNum, pxPerDay);
  } else if (zoom === 'bulan') {
    topCells = buildBuckets(startIso, endIso, 'month', monthFull, pxPerDay);
    bottomCells = buildBuckets(startIso, endIso, 'week', weekLbl, pxPerDay);
  } else if (zoom === 'kuartal') {
    topCells = buildBuckets(startIso, endIso, 'year', yearLbl, pxPerDay);
    bottomCells = buildBuckets(startIso, endIso, 'month', monthShort, pxPerDay);
  } else {
    topCells = buildBuckets(startIso, endIso, 'year', yearLbl, pxPerDay);
    bottomCells = buildBuckets(startIso, endIso, 'quarter', quarterLbl, pxPerDay);
  }

  return { start: startIso, end: endIso, totalDays, pxPerDay, totalWidth, topCells, bottomCells };
}
