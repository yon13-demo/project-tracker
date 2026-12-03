import { describe, expect, it } from 'vitest';
import { peopleInMonth, splitByPerson, colorSlots, topProjectsByMonth, monthTotals, personHoursForProject, projectHoursForMonth, projectKeyOf, projectOptions, personOptions, personMonths, monthRange, roundPercents, composition, personLoad, isHighLoad, taskBreakdown } from './hoursStats';
import type { ProjectTask } from './tasks';
import type { WorkLog } from './worklog';

let n = 0;
const log = (patch: Partial<WorkLog>): WorkLog => ({
  id: String(n++), user_id: 'u1', log_date: '2026-10-05', project_id: 'p1', hours: 2, is_leave: false,
  category: 'project', profiles: { full_name: 'Andi' }, projects: { name: 'Gedung', project_code: 'P-1' }, ...patch,
} as WorkLog);

const logs: WorkLog[] = [
  log({ hours: 4 }),
  log({ hours: 3, user_id: 'u2', profiles: { full_name: 'Budi' } }),
  log({ hours: 2, log_date: '2026-10-06' }),
  log({ hours: 5, project_id: 'p2', projects: { name: 'Jembatan', project_code: 'P-2' } }),
  log({ hours: 1, project_id: null, projects: null, custom_project_name: 'Survey Lokasi', custom_project_code: 'X-9' }),
  log({ hours: 2, project_id: null, projects: null, category: 'quotation' }),
  log({ hours: 8, is_leave: true, project_id: null, projects: null }),
  log({ hours: 6, log_date: '2026-11-02' }),
  log({ hours: 7, log_date: '2026-11-03', user_id: 'u2', profiles: { full_name: 'Budi' } }),
];

describe('projectKeyOf', () => {
  it('keys listed projects by id, manual ones by name, others by category', () => {
    expect(projectKeyOf(logs[0])).toBe('p:p1');
    expect(projectKeyOf(logs[4])).toBe('m:survey lokasi');
    expect(projectKeyOf(logs[5])).toBe('c:quotation');
  });
});

describe('monthTotals', () => {
  it('sums work hours per month, oldest first, without leave', () => {
    expect(monthTotals(logs)).toEqual([{ month: '2026-10', hours: 17 }, { month: '2026-11', hours: 13 }]);
  });
});

describe('projectHoursForMonth', () => {
  const rows = projectHoursForMonth(logs, '2026-10');
  it('ranks projects by hours with their share of the month', () => {
    expect(rows.map(r => [r.key, r.hours])).toEqual([['p:p1', 9], ['p:p2', 5], ['m:survey lokasi', 1], ['c:quotation', 2]]);
    expect(rows[0]).toMatchObject({ code: 'P-1', name: 'Gedung', manual: false, category: 'project' });
    expect(rows[0].share).toBeCloseTo(9 / 17);
  });
  it('labels manual and non-project rows', () => {
    expect(rows[2]).toMatchObject({ code: 'X-9', name: 'Survey Lokasi', manual: true });
    expect(rows[3]).toMatchObject({ category: 'quotation', name: 'Quotation' });
  });
  it('is empty for a month without hours', () => {
    expect(projectHoursForMonth(logs, '2026-09')).toEqual([]);
  });
});

describe('personHoursForProject', () => {
  it('adds hours and distinct days per person for one month', () => {
    expect(personHoursForProject(logs, 'p:p1', '2026-10')).toEqual([
      { userId: 'u1', name: 'Andi', hours: 6, days: 2 },
      { userId: 'u2', name: 'Budi', hours: 3, days: 1 },
    ]);
  });
  it('covers all time when no month is given', () => {
    expect(personHoursForProject(logs, 'p:p1', null)).toEqual([
      { userId: 'u1', name: 'Andi', hours: 12, days: 3 },
      { userId: 'u2', name: 'Budi', hours: 10, days: 2 },
    ]);
  });
});

describe('projectOptions', () => {
  it('lists every project that has hours, by name', () => {
    expect(projectOptions(logs).map(o => o.key)).toEqual(['p:p1', 'p:p2', 'c:quotation', 'm:survey lokasi']);
  });
});

