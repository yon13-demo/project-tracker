// TEST UTILITY ONLY: builds a small Project Hour Tracker workbook in memory, with the same sheet names and cell
// positions as workbook v23, then writes and re-reads it so cells come back exactly as exceljs reads a real file.
import ExcelJS from 'exceljs';

type Cell = string | number | Date | null | undefined;
export type LogLine = [Cell, Cell, Cell, Cell, Cell?, Cell?, Cell?, Cell?]; // Tanggal, Project, Tipe, PIC, Jam, Progress, Selesai?, Catatan
export type MppLine = [Cell, Cell, Cell, Cell, Cell, Cell];               // Unique ID, WBS, Name, Start, Finish, % Complete

export type WorkbookSpec = {
  settings?: Partial<Record<'C4' | 'C5' | 'C6' | 'C7' | 'C9' | 'C61' | 'C62' | 'C63' | 'C64' | 'C65' | 'C67' | 'C68' | 'C69' | 'C70', Cell>>;
  checkRefDate?: Date;                          // Setup C8's cached result
  types?: string[];                             // C38:C45
  pics?: string[];                              // C47:C58
  projects?: { name: string; alloc?: number[]; remarks?: (string | null)[]; note?: string }[]; // slots 1.., rest "Project N"
  log?: LogLine[];                              // from row 6
  logStartRow?: number;
  mpp?: { exportDate?: Cell; tasks: MppLine[] };
  map?: { project: number; type: number; rule?: string; uids?: (number | null)[]; manual?: [Cell, Cell]; predecessors?: Cell }[];
  v24?: boolean;                                // MPP Mapping P4 "Predecessors" (column P is read only then)
  ringkasan?: Record<number, Partial<Record<'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M' | 'N' | 'O' | 'P' | 'Q' | 'R', Cell>>>; // by slot, cached results
  omitSheets?: string[];
};

export const DEFAULT_TYPES = ['Panel Arrangement & Wiring Diagram', 'IO List & Load List', 'Item List & Automation Configuration',
  'Function Analysis', 'PLC Programming', 'HMI Programming', 'FAT', 'Test and Commissioning'];

const COLS = 'DEFGHIJK';

export async function buildWorkbook(spec: WorkbookSpec = {}): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const omit = new Set(spec.omitSheets ?? []);
  const sheet = (name: string) => (omit.has(name) ? null : wb.addWorksheet(name));
  const put = (ws: ExcelJS.Worksheet | null, addr: string, v: Cell) => { if (ws && v !== undefined && v !== null) ws.getCell(addr).value = v; };

  const setup = sheet('Setup');
  const s = { C4: 8, C5: 0.75, C6: 0.9, C9: 5, C61: 0, C62: 0.2, C63: 0.5, C64: 0.8, C65: 1, C67: 0.9, C68: 0.75, C69: 0.1, C70: 0.1, ...spec.settings };
  for (const [addr, v] of Object.entries(s)) put(setup, addr, v as Cell);
  if (setup) setup.getCell('C8').value = { formula: 'IF(C7="",TODAY(),C7)', result: spec.checkRefDate ?? new Date(Date.UTC(2026, 10, 30)) } as ExcelJS.CellFormulaValue;
  const types = spec.types ?? DEFAULT_TYPES;
  types.forEach((t, i) => put(setup, `C${38 + i}`, t));
  (spec.pics ?? []).forEach((p, i) => put(setup, `C${47 + i}`, p));
  const projects = spec.projects ?? [];
  for (let slot = 1; slot <= 20; slot++) {
    const p = projects[slot - 1];
    put(setup, `C${15 + slot}`, p ? p.name : `Project ${slot}`);
    for (let t = 0; t < 8; t++) put(setup, `${COLS[t]}${15 + slot}`, p?.alloc?.[t] ?? (p ? undefined : 0));
  }

  const log = sheet('Log Harian');
  const start = spec.logStartRow ?? 6;
  (spec.log ?? []).forEach((line, i) => line.forEach((v, c) => put(log, `${'ABCDEFGH'[c]}${start + i}`, v)));

  const mppData = sheet('MPP Data');
  if (mppData) {
    put(mppData, 'E3', spec.mpp?.exportDate);
    (spec.mpp?.tasks ?? []).forEach((line, i) => line.forEach((v, c) => put(mppData, `${'ABCDEF'[c]}${6 + i}`, v)));
  }

  const mapping = sheet('MPP Mapping');
  if (spec.v24) put(mapping, 'P4', 'Predecessors');
  for (const m of spec.map ?? []) {
    const row = 5 + (m.project - 1) * 8 + (m.type - 1);
    put(mapping, `D${row}`, m.rule);
    (m.uids ?? []).forEach((u, i) => put(mapping, `${'EFG'[i]}${row}`, u));
    put(mapping, `H${row}`, m.manual?.[0]);
    put(mapping, `I${row}`, m.manual?.[1]);
    put(mapping, `P${row}`, m.predecessors);
  }

  for (let slot = 1; slot <= 20; slot++) {
    const ws = sheet(`Project ${slot}`);
    (projects[slot - 1]?.remarks ?? []).forEach((r, t) => put(ws, `N${10 + t}`, r));
  }

  const ring = sheet('Ringkasan Project');
  for (let slot = 1; slot <= 20; slot++) {
    const row = 10 + slot;
    put(ring, `C${row}`, projects[slot - 1]?.name ?? `Project ${slot}`);
    put(ring, `U${row}`, projects[slot - 1]?.note);
    for (const [col, v] of Object.entries(spec.ringkasan?.[slot] ?? {})) {
      if (ring && v !== undefined && v !== null) ring.getCell(`${col}${row}`).value = { formula: `X${row}`, result: v } as ExcelJS.CellFormulaValue;
    }
  }

  const buf = await wb.xlsx.writeBuffer();
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(buf as ArrayBuffer);
  return back;
}

export const d = (y: number, m: number, day: number, h = 0) => new Date(Date.UTC(y, m - 1, day, h));
