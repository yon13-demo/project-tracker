import { describe, expect, it } from 'vitest';
import { addDays } from './explorer';
import type { GanttRow } from './rencana';
import { buildDisplayRows, groupIdOfTask, timelineBounds } from '@/components/proyek/rencana/layout';

const d = (iso: string) => new Date(`${iso}T00:00:00`);
const projRow = (id: string, name: string, pid: string): GanttRow => ({
  id, text: name, type: 'project', parent: 0, open: true, progress: 0.5, readonly: true,
  kind: 'project', pic: '', health: 'ON TRACK', project: name, slot: null,
  hours: '10 / 100 h', finish: '2026-12-20', source: 'plan', alloc: 100, actual: 10, project_id: pid,
});
const taskRow = (id: string, parent: string, slot: number, start: string, finish: string, assigned: string[] = []): GanttRow => ({
  id, text: `${slot}. Task ${slot}`, type: 'task', parent, start_date: d(start), end_date: d(addDays(finish, 1)),
  finish, progress: 0.5, kind: 'run', pic: '', health: 'WASPADA', project: 'IFF', slot,
  hours: '5 / 50 h', source: 'plan', task_id: `tid-${id}`, project_id: 'pid-1', alloc: 50, actual: 5, assigned,
});

describe('rencana layout — buildDisplayRows & timelineBounds', () => {
  const members = [{ id: 'u1', name: 'Bagas', full_name: 'Bagas A' }, { id: 'u2', name: 'Kinan', full_name: 'Kinan B' }];
  const nameOf = new Map(members.map(m => [m.id, m.name]));
  const colorOf = new Map([['u1', '#2563eb'], ['u2', '#7c3aed']]);
  const workTypes = [{ slot: 1, name: 'Panel' }, { slot: 2, name: 'IO List' }];

  it('groups by proyek, respects collapse, and rolls up dates', () => {
    const tasks = [
      projRow('p1', 'IFF', 'pid-1'),
      taskRow('p1t1', 'p1', 1, '2026-12-01', '2026-12-05', ['u1']),
      taskRow('p1t2', 'p1', 2, '2026-12-06', '2026-12-12', ['u2']),
    ];
    const open = buildDisplayRows({ tasks, group: 'proyek', members, nameOf, colorOf, workTypes, demoIds: new Set(['pid-1']), shownSet: null, actionSet: null, collapsed: new Set() });
    expect(open.map(r => r.id)).toEqual(['p1', 'p1t1', 'p1t2']);
    expect(open[0].kind === 'group' && open[0].start).toBe('2026-12-01');
    expect(open[0].kind === 'group' && open[0].finish).toBe('2026-12-12');
    expect(open[0].kind === 'group' && open[0].isDemo).toBe(true);

    const closed = buildDisplayRows({ tasks, group: 'proyek', members, nameOf, colorOf, workTypes, demoIds: new Set(), shownSet: null, actionSet: null, collapsed: new Set(['p1']) });
    expect(closed.map(r => r.id)).toEqual(['p1']);
  });

  it('groups by tim and tipe cleanly', () => {
    const tasks = [
      taskRow('p1t1', '0', 1, '2026-12-01', '2026-12-05', ['u1']),
      taskRow('p1t2', '0', 2, '2026-12-06', '2026-12-12', ['u2']),
    ];
    const byTim = buildDisplayRows({ tasks, group: 'tim', members, nameOf, colorOf, workTypes, demoIds: new Set(), shownSet: null, actionSet: null, collapsed: new Set() });
    expect(byTim.filter(r => r.kind === 'group').map(r => r.kind === 'group' ? r.title : '')).toEqual(['Bagas', 'Kinan']);
    const byTipe = buildDisplayRows({ tasks, group: 'tipe', members, nameOf, colorOf, workTypes, demoIds: new Set(), shownSet: null, actionSet: null, collapsed: new Set() });
    expect(byTipe.filter(r => r.kind === 'group').map(r => r.kind === 'group' ? r.title : '')).toEqual(['1. Panel', '2. IO List']);
  });

  it('computes padded timelineBounds around rows, baselines, and today', () => {
    const b = timelineBounds([taskRow('t1', 'p1', 1, '2026-12-10', '2026-12-20')], [], '2026-12-10');
    expect(b.start).toBe('2026-11-26');
    expect(b.end).toBe('2027-03-20');
  });

  it('resolves groupIdOfTask across all grouping modes for scroll-to-row expansion', () => {
    const t = taskRow('p1t1', 'p1', 2, '2026-12-01', '2026-12-05', ['u1']);
    expect(groupIdOfTask(t, 'proyek', members)).toBe('p1');
    expect(groupIdOfTask(t, 'tim', members)).toBe('grp:tim:u1');
    expect(groupIdOfTask(t, 'tipe', members)).toBe('grp:tipe:2');
    expect(groupIdOfTask(t, 'status', members)).toBe('grp:health:WASPADA');
    expect(groupIdOfTask({ ...t, parent: 0 }, 'proyek', members)).toBeNull();
  });
});
