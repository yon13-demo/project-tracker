// The selection shared by the pages of /proyek (owner 8 Dec: one selection, the same everywhere): the projects (slots),
// work types (slots), PICs (names) and period chosen on one page are there on the next. Kept in this browser only
// (localStorage); every read and write may fail (private window, blocked storage) and then nothing is kept.
export type Scope = { project: number[]; type: number[]; pic: string[]; from: string; to: string };
const KEY = 'ph-scope';

export function readScope(): Scope | null {
  try {
    const v = JSON.parse(window.localStorage.getItem(KEY) ?? 'null');
    if (!v || typeof v !== 'object') return null;
    const nums = (x: unknown) => (Array.isArray(x) ? x.map(Number).filter(Number.isInteger) : []);
    const strs = (x: unknown) => (Array.isArray(x) ? x.map(String) : []);
    const day = (x: unknown) => (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : '');
    return { project: nums(v.project), type: nums(v.type), pic: strs(v.pic), from: day(v.from), to: day(v.to) };
  } catch { return null; }
}

export function writeScope(s: Scope) {
  try { window.localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* not kept: fine */ }
}
