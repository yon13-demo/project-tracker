// The upload contract between the browser (which reads the workbook's INPUT cells) and ph_upload() in the database
// (which recomputes every number). See PROJECT_HOURS_DASHBOARD.md §2 and supabase/schema-v11-project-hours.sql.

import type { PhTypeLink } from './predecessors';

export const PH_PAYLOAD_VERSION = 1 as const;
export type IsoDate = string; // 'YYYY-MM-DD'

export type PhSettings = {
  hours_per_day: number;      // Setup C4
  warn_pct: number;           // C5
  crit_pct: number;           // C6
  manual_ref_date: IsoDate | null; // C7 (empty = today in Asia/Jakarta)
  workdays_per_week: number;  // C9
  index_ok: number;           // C67
  index_warn: number;         // C68
  index_min_used: number;     // C69
  overrun_pct: number;        // C70
  progress_options: number[]; // C61:C65
};

export type PhLogRow = {
  row_no: number;             // the sheet row (6..2005)
  work_date: IsoDate | null;
  project: string | null;     // the Setup spelling when the name matched after trimming / ignoring case
  work_type: string | null;
  pic: string | null;
  hours: number | null;       // Jam (opsional): null = hours/day
  progress: number | null;    // 0..1
  done: boolean;              // Selesai? = Ya
  note: string | null;
};

export type PhMppTask = {
  row_no: number; uid: number; wbs: string | null; name: string | null;
  start: IsoDate | null; finish: IsoDate | null; pct: number | null;
  dates_ok: boolean;          // false = Start or Finish empty or unreadable ("?" in the workbook)
};

export type PhMppMap = {
  project_slot: number; type_slot: number; rule: string | null;
  uid1: number | null; uid2: number | null; uid3: number | null;
  manual_start: IsoDate | null; manual_finish: IsoDate | null;
  predecessors: string | null;  // column P as typed (workbook v24; null in v23)
  links: PhTypeLink[];          // column P read, without bad items and without links that close a loop
};

// Ringkasan Project D:R as Excel last computed it — only to check the database's numbers against.
export type PhCheckRow = {
  slot: number; name: string | null;
  allocated: number | null; actual: number | null; pct_used: number | string | null;
  progress: number | null; earned: number | null; index: number | string | null;
  eac: number | string | null; projection: number | string | null;
  done: number | null; over_kritis: number | null; late: number | null; bentrok: number | null;
  prog_vs_hours: string | null; health: string | null; alarms: number | null;
};

export type PhPayload = {
  version: typeof PH_PAYLOAD_VERSION;
  file: { name: string; modified_at: string | null; size: number };
  check_ref_date: IsoDate | null;  // Setup C8 as cached: the date the workbook's own results are for
  settings: PhSettings;
  work_types: { slot: number; name: string }[];
  pics: { slot: number; name: string }[];
  projects: { slot: number; name: string; mgmt_note: string | null }[];
  allocations: { project_slot: number; type_slot: number; hours: number; remark: string | null }[];
  log: PhLogRow[];
  mpp: { export_date: IsoDate | null; tasks: PhMppTask[] };
  mpp_map: PhMppMap[];
  workbook_check: PhCheckRow[];
};

export type PhIssue = { code: string; message: string; rows?: number[] };

export type PhCounts = {
  log_rows: number; projects: number; active_projects: number; pics: number;
  mpp_tasks: number; mpp_export_date: IsoDate | null; mapping_rows: number; mapping_ok: number;
  links: number;               // links read from MPP Mapping column P (active projects)
};

export type PhParseResult = { payload: PhPayload; errors: PhIssue[]; warnings: PhIssue[]; counts: PhCounts };
