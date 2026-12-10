import { describe, expect, it } from 'vitest';
import { addDays } from './explorer';
import { isoDay, lastDay, type GanttLink, type GanttRow } from './rencana';
import {
  analyzeSchedule,
  finishFromStart,
  linkMinStart,
  propagateFromTasks,
  shiftWorkdays,
  solveSchedule,
  startFromFinish,
  taskWorkdays,
} from './rencanaSchedule';

const d = (iso: string) => new Date(`${iso}T00:00:00`);
const task = (id: string, start: string, finish: string, extra: Partial<GanttRow> = {}): GanttRow => ({
  id,
  text: id,
  type: 'task',
  parent: 'p1',
  start_date: d(start),
  end_date: d(addDays(finish, 1)),
  finish,
  progress: 0,
  kind: 'next',
  pic: '',
  health: 'ON TRACK',
  project: 'Demo',
  slot: 1,
  hours: '0 / 40 h',
  source: 'plan',
  task_id: `tid-${id}`,
  project_id: 'pid-1',
  ...extra,
});

describe('rencanaSchedule — calendar & link math', () => {
  const hols = new Set(['2026-12-25']);   // Friday holiday

  it('skips weekends and holidays when calculating finish & start', () => {
    // 2026-12-21 is Mon. 5 workdays with Fri 25 Dec holiday => Mon 21, Tue 22, Wed 23, Thu 24, Mon 28
    expect(finishFromStart('2026-12-21', 5, 5, hols)).toBe('2026-12-28');
    expect(startFromFinish('2026-12-28', 5, 5, hols)).toBe('2026-12-21');
    expect(shiftWorkdays('2026-12-24', 1, 5, hols)).toBe('2026-12-28');
  });

  it('computes linkMinStart for FS, SS, FF, SF with lag', () => {
    // Pred: Mon 7 Dec .. Wed 9 Dec (3d)
    expect(linkMinStart('2026-12-07', '2026-12-09', 2, '0', 0, 5, hols)).toBe('2026-12-10');   // FS
    expect(linkMinStart('2026-12-07', '2026-12-09', 2, '0', 2, 5, hols)).toBe('2026-12-14');   // FS +2d (skips Sat/Sun)
    expect(linkMinStart('2026-12-07', '2026-12-09', 2, '1', 1, 5, hols)).toBe('2026-12-08');   // SS +1d
    expect(linkMinStart('2026-12-07', '2026-12-09', 2, '2', 0, 5, hols)).toBe('2026-12-08');   // FF (fin 9 Dec, 2d => 8..9 Dec)
    expect(linkMinStart('2026-12-07', '2026-12-09', 2, '3', 0, 5, hols)).toBe('2026-12-03');   // SF (fin Fri 4 Dec, 2d => 3..4 Dec)
  });

  it('counts working days across split segments', () => {
    const r = task('a', '2026-12-07', '2026-12-18', {
      segments: [{ start: '2026-12-07', finish: '2026-12-08' }, { start: '2026-12-16', finish: '2026-12-18' }],
    });
    expect(taskWorkdays(r, 5, hols)).toBe(5);
  });
});

