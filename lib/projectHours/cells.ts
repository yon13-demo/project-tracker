// Reading cells of the Project Hour Tracker workbook the way Excel shows them.
// exceljs hands back formulas, rich text and hyperlinks as objects, and dates as UTC-midnight Dates.
import type { Cell, CellValue } from 'exceljs';

export type Plain = string | number | boolean | Date | null;

// A cell as Excel shows it. exceljs leaves `result` out of a formula's value when the cached result is 0
// (a falsy check), but the cell model keeps it — so formulas are read from the model.
export function cellPlain(c: Cell | undefined): Plain {
  if (!c) return null;
  const v = c.value as CellValue;
  if (v && typeof v === 'object' && ('formula' in v || 'sharedFormula' in v)) {
    return plain(((c.model as { result?: unknown }).result ?? null) as CellValue);
  }
  return plain(v);
}

// The value a person sees in the cell: a formula's cached result, rich text joined, an Excel error as null.
export function plain(v: CellValue | undefined): Plain {
  if (v == null) return null;
  if (v instanceof Date || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'object') {
    const o = v as unknown as Record<string, unknown>;
    if ('error' in o) return null;
    if ('formula' in o || 'sharedFormula' in o) return plain((o.result ?? null) as CellValue);
    if ('richText' in o && Array.isArray(o.richText)) return (o.richText as { text?: string }[]).map(r => r.text ?? '').join('');
    if ('text' in o) return String(o.text ?? '');
  }
  return null;
}

// Trimmed text, or null for an empty cell.
export function text(v: Plain): string | null {
  if (v == null) return null;
  if (v instanceof Date) return toIsoDate(v) ?? null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

// A number; text such as "8", "7,5" or "50%" is read too. null = empty, undefined = not a number.
export function num(v: Plain): number | null | undefined {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (s === '') return null;
  const pct = s.match(/^(-?\d+(?:[.,]\d+)?)\s*%$/);
  if (pct) return Number(pct[1].replace(',', '.')) / 100;
  if (/^-?\d+(?:[.,]\d+)?$/.test(s)) return Number(s.replace(',', '.'));
  return undefined;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, peb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7,
  agu: 8, agt: 8, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, nop: 11, des: 12, dec: 12,
};
const WEEKDAY = /^(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday|sen|sel|rab|kam|jum|sab|min|senin|selasa|rabu|kamis|jumat|sabtu|minggu)\.?,?\s+/i;
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);

function iso(y: number, m: number, d: number): string | undefined {
  if (y < 100) y += 2000;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return undefined;
  return t.toISOString().slice(0, 10);
}

// 'YYYY-MM-DD'. null = empty cell, undefined = something that cannot be read as a date.
// Text is read day-first (Indonesian), month-first only when the first number cannot be a month.
export function toIsoDate(v: Plain): string | null | undefined {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString().slice(0, 10);
  if (typeof v === 'number') {
    if (!(v >= 20000 && v < 80000)) return undefined;       // 1954 .. 2119: anything else is not a date
    return new Date(EXCEL_EPOCH + Math.floor(v) * 86_400_000).toISOString().slice(0, 10);
  }
  if (typeof v !== 'string') return undefined;
  const s = v.trim().replace(WEEKDAY, '');
  if (s === '') return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?!\d)/);
  if (m) {
    const a = +m[1], b = +m[2];
    return a <= 12 && b > 12 ? iso(+m[3], a, b) : iso(+m[3], b, a);
  }
  m = s.match(/^(\d{1,2})[\s.-]+([A-Za-z]+)\.?[\s.,-]+(\d{2}|\d{4})(?!\d)/);
  if (m) {
    const month = MONTHS[m[2].slice(0, 3).toLowerCase()];
    return month ? iso(+m[3], month, +m[1]) : undefined;
  }
  m = s.match(/^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?!\d)/);
  if (m) {
    const month = MONTHS[m[1].slice(0, 3).toLowerCase()];
    return month ? iso(+m[3], month, +m[2]) : undefined;
  }
  return undefined;
}
