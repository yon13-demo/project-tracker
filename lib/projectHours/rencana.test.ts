import { describe, expect, it } from 'vitest';
import { buildGantt, isoDay, laneOf, lastDay, planCoverage, planDiff, rowKind, taskDisplayLabel, workdaysBetween, type GanttRow, type PlanGet } from './rencana';
import type { PhData, PhProject, PhTypeRow } from './explorer';

const type = (slot: number, o: Partial<PhTypeRow> = {}): PhTypeRow => ({
  slot, name: `Tipe ${slot}`, allocated: 40, actual: 10, remaining: 30, pct_used: 0.25, status: 'Berjalan', quota_alert: '-', progress: 0.3,
  earned: 12, idx: 1, eac: null, projection: null, prog_vs_hours: '', pic_last: 'Rio', n_pics: 1, man_days: 2, first_log: null, last_log: null,
  plan_start: '2026-11-30', plan_finish: '2026-12-15', plan_status: 'OK', mpp_task: null, mpp_pct: null, actual_start: null, actual_finish: null,
  status_start: '', status_finish: '', ...o,
});
const project = (slot: number, o: Partial<PhProject> = {}): PhProject => ({
  slot, name: `Proyek ${slot}`, code: null, client: null, health: 'ON TRACK', alarms: 0, n_kritis_alarms: 0, n_waspada_alarms: 0, alarm_list: [],
  allocated: 80, actual: 20, pct_used: 0.25, progress: 0.3, earned: 24, idx: 1, eac: null, projection: null, n_done: 0, n_over: 0, n_kritis: 0,
  late: 0, bentrok: 0, prog_vs_hours: '', plan_start: '2026-11-30', plan_finish: '2026-12-31', pics: ['Rio'],
  types: [type(1), type(2, { plan_start: '2026-12-16', plan_finish: '2026-12-31' })], ...o,
});
const data = (projects: PhProject[]): PhData => ({
  generated_at: '', today: '2026-12-03', ref_date: '2026-12-03', upload: null, settings: null, portfolio: null,
  work_types: [], weeks: [], projects, pics: [], log: [],
});
const plan: PlanGet = {
  plan: { version: 1 },
  tasks: [
    { task_id: 'a', type_slot: 1, start: '2026-12-01', finish: '2026-12-10', duration_days: 8, allocated_hours: 40 },
    { task_id: 'b', type_slot: 2, start: '2026-12-11', finish: '2026-12-20', duration_days: 6, allocated_hours: 40 },
  ],
  links: [
    { id: 7, from_slot: 1, to_slot: 2, from_task: 'a', to_task: 'b', type: 'FS', lag_days: 2, active: true },
    { id: 8, from_slot: 2, to_slot: 1, type: 'SS', lag_days: 0, active: false },
  ],
  baseline: { taken_at: '', tasks: [{ task_id: 'a', type_slot: 1, start: '2026-11-30', finish: '2026-12-08' }, { task_id: 'b', type_slot: 2, start: null, finish: null }] },
};

describe('rowKind', () => {
  it('colours a work type against the reference date', () => {
    expect(rowKind({ status: 'Selesai' }, '2026-01-01', '2026-01-02', '2026-12-03')).toBe('done');
    expect(rowKind({ status: 'Berjalan' }, '2026-11-01', '2026-12-02', '2026-12-03')).toBe('late');
    expect(rowKind({ status: 'Belum Mulai' }, '2026-12-03', '2026-12-03', '2026-12-03')).toBe('run');
    expect(rowKind({ status: 'Belum Mulai' }, '2026-12-04', '2026-12-09', '2026-12-03')).toBe('next');
    expect(rowKind({ status: 'Belum Mulai' }, null, null, '2026-12-03')).toBe('none');
  });
});

