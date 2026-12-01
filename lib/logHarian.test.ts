import { describe, expect, it } from 'vitest';
import { buildLogHarian, picNames, sheetProjectName, splitTaskHours } from './logHarian';
import type { ProjectTask } from './tasks';
import type { WorkLog } from './worklog';

const task = (id: string, name: string, sort_order: number, discipline: ProjectTask['discipline'] = 'electrical_automation', project_id = 'p1'): ProjectTask =>
  ({ id, project_id, parent_id: null, discipline, wbs: String(sort_order), name, doc_type: null, weight: null, sort_order, progress: 0, archived_at: null });
const tasks = [task('io', 'IO List & Load List', 2), task('plc', 'PLC Programming', 5), task('hmi', 'HMI Programming', 6), task('pid', 'P&ID', 1, 'process')];
const projects = [{ id: 'p1', project_code: '2260301', name: 'LOreal Montreal' }, { id: 'p2', project_code: '2260504', name: 'Paragon' }];
const people = [
  { id: 'a', full_name: 'Dina Lestari', division: 'Automation' },
  { id: 'b', full_name: 'Bagas Pratama', division: 'Automation' },
  { id: 'c', full_name: 'Citra Process', division: 'Process' },
];
const log = (over: Partial<WorkLog>): WorkLog => ({ id: Math.random().toString(), user_id: 'a', log_date: '2026-11-24', project_id: 'p1', hours: 8, is_leave: false, category: 'project', description: '', tasks: [], ...over });

describe('sheetProjectName', () => {
  it('is "code - name"', () => {
    expect(sheetProjectName('2260301', 'LOreal Montreal')).toBe('2260301 - LOreal Montreal');
    expect(sheetProjectName('', 'Manual')).toBe('Manual');
  });
});

describe('picNames', () => {
  it('uses first names, with the last initial only when two people share one', () => {
    const m = picNames([{ id: '1', full_name: 'Andi Saputra' }, { id: '2', full_name: 'andi Wijaya' }, { id: '3', full_name: 'Irsyad' }, { id: '4', full_name: ' Dina  Lestari ' }]);
    expect([...m.values()]).toEqual(['Andi S.', 'andi W.', 'Irsyad', 'Dina']);
  });
});

describe('splitTaskHours', () => {
  it('keeps typed hours and shares the rest equally', () => {
    expect(splitTaskHours(8, [{ task_id: 'x', hours: 2 }, { task_id: 'y', hours: null }, { task_id: 'z', hours: null }]))
      .toEqual({ split: [{ task_id: 'x', hours: 2 }, { task_id: 'y', hours: 3 }, { task_id: 'z', hours: 3 }], leftover: 0 });
  });
  it('rounds so the parts add up to the line', () => {
    const { split } = splitTaskHours(8, [{ task_id: 'x', hours: null }, { task_id: 'y', hours: null }, { task_id: 'z', hours: null }]);
    expect(split.map(s => s.hours)).toEqual([2.67, 2.67, 2.66]);
  });
  it('returns what is left when every task has its own hours', () => {
    expect(splitTaskHours(8, [{ task_id: 'x', hours: 5 }]).leftover).toBe(3);
    expect(splitTaskHours(8, [{ task_id: 'x', hours: 8 }]).leftover).toBe(0);
  });
});

describe('buildLogHarian', () => {
  it('one row per task, Automation people only, with approved progress on its day', () => {
    const { rows, unmapped } = buildLogHarian({
      tasks, projects, people,
      logs: [
        log({ tasks: [{ task_id: 'plc', hours: null }, { task_id: 'io', hours: 2 }], description: 'FB blocks' }),
        log({ user_id: 'c', tasks: [{ task_id: 'pid', hours: null }] }), // Process person: not exported
        log({ user_id: 'b', log_date: '2026-11-25', project_id: 'p2', hours: 4, tasks: [{ task_id: 'hmi', hours: null }] }),
        log({ user_id: 'b', log_date: '2026-11-25', category: 'training', project_id: null, hours: 4 }), // not a project
        log({ log_date: '2026-11-25', is_leave: true, hours: null }),
      ],
      approved: [{ task_id: 'plc', user_id: 'a', log_date: '2026-11-24', to_progress: 0.5 }, { task_id: 'hmi', user_id: 'b', log_date: '2026-11-25', to_progress: 1 }],
    });
    expect(rows).toEqual([
      { date: '2026-11-24', project: '2260301 - LOreal Montreal', type: 'IO List & Load List', pic: 'Dina', hours: 2, progress: null, done: false, note: 'FB blocks' },
      { date: '2026-11-24', project: '2260301 - LOreal Montreal', type: 'PLC Programming', pic: 'Dina', hours: 6, progress: 0.5, done: false, note: 'FB blocks' },
      { date: '2026-11-25', project: '2260504 - Paragon', type: 'HMI Programming', pic: 'Bagas', hours: 4, progress: 1, done: true, note: '' },
    ]);
    expect(unmapped).toEqual([]);
  });

  it('hours without a work type go to the unmapped list', () => {
    const { rows, unmapped } = buildLogHarian({
      tasks, projects, people, approved: [],
      logs: [
        log({ tasks: [] }),
        log({ log_date: '2026-11-25', tasks: [{ task_id: 'plc', hours: 5 }] }),
        log({ log_date: '2026-11-26', project_id: null, custom_project_name: 'Meiyume', custom_project_code: '2260702', hours: 3 }),
        log({ log_date: '2026-11-27', tasks: [{ task_id: 'pid', hours: null }] }),
      ],
    });
    expect(rows.map(r => [r.date, r.hours])).toEqual([['2026-11-25', 5]]);
    expect(unmapped.map(u => [u.date, u.reason, u.hours, u.project])).toEqual([
      ['2026-11-24', 'no_task', 8, '2260301 - LOreal Montreal'],
      ['2026-11-25', 'unsplit', 3, '2260301 - LOreal Montreal'],
      ['2026-11-26', 'manual_project', 3, '2260702 - Meiyume'],
      ['2026-11-27', 'other_discipline', 8, '2260301 - LOreal Montreal'],
    ]);
  });

  it('keeps the date range, and an approved step without its line still shows as a 0-hour row', () => {
    const { rows } = buildLogHarian({
      tasks, projects, people, from: '2026-11-24', to: '2026-11-30',
      logs: [log({ log_date: '2026-11-20', tasks: [{ task_id: 'plc', hours: null }] })],
      approved: [{ task_id: 'io', user_id: 'b', log_date: '2026-11-26', to_progress: 1 }, { task_id: 'io', user_id: 'b', log_date: '2026-11-01', to_progress: 0.5 }],
    });
    expect(rows).toEqual([{ date: '2026-11-26', project: '2260301 - LOreal Montreal', type: 'IO List & Load List', pic: 'Bagas', hours: 0, progress: 1, done: true, note: '' }]);
  });
});