describe('topProjectsByMonth', () => {
  it('keeps the top projects of each month, oldest month first, without Quotation/Training', () => {
    const r = topProjectsByMonth(logs, 2);
    expect(r.map(m => m.month)).toEqual(['2026-10', '2026-11']);
    expect(r[0].top.map(p => [p.key, p.hours])).toEqual([['p:p1', 9], ['p:p2', 5]]);
    expect(r[1].top.map(p => [p.key, p.hours])).toEqual([['p:p1', 13]]);
  });
  it('shows only the latest months when asked', () => {
    expect(topProjectsByMonth(logs, 3, 1).map(m => m.month)).toEqual(['2026-11']);
  });
});

describe('colorSlots', () => {
  it('gives each project one slot, the busiest project first, the rest none', () => {
    const r = topProjectsByMonth(logs, 2);
    expect(colorSlots(r, 1)).toEqual(new Map([['p:p1', 0]]));
    expect(colorSlots(r, 8)).toEqual(new Map([['p:p1', 0], ['p:p2', 1]]));
  });
});

describe('people in a month', () => {
  it('ranks people by their hours in the month', () => {
    expect(peopleInMonth(logs, '2026-10').map(p => [p.userId, p.hours])).toEqual([['u1', 14], ['u2', 3]]);
  });
  it('splits one or more projects by person, busiest first', () => {
    expect(splitByPerson(logs, '2026-10', ['p:p1'])).toEqual([
      { userId: 'u1', name: 'Andi', hours: 6 },
      { userId: 'u2', name: 'Budi', hours: 3 },
    ]);
    expect(splitByPerson(logs, '2026-10', ['p:p2', 'c:quotation'])).toEqual([{ userId: 'u1', name: 'Andi', hours: 7 }]);
  });
});

describe('personOptions', () => {
  it('lists everyone with work hours, by name, with their total', () => {
    expect(personOptions(logs)).toEqual([
      { userId: 'u1', name: 'Andi', hours: 20 },
      { userId: 'u2', name: 'Budi', hours: 10 },
    ]);
  });
});