describe('buildGantt', () => {
  it('uses the Weave plan, its active links and its baseline when the project has one', () => {
    const g = buildGantt(data([project(1, { project_id: 'P1' })]), { P1: plan });
    expect(g.rows.map(r => r.id)).toEqual(['p1', 'p1t1', 'p1t2']);
    const t1 = g.rows[1];
    expect(t1).toMatchObject({ start_date: '2026-12-01', end_date: '2026-12-11', parent: 'p1', source: 'plan', readonly: false, kind: 'run', task_id: 'a', project_id: 'P1' });
    // No predecessor: held on its start by an anchor (SNET) that is not saved; with a predecessor: as planned (ASAP).
    expect(t1).toMatchObject({ constraint_type: 'snet', constraint_date: '2026-12-01', anchor: '2026-12-01' });
    expect(g.rows[2]).toMatchObject({ constraint_type: 'asap' });
    expect(g.rows[2].anchor).toBeUndefined();
    expect(g.links).toEqual([{ id: 'p1l7', source: 'p1t1', target: 'p1t2', type: '0', lag: 2 }]);
    expect(g.baselines).toEqual([{ id: 'p1b1', task_id: 'p1t1', start_date: '2026-11-30', end_date: '2026-12-09' }]);
  });

  it('falls back to the MS Project dates, read-only, without a plan or a link', () => {
    const g = buildGantt(data([project(1), project(2, { project_id: 'P2' })]), { P2: { ...plan, plan: null } });
    const t = g.rows.find(r => r.id === 'p2t2')!;
    expect(t).toMatchObject({ start_date: '2026-12-16', end_date: '2027-01-01', source: 'mpp', readonly: true, kind: 'next' });
    expect(g.links).toEqual([]);
    expect(g.baselines).toEqual([]);
  });

  it('marks a work type without dates as unscheduled', () => {
    const g = buildGantt(data([project(1, { types: [type(7, { plan_start: null, plan_finish: null })] })]), {});
    expect(g.rows[1]).toMatchObject({ unscheduled: true, source: null, kind: 'none' });
    expect(g.rows[1].start_date).toBeUndefined();
  });

  it('flat mode drops the project rows and names each row after its project', () => {
    const g = buildGantt(data([project(3)]), {}, { flat: true });
    expect(g.rows.map(r => [r.id, r.parent, r.text])).toEqual([['p3t1', 0, 'Proyek 3 · Tipe 1'], ['p3t2', 0, 'Proyek 3 · Tipe 2']]);
  });

  it('counts plan coverage', () => {
    expect(planCoverage([project(1, { project_id: 'P1' }), project(2, { project_id: 'P2' }), project(3)], { P1: plan, P2: { ...plan, plan: null } }))
      .toEqual({ withPlan: 1, mppOnly: 2, notLinked: 1 });
  });

  it('taskDisplayLabel avoids duplicating the project name in flat mode', () => {
    expect(taskDisplayLabel({ project: 'Paragon', text: '8. Test and Commissioning' })).toBe('Paragon · Test and Commissioning');
    expect(taskDisplayLabel({ project: 'Paragon', text: 'Paragon · Test and Commissioning' })).toBe('Paragon · Test and Commissioning');
    expect(taskDisplayLabel({ project: 'Paragon', text: 'Paragon · 8. Test and Commissioning' })).toBe('Paragon · Test and Commissioning');
    expect(taskDisplayLabel({ project: '', text: '5. PLC Programming' })).toBe('PLC Programming');
  });
});