describe('rencanaSchedule — propagateFromTasks & solveSchedule', () => {
  const opts = { wpw: 5, holidays: new Set<string>() };

  it('pushes successors when predecessor moves past them, while preserving intentional gaps', () => {
    const rows = [
      task('t1', '2026-12-07', '2026-12-11'),   // moved forward to end Fri 11 Dec
      task('t2', '2026-12-10', '2026-12-11'),   // now violated! 2 workdays -> should become Mon 14..Tue 15 Dec
      task('t3', '2026-12-21', '2026-12-22'),   // has intentional gap after t2 -> stays at 21..22 Dec
    ];
    const links: GanttLink[] = [
      { id: 'l1', source: 't1', target: 't2', type: '0', lag: 0 },
      { id: 'l2', source: 't2', target: 't3', type: '0', lag: 0 },
    ];
    const res = propagateFromTasks(rows, links, ['t1'], opts);
    expect(res.movedIds).toEqual(['t2']);
    expect(isoDay(res.rows[1].start_date)).toBe('2026-12-14');
    expect(lastDay(res.rows[1].end_date)).toBe('2026-12-15');
    expect(isoDay(res.rows[2].start_date)).toBe('2026-12-21');
  });

  it('never moves finished (done) tasks during propagation or solve', () => {
    const rows = [
      task('t1', '2026-12-07', '2026-12-15'),
      task('t2', '2026-12-08', '2026-12-10', { kind: 'done', progress: 1 }),
    ];
    const links: GanttLink[] = [{ id: 'l1', source: 't1', target: 't2', type: '0', lag: 0 }];
    const res = solveSchedule(rows, links, opts);
    expect(res.movedIds).toEqual([]);
    expect(isoDay(res.rows[1].start_date)).toBe('2026-12-08');
  });

  it('detects dependency cycles without hanging', () => {
    const rows = [task('t1', '2026-12-07', '2026-12-08'), task('t2', '2026-12-09', '2026-12-10')];
    const links: GanttLink[] = [
      { id: 'l1', source: 't1', target: 't2', type: '0', lag: 0 },
      { id: 'l2', source: 't2', target: 't1', type: '0', lag: 0 },
    ];
    const res = solveSchedule(rows, links, opts);
    expect(res.cycles.length).toBe(2);
    expect(res.movedIds).toEqual([]);
  });

  it('keeps FNLT constraints and records conflicts when a link tries to push past them', () => {
    const rows = [
      task('t1', '2026-12-07', '2026-12-11'),
      task('t2', '2026-12-08', '2026-12-09', { constraint_type: 'fnlt', constraint_date: d('2026-12-11') }),
    ];
    const links: GanttLink[] = [{ id: 'l1', source: 't1', target: 't2', type: '0', lag: 0 }];
    const res = solveSchedule(rows, links, opts);
    expect(res.conflicts.length).toBe(1);
    expect(lastDay(res.rows[1].end_date)).toBe('2026-12-11');
  });

  it('honours ALAP constraint in solveSchedule', () => {
    const rows = [
      task('t1', '2026-12-07', '2026-12-08', { constraint_type: 'alap' }),   // 2 workdays
      task('t2', '2026-12-14', '2026-12-16'),                                // starts Mon 14 Dec
    ];
    const links: GanttLink[] = [{ id: 'l1', source: 't1', target: 't2', type: '0', lag: 0 }];
    const res = solveSchedule(rows, links, opts);
    expect(isoDay(res.rows[0].start_date)).toBe('2026-12-10');   // Thu 10..Fri 11 Dec (just before Mon 14)
    expect(lastDay(res.rows[0].end_date)).toBe('2026-12-11');
  });
});

describe('rencanaSchedule — analyzeSchedule (CPM & slack)', () => {
  const opts = { wpw: 5, holidays: new Set<string>() };

  it('identifies critical path, positive slack, and critical links', () => {
    const rows = [
      task('a', '2026-12-07', '2026-12-11'),   // 5d (Mon-Fri)
      task('b', '2026-12-14', '2026-12-18'),   // 5d -> critical chain ends 18 Dec
      task('c', '2026-12-07', '2026-12-09'),   // 3d parallel -> finishes 18 Dec late -> 7 working days slack
    ];
    const links: GanttLink[] = [{ id: 'l1', source: 'a', target: 'b', type: '0', lag: 0 }];
    const res = analyzeSchedule(rows, links, opts);
    expect(res.cycle).toBe(false);
    expect(res.slack.get('a')).toBe(0);
    expect(res.slack.get('b')).toBe(0);
    expect(res.slack.get('c')).toBe(7);
    expect(res.criticalTasks.has('a')).toBe(true);
    expect(res.criticalTasks.has('b')).toBe(true);
    expect(res.criticalTasks.has('c')).toBe(false);
    expect(res.criticalLinks.has('l1')).toBe(true);
  });

  it('reports negative slack when saved dates violate an FS link', () => {
    const rows = [
      task('a', '2026-12-07', '2026-12-11'),
      task('b', '2026-12-09', '2026-12-11'),   // starts 3 workdays before Mon 14 Dec!
    ];
    const links: GanttLink[] = [{ id: 'l1', source: 'a', target: 'b', type: '0', lag: 0 }];
    const res = analyzeSchedule(rows, links, opts);
    expect(res.slack.get('b')).toBeLessThan(0);
    expect(res.criticalTasks.has('b')).toBe(true);
  });
});
