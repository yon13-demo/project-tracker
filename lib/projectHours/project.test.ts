import { describe, expect, it } from 'vitest';
import { projectSummary, rolledHours, taskStatus, timelineScale, typeRows, otherRows, weekGrid, type PpData, type PpTask } from './project';

const T = (over: Partial<PpTask>): PpTask => ({
  id: 'x', parent_id: null, discipline: 'electrical_automation', wbs: '', name: 'Task', sort_order: 0, progress: 0, type_slot: null,
  mode: null, constraint: null, constraint_date: null, plan_start: null, plan_finish: null, allocated: null,
  base_start: null, base_finish: null, base_hours: null, hours: 0, first_log: null, last_log: null, pending: null,
  pics: [], last_pic: null, signals: [], ...over,
});
const types = [
  T({ id: 't4', type_slot: 4, name: 'Function Analysis', allocated: 80, progress: 0.2, hours: 26, plan_start: '2026-01-05', plan_finish: '2026-02-18', base_finish: '2026-02-10' }),
  T({ id: 't5', type_slot: 5, name: 'PLC Programming', allocated: 200, progress: 0.8, hours: 20, plan_start: '2026-02-01', plan_finish: '2026-03-11' }),
  T({ id: 't6', type_slot: 6, name: 'HMI Programming', allocated: 200, progress: 0.8, hours: 7.75, plan_start: '2026-03-01', plan_finish: '2026-06-10' }),
  T({ id: 't7', type_slot: 7, name: 'FAT', allocated: 80, progress: 0.8, hours: 10, plan_finish: '2026-11-10' }),
  T({ id: 't8', type_slot: 8, name: 'Test and Commissioning', allocated: 104, progress: 0, plan_start: '2026-12-01', plan_finish: '2026-12-31' }),
  T({ id: 't2', type_slot: 2, name: 'IO List & Load List', allocated: 40 }),
  T({ id: 't1', type_slot: 1, name: 'Panel Arrangement & Wiring Diagram', allocated: 0 }),
  T({ id: 't3', type_slot: 3, name: 'Item List & Automation Configuration', allocated: 0 }),
  T({ id: 's5', parent_id: 't5', name: 'PLC sub-step', hours: 3.75 }),
  T({ id: 'm1', discipline: 'mechanical', name: 'GA drawing', progress: 0.5, hours: 4, sort_order: 1 }),
  T({ id: 'm2', discipline: 'mechanical', parent_id: 'm1', name: 'GA rev B', hours: 1 }),
];
const data = (over: Partial<PpData> = {}): PpData => ({
  today: '2026-12-08', project: { id: 'p', code: '2260101', name: 'IFF_High Pressure Reactor Skid', client: 'PT. IFF', description: '', active: true },
  plan: { version: 3, seeded_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-02T00:00:00Z', proposal_upload: null, baseline_at: '2026-12-01T00:00:00Z' },
  tasks: types, links: [], people: [], untasked_hours: 0, changes: [], ...over,
});

describe('taskStatus', () => {
  it('done, late, running, not started', () => {
    expect(taskStatus(T({ progress: 1, plan_finish: '2026-01-01' }), '2026-12-08')).toBe('Selesai');
    expect(taskStatus(T({ progress: 0.8, plan_finish: '2026-11-10' }), '2026-12-08')).toBe('Terlambat');
    expect(taskStatus(T({ progress: 0, plan_finish: '2026-12-08' }), '2026-12-08')).toBe('Belum mulai');   // due today is not late
    expect(taskStatus(T({ progress: 0, hours: 2 }), '2026-12-08')).toBe('Berjalan');
    expect(taskStatus(T({ progress: 0.2 }), '2026-12-08')).toBe('Berjalan');
  });
});

describe('rolledHours', () => {
  it('a task counts its own hours and its sub-tasks\'', () => {
    const h = rolledHours(types);
    expect(h.get('t5')).toBe(23.75);
    expect(h.get('m1')).toBe(5);
    expect(h.get('t4')).toBe(26);
  });
});

describe('projectSummary', () => {
  const s = projectSummary(data());
  it('progress = Σ(progress × allocated) / Σ allocated over the 8 work types (IFF: 400 / 704)', () => {
    expect(s.allocated).toBe(704);
    expect(s.earned).toBeCloseTo(400, 9);
    expect(s.progress).toBeCloseTo(400 / 704, 9);
  });
  it('hours used = the work types\' hours, sub-tasks included', () => {
    expect(s.used).toBeCloseTo(26 + 23.75 + 7.75 + 10, 9);
  });
  it('says where the progress comes from, biggest share first, short names', () => {
    expect(s.from.map(f => `${f.short} ${Math.round(f.progress * 100)}%`)).toEqual(['PLC 80%', 'HMI 80%', 'FAT 80%', 'FA 20%']);
  });
  it('plan window and baseline finish of the work types', () => {
    expect(s.planStart).toBe('2026-01-05');
    expect(s.planFinish).toBe('2026-12-31');
    expect(s.baseFinish).toBe('2026-02-10');
    expect(s.late).toBe(4);   // FA, PLC, HMI and FAT are past their plan finish and not done; T&C is not due yet
  });
  it('a project without a plan or progress', () => {
    const e = projectSummary(data({ tasks: [], plan: null }));
    expect(e.progress).toBeNull();
    expect(e.allocated).toBe(0);
    expect(e.from).toEqual([]);
  });
});

describe('rows', () => {
  it('typeRows: the 8 work types in slot order', () => {
    expect(typeRows(types).map(r => r.type_slot)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it('otherRows: other tasks as a tree with depth, sub-tasks of work types under their type', () => {
    expect(otherRows(types).map(r => `${'-'.repeat(r.depth)}${r.task.name}`)).toEqual(['PLC sub-step', 'GA drawing', '-GA rev B']);
  });
});

describe('timelineScale', () => {
  it('covers every plan and baseline date and today, from the first of a month to the end of a month', () => {
    const sc = timelineScale(types, '2026-12-08');
    expect(sc.min).toBe('2026-01-01');
    expect(sc.max).toBe('2026-12-31');
    expect(sc.months[0]).toBe('2026-01-01');
    expect(sc.pos('2026-01-01')).toBe(0);
    expect(sc.pos('2027-01-01')).toBe(100);
  });
  it('without dates: the 3 months around today', () => {
    const sc = timelineScale([], '2026-12-08');
    expect(sc.min).toBe('2026-11-01');
    expect(sc.max).toBe('2027-01-31');
  });
});

describe('weekGrid', () => {
  it('the last n Mondays, hours per person on each', () => {
    const g = weekGrid([{ name: 'Bagas', hours: 12, last_log: '2026-12-07', weeks: [{ week: '2026-11-30', hours: 8 }, { week: '2026-11-16', hours: 4 }] }], '2026-12-08', 4);
    expect(g.weeks).toEqual(['2026-11-16', '2026-11-23', '2026-11-30', '2026-12-07']);
    expect(g.rows[0].values).toEqual([4, 0, 8, 0]);
    expect(g.max).toBe(8);
  });
});