describe('monthRange', () => {
  it('is a continuous run of months ending at the given month, never skipping one', () => {
    expect(monthRange('2026-02', 4)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });
});

describe('roundPercents', () => {
  it('rounds to whole percents that add up to exactly 100', () => {
    expect(roundPercents([1, 1, 1])).toEqual([34, 33, 33]);
    expect(roundPercents([114.5, 2, 2, 1.5, 3])).toEqual([93, 2, 2, 1, 2]);
    expect(roundPercents([0, 0])).toEqual([0, 0]);
  });
});

describe('composition', () => {
  const item = (key: string, hours: number) => ({ key, code: '', name: key, category: 'project' as const, manual: false, hours, share: 0 });
  it('keeps pieces of at least 5% and merges the rest into one Lainnya piece', () => {
    const c = composition([item('a', 114.5), item('b', 2), item('c', 2), item('d', 1.5), item('e', 3)]);
    expect(c.map(s => [s.key, s.hours])).toEqual([['a', 114.5], ['rest', 8.5]]);
    expect(c[1].items.map(i => i.key)).toEqual(['e', 'b', 'c', 'd']);
    expect(c.map(s => s.pct)).toEqual([93, 7]);
  });
  it('has no Lainnya piece when nothing is small', () => {
    expect(composition([item('a', 6), item('b', 4)]).map(s => s.key)).toEqual(['a', 'b']);
  });
});

describe('personMonths', () => {
  const months = ['2026-09', '2026-10', '2026-11'];
  it('gives every month asked for, with the person projects busiest first', () => {
    const m = personMonths(logs, 'u1', months);
    expect(m.map(x => [x.month, x.total])).toEqual([['2026-09', 0], ['2026-10', 14], ['2026-11', 6]]);
    expect(m[1].top.map(p => [p.key, p.hours])).toEqual([['p:p1', 6], ['p:p2', 5], ['c:quotation', 2], ['m:survey lokasi', 1]]);
    expect(m[1].top[0].share).toBeCloseTo(6 / 14);
  });
  it('is empty for someone without hours', () => {
    expect(personMonths(logs, 'nobody', months).every(m => m.total === 0 && m.top.length === 0)).toBe(true);
  });
});

describe('personLoad', () => {
  // u1 on 10-05: Gedung 4 + Jembatan 5 + manual 1 + quotation 2 = 12 h (overload); 10-06: 2 h on one project.
  it('counts work days, days over 8 h, and days within 8 h on more than one activity', () => {
    expect(personLoad(logs, 'u1', '2026-10')).toEqual({ hours: 14, workDays: 2, manDays: 1.75, overloadDays: 1, multiDays: 0, holidayDays: 0 });
    expect(personLoad(logs, 'u1', '2026-10', new Set(['2026-10-06', '2026-10-08'])).holidayDays).toBe(1);
    const day = [log({ hours: 4 }), log({ hours: 4, category: 'training', project_id: null, projects: null }), log({ hours: 8, log_date: '2026-10-07' })];
    expect(personLoad(day, 'u1', null)).toMatchObject({ workDays: 2, overloadDays: 0, multiDays: 1 });
  });
  it('flags more than 1.25 × the month average as high load', () => {
    // October: u1 14 h, u2 3 h → average 8.5; 14 > 10.6
    expect([isHighLoad(logs, 'u1', '2026-10'), isHighLoad(logs, 'u2', '2026-10')]).toEqual([true, false]);
    expect(isHighLoad([log({})], 'u1', '2026-10')).toBe(false); // nobody to compare with
  });
});

describe('taskBreakdown', () => {
  const task = (id: string, name: string, sort_order: number, patch: Partial<ProjectTask> = {}): ProjectTask =>
    ({ id, project_id: 'p1', parent_id: null, discipline: 'electrical_automation', wbs: String(sort_order), name, doc_type: null, weight: null, sort_order, progress: 0, archived_at: null, ...patch });
  const tasks = [
    task('io', 'IO List & Load List', 2, { progress: 1 }), task('plc', 'PLC Programming', 5, { progress: 0.5 }), task('fat', 'FAT', 7),
    task('pid', 'P&ID', 1, { discipline: 'process' }), task('old', 'Old', 9, { archived_at: 'x' }),
  ];
  const tl = (patch: Partial<WorkLog>) => log({ hours: 8, ...patch });
  const data = [
    tl({ log_date: '2026-11-02', tasks: [{ task_id: 'plc', hours: null }, { task_id: 'io', hours: 2 }] }),
    tl({ log_date: '2026-11-04', user_id: 'u2', profiles: { full_name: 'Budi' }, tasks: [{ task_id: 'plc', hours: 5 }] }),
    tl({ log_date: '2026-10-20', tasks: [{ task_id: 'io', hours: null }] }),
    tl({ log_date: '2026-11-05', tasks: [] }),
    tl({ log_date: '2026-11-05', project_id: 'p2', tasks: [{ task_id: 'plc', hours: null }] }), // another project
  ];
  it('splits line hours over tasks; lists the Automation tasks always, others only with hours', () => {
    const { rows, unassigned } = taskBreakdown(data, 'p1', tasks, '2026-11');
    expect(rows.map(r => [r.task.name, r.hours, r.status, r.first, r.last, r.people.map(p => p.name)])).toEqual([
      ['IO List & Load List', 2, 'done', '2026-11-02', '2026-11-02', ['Andi']],
      ['PLC Programming', 11, 'running', '2026-11-02', '2026-11-04', ['Andi', 'Budi']],
      ['FAT', 0, 'not_started', null, null, []],
    ]);
    expect(rows[1].manDays).toBe(11 / 8);
    expect(unassigned).toBe(8 + 3); // the no-task line + Budi's 3 h not given to a task
  });
  it('all time adds earlier months', () => {
    expect(taskBreakdown(data, 'p1', tasks, null).rows[0].hours).toBe(10);
  });
});
