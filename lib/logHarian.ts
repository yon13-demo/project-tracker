// Export for the Automation hour-tracker workbook (Project_Hour_Tracker_Dashboard_Automation), sheet "Log Harian".
// One row per date + project + task + person, columns A–H in the workbook's order. Hours that cannot be
// given a work type go to a separate list so they never distort the workbook's overload checks.
import type { WorkLog } from './worklog';
import { divisionToDiscipline, type ProjectTask } from './tasks';

export const LOG_HARIAN_HEADERS = ['Tanggal', 'Project', 'Tipe Pekerjaan', 'PIC', 'Jam (opsional)', 'Progress (%)', 'Selesai? (Ya)', 'Catatan'];
export const LOG_HARIAN_MAX_ROWS = 2000; // the workbook's log holds rows 6–2005

export type LogHarianRow = { date: string; project: string; type: string; pic: string; hours: number; progress: number | null; done: boolean; note: string };
export type UnmappedReason = 'no_task' | 'unsplit' | 'manual_project' | 'other_discipline';
export type UnmappedRow = { date: string; project: string; pic: string; hours: number; reason: UnmappedReason; note: string };
export type ApprovedStep = { task_id: string; user_id: string; log_date: string; to_progress: number };
export type Person = { id: string; full_name: string; division?: string | null };

// "2260301 - LOreal Canada Montreal 2x20T": the name to type in the workbook's Setup C16:C35.
export function sheetProjectName(code: string, name: string): string {
  return [code.trim(), name.trim()].filter(Boolean).join(' - ');
}

// First names; two people with the same first name get their last initial ("Andi S.", "Andi W.").
export function picNames(people: Person[]): Map<string, string> {
  const parts = new Map(people.map(p => [p.id, p.full_name.trim().split(/\s+/).filter(Boolean)]));
  const first = (id: string) => parts.get(id)?.[0] ?? '';
  const count = new Map<string, number>();
  for (const p of people) count.set(first(p.id).toLowerCase(), (count.get(first(p.id).toLowerCase()) ?? 0) + 1);
  return new Map(people.map(p => {
    const words = parts.get(p.id)!;
    const f = first(p.id);
    const last = words.length > 1 ? words[words.length - 1] : '';
    return [p.id, (count.get(f.toLowerCase()) ?? 0) > 1 && last ? `${f} ${last[0].toUpperCase()}.` : f];
  }));
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// A line's hours over its tasks: hours typed per task are kept, the rest of the line is shared equally by
// the tasks without hours. What is left when every task has its own hours is returned as `leftover`.
export function splitTaskHours(lineHours: number, tasks: { task_id: string; hours: number | null }[]): { split: { task_id: string; hours: number }[]; leftover: number } {
  const given = tasks.reduce((s, x) => s + (x.hours ?? 0), 0);
  const rest = Math.max(0, lineHours - given);
  const open = tasks.filter(x => x.hours == null);
  let left = round2(rest);
  const split = tasks.map(x => {
    if (x.hours != null) return { task_id: x.task_id, hours: round2(x.hours) };
    const isLast = x === open[open.length - 1];
    const h = isLast ? left : round2(rest / open.length);
    left = round2(left - h);
    return { task_id: x.task_id, hours: h };
  });
  return { split, leftover: open.length ? 0 : round2(rest) };
}

// The Automation division's project lines in [from, to] → Log Harian rows + hours that have no work type.
// Progress / Selesai? come only from steps the PM approved, on the day they were logged.
export function buildLogHarian(input: { logs: WorkLog[]; tasks: ProjectTask[]; projects: { id: string; project_code: string; name: string }[]; people: Person[]; approved: ApprovedStep[]; from?: string; to?: string }): { rows: LogHarianRow[]; unmapped: UnmappedRow[] } {
  const inRange = (d: string) => (!input.from || d >= input.from) && (!input.to || d <= input.to);
  const automation = input.people.filter(p => divisionToDiscipline(p.division) === 'electrical_automation');
  const pic = picNames(automation);
  const taskById = new Map(input.tasks.map(t => [t.id, t]));
  const projectName = new Map(input.projects.map(p => [p.id, sheetProjectName(p.project_code, p.name)]));
  const step = new Map<string, number>();
  for (const a of input.approved) {
    const key = `${a.user_id}|${a.log_date}|${a.task_id}`;
    step.set(key, Math.max(step.get(key) ?? 0, a.to_progress));
  }

  const rows: LogHarianRow[] = [];
  const unmapped: UnmappedRow[] = [];
  const seen = new Set<string>();
  for (const w of input.logs) {
    if (w.is_leave || !pic.has(w.user_id) || !inRange(w.log_date) || (w.category || 'project') !== 'project') continue;
    const note = (w.description || '').trim();
    const hours = Number(w.hours) || 0;
    const person = pic.get(w.user_id)!;
    if (!w.project_id) {
      unmapped.push({ date: w.log_date, project: sheetProjectName(w.custom_project_code || '', w.custom_project_name || ''), pic: person, hours, reason: 'manual_project', note });
      continue;
    }
    const project = projectName.get(w.project_id) ?? sheetProjectName(w.projects?.project_code || '', w.projects?.name || '');
    const tasks = w.tasks ?? [];
    if (!tasks.length) { unmapped.push({ date: w.log_date, project, pic: person, hours, reason: 'no_task', note }); continue; }
    const { split, leftover } = splitTaskHours(hours, tasks);
    for (const s of split) {
      const task = taskById.get(s.task_id);
      if (!task || task.discipline !== 'electrical_automation') {
        unmapped.push({ date: w.log_date, project, pic: person, hours: s.hours, reason: 'other_discipline', note: [task?.name, note].filter(Boolean).join(' · ') });
        continue;
      }
      const key = `${w.user_id}|${w.log_date}|${s.task_id}`;
      seen.add(key);
      const progress = step.get(key) ?? null;
      rows.push({ date: w.log_date, project, type: task.name, pic: person, hours: s.hours, progress, done: progress != null && progress >= 1, note });
    }
    if (leftover > 0) unmapped.push({ date: w.log_date, project, pic: person, hours: leftover, reason: 'unsplit', note });
  }

  // An approved step whose line was changed afterwards still counts: a 0-hour row carries it.
  for (const [key, progress] of step) {
    if (seen.has(key)) continue;
    const [userId, date, taskId] = key.split('|');
    const task = taskById.get(taskId);
    if (!pic.has(userId) || !inRange(date) || !task || task.discipline !== 'electrical_automation') continue;
    const project = projectName.get(task.project_id);
    if (project === undefined) continue;
    rows.push({ date, project, type: task.name, pic: pic.get(userId)!, hours: 0, progress, done: progress >= 1, note: '' });
  }

  const typeOrder = (name: string) => input.tasks.find(t => t.name === name && t.discipline === 'electrical_automation' && !t.parent_id)?.sort_order ?? 99;
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.project.localeCompare(b.project) || a.pic.localeCompare(b.pic) || typeOrder(a.type) - typeOrder(b.type));
  unmapped.sort((a, b) => a.date.localeCompare(b.date) || a.project.localeCompare(b.project) || a.pic.localeCompare(b.pic));
  return { rows, unmapped };
}