describe('planDiff', () => {
  const g = () => buildGantt(data([project(1, { project_id: 'P1' })]), { P1: plan });
  const at = (iso: string) => new Date(`${iso}T00:00:00`);

  it('the split of the hours between two PICs (v26): every PIC with a share or null; counted as a PIC change', () => {
    const b = g();
    const two = (r: GanttRow) => ({ ...r, assigned: ['u1', 'u2'] });
    const before = { rows: b.rows.map(r => (r.id === 'p1t1' ? two(r) : r)), links: b.links };
    const rows: GanttRow[] = before.rows.map(r => (r.id === 'p1t1' ? { ...r, shares: { u1: 0.7 } } : r));
    const [pc] = planDiff(before, { rows, links: b.links });
    expect(pc.tasks).toEqual([{ task_id: 'a', shares: { u1: 0.7, u2: null } }]);
    expect(pc.people).toBe(1);
    // back to equal: both null
    const [pc2] = planDiff({ rows, links: b.links }, before);
    expect(pc2.tasks).toEqual([{ task_id: 'a', shares: { u1: null, u2: null } }]);
  });

  it('nothing changed: no change set (the anchor of a row without predecessor is not a change)', () => {
    const b = g();
    const a = { rows: b.rows.map(r => ({ ...r, start_date: r.start_date ? at(String(r.start_date)) : undefined, end_date: r.end_date ? at(String(r.end_date)) : undefined })), links: b.links };
    expect(planDiff(b, a)).toEqual([]);
  });

  it('a moved bar: new dates (exclusive end → last day), the SNET a drag sets, and the successor the engine pushed', () => {
    const b = g();
    const rows: GanttRow[] = b.rows.map(r => r.id === 'p1t1' ? { ...r, start_date: at('2026-12-03'), end_date: at('2026-12-15'), constraint_type: 'snet', constraint_date: at('2026-12-03') }
      : r.id === 'p1t2' ? { ...r, start_date: at('2026-12-17'), end_date: at('2026-12-25') } : r);
    const [pc] = planDiff(b, { rows, links: b.links });
    expect(pc.project_id).toBe('P1');
    expect(pc.tasks).toEqual([
      { task_id: 'a', start: '2026-12-03', finish: '2026-12-14', constraint_type: 'snet', constraint_date: '2026-12-03' },
      { task_id: 'b', start: '2026-12-17', finish: '2026-12-24' },
    ]);
    expect(pc).toMatchObject({ moved: 2, finishBefore: '2026-12-20', finishAfter: '2026-12-24', links: [] });
  });

  it('hours changed in the editor: allocated_hours', () => {
    const b = g();
    const rows = b.rows.map(r => (r.id === 'p1t1' ? { ...r, alloc: 96 } : r));
    const [pc] = planDiff(b, { rows, links: b.links });
    expect(pc.tasks).toEqual([{ task_id: 'a', allocated_hours: 96 }]);
    expect(pc).toMatchObject({ hours: 1, moved: 0 });
  });

  it('split (v22): the parts travel with the dates; a moved split type always sends them', () => {
    const b = g();
    const at = (iso: string) => new Date(`${iso}T00:00:00`);
    const parts = [{ start: '2026-12-01', finish: '2026-12-04' }, { start: '2026-12-14', finish: '2026-12-25' }];
    const rows = b.rows.map(r => (r.id === 'p1t1' ? { ...r, start_date: at('2026-12-01'), end_date: at('2026-12-26'), segments: parts } : r));
    const [pc] = planDiff(b, { rows, links: b.links });
    expect(pc.tasks[0]).toMatchObject({ task_id: 'a', start: '2026-12-01', finish: '2026-12-25', segments: parts });
    expect(pc.parts).toBe(1);
    const split = { rows, links: b.links };
    const moved = rows.map(r => (r.id === 'p1t1' ? { ...r, start_date: at('2026-12-02'), end_date: at('2026-12-27'), segments: parts } : r));
    expect(planDiff(split, { rows: moved, links: b.links })[0].tasks[0]).toMatchObject({ start: '2026-12-02', segments: parts });
  });

  it('links: added, changed and removed, by their two tasks', () => {
    const b = g();
    const changed = [{ ...b.links[0], type: '1' as const, lag: 0 }];
    expect(planDiff(b, { rows: b.rows, links: changed })[0].links).toEqual([{ from_task: 'a', to_task: 'b', type: 'SS', lag_days: 0 }]);
    expect(planDiff(b, { rows: b.rows, links: [] })[0].links).toEqual([{ from_task: 'a', to_task: 'b', remove: true }]);
    const back = [{ id: 'x', source: 'p1t2', target: 'p1t1', type: '0' as const, lag: 0 }, ...b.links];
    expect(planDiff(b, { rows: b.rows, links: back })[0].links).toEqual([{ from_task: 'b', to_task: 'a', type: 'FS', lag_days: 0 }]);
  });

  it('people: who is planned on a type, saved as the whole sorted set', () => {
    const pl: PlanGet = { ...plan, people: [{ task_id: 'b', profile_id: 'u2', name: 'Budi', share: null }, { task_id: 'b', profile_id: 'u1', name: 'Ana', share: null }] };
    const b = buildGantt(data([project(1, { project_id: 'P1' })]), { P1: pl });
    expect(b.rows.find(r => r.id === 'p1t2')!.assigned).toEqual(['u1', 'u2']);
    expect(b.rows.find(r => r.id === 'p1t1')!.assigned).toEqual([]);
    const rows = b.rows.map(r => r.id === 'p1t1' ? { ...r, assigned: ['u3'] } : r.id === 'p1t2' ? { ...r, assigned: ['u2', 'u1'] } : r);
    const [pc] = planDiff(b, { rows, links: b.links });
    expect(pc.tasks).toEqual([{ task_id: 'a', people: ['u3'] }]);
    expect(pc).toMatchObject({ moved: 0, people: 1 });
  });

  it('rows without a plan are never saved', () => {
    const b = buildGantt(data([project(1)]), {});
    const rows = b.rows.map(r => r.id === 'p1t1' ? { ...r, start_date: '2027-01-04' } : r);
    expect(planDiff(b, { rows, links: [] })).toEqual([]);
  });
});

describe('dates', () => {
  it('isoDay and lastDay read the dates of the chart', () => {
    expect(isoDay(new Date(2026, 11, 3, 8, 0))).toBe('2026-12-03');
    expect(isoDay('2026-12-03 00:00')).toBe('2026-12-03');
    expect(isoDay('x')).toBeNull();
    expect(lastDay(new Date(2026, 11, 5))).toBe('2026-12-04');
  });
  it('workdaysBetween counts working days, minus holidays, with a sign', () => {
    expect(workdaysBetween('2026-12-04', '2026-12-08', 5)).toBe(2);      // Fri → Tue: Mon, Tue
    expect(workdaysBetween('2026-12-08', '2026-12-04', 5)).toBe(-2);
    expect(workdaysBetween('2026-12-04', '2026-12-08', 6)).toBe(3);      // with Saturday
    expect(workdaysBetween('2026-12-24', '2026-12-28', 5, new Set(['2026-12-25']))).toBe(1);
  });
});

describe('laneOf', () => {
  const team = [{ id: 'u1', name: 'Ana', full_name: 'Ana Putri' }, { id: 'u2', name: 'Budi S.', full_name: 'Budi Santoso' }];
  it('planned person first, else the Weave PIC as a team member, else a lane for that name, else unassigned', () => {
    expect(laneOf({ assigned: ['u2', 'u1'], pic: 'Ana' }, team)).toBe('u2');
    expect(laneOf({ assigned: [], pic: 'Ana' }, team)).toBe('u1');
    expect(laneOf({ pic: 'Rio' }, team)).toBe('log:Rio');
    expect(laneOf({ pic: '' }, team)).toBe('');
  });
});
