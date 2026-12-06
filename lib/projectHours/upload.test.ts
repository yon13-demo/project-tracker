import { describe, expect, it } from 'vitest';
import { activeSheetProjects, linkFor, notLinkedWarning } from './upload';
import type { PhPayload } from './types';

const weave = [
  { id: 'w1', project_code: '2250908', name: 'IFF Maillard Reactor Tank', company: 'IFF' },
  { id: 'w2', project_code: '2260301', name: 'LOreal Canada Montreal 2x20T', company: "L'Oreal" },
];

describe('linkFor: the Weave project a workbook project belongs to', () => {
  it('uses the link chosen before, matched by name ignoring case and spaces', () => {
    expect(linkFor(' iff ', [{ sheet_name: 'IFF', project_id: 'w1' }], weave)).toEqual({ kind: 'linked', project: weave[0] });
  });
  it('links "<code> - <name>" by itself (Weave\'s Log Harian export names projects that way)', () => {
    expect(linkFor('2260301 - LOreal Canada Montreal 2x20T', [], weave)).toEqual({ kind: 'auto', project: weave[1] });
  });
  it('is not linked otherwise, or when the remembered Weave project no longer exists', () => {
    expect(linkFor('Paragon', [], weave)).toEqual({ kind: 'none', project: null });
    expect(linkFor('Paragon', [{ sheet_name: 'Paragon', project_id: 'gone' }], weave)).toEqual({ kind: 'none', project: null });
  });
});

describe('activeSheetProjects and the "not linked" warning', () => {
  const payload = {
    projects: [{ slot: 1, name: 'Paragon', mgmt_note: null }, { slot: 2, name: 'IFF', mgmt_note: null }, { slot: 3, name: 'Project 3', mgmt_note: null }, { slot: 4, name: 'Logged only', mgmt_note: null }],
    allocations: [{ project_slot: 1, type_slot: 1, hours: 40, remark: null }, { project_slot: 2, type_slot: 2, hours: 80, remark: null }],
    log: [{ row_no: 6, work_date: '2026-11-02', project: 'Logged only', work_type: 'FAT', pic: 'Dina', hours: null, progress: null, done: false, note: null }],
  } as unknown as PhPayload;
  it('keeps projects with allocated hours or log rows', () => {
    expect(activeSheetProjects(payload).map(p => p.name)).toEqual(['Paragon', 'IFF', 'Logged only']);
  });
  it('warns about active projects that are not linked to a Weave project yet', () => {
    const w = notLinkedWarning(activeSheetProjects(payload), [{ sheet_name: 'IFF', project_id: 'w1' }], weave);
    expect(w?.code).toBe('not_linked');
    expect(w?.message).toContain('Paragon, Logged only');
    expect(notLinkedWarning([{ slot: 2, name: 'IFF', mgmt_note: null }], [{ sheet_name: 'IFF', project_id: 'w1' }], weave)).toBeNull();
  });
});
