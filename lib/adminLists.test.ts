import { describe, expect, it } from 'vitest';
import { filterPeople, filterProjects, isAdminLike, matchesQuery, orderProjectsTree, projectRow, projectWork } from './adminLists';

const project = (code: string, name: string, company: string, is_active = true, parent_project_id: string | null = null) =>
  ({ id: code, project_code: code, name, company, description: '', is_active, inactive_from: null, parent_project_id });

const projects = [
  project('P-001', 'Gedung Kantor', 'PT Alpha'),
  project('P-002', 'Jembatan Baru', 'CV Beta', false),
  project('P-003', 'Pabrik Semen', 'PT Alpha'),
];

const person = (full_name: string, email: string, role: 'admin' | 'user', dev_access = false) =>
  ({ id: full_name, full_name, email, role, dev_access });

const people = [
  person('Andi', 'andi@example.com', 'admin'),
  person('Budi', 'budi@example.com', 'user'),
  person('Citra', 'citra@example.com', 'user', true),
];

describe('matchesQuery', () => {
  it('ignores case and surrounding spaces', () => {
    expect(matchesQuery(['Gedung Kantor'], '  kantor ')).toBe(true);
    expect(matchesQuery(['Gedung Kantor'], 'pabrik')).toBe(false);
  });
  it('matches everything on an empty query and skips missing fields', () => {
    expect(matchesQuery([undefined, null], '')).toBe(true);
    expect(matchesQuery([undefined], 'x')).toBe(false);
  });
});

describe('filterProjects', () => {
  it('filters by status', () => {
    expect(filterProjects(projects, '', 'active').map(p => p.project_code)).toEqual(['P-001', 'P-003']);
    expect(filterProjects(projects, '', 'inactive').map(p => p.project_code)).toEqual(['P-002']);
    expect(filterProjects(projects, '', 'all')).toHaveLength(3);
  });
  it('searches code, name and company', () => {
    expect(filterProjects(projects, 'p-002', 'all').map(p => p.project_code)).toEqual(['P-002']);
    expect(filterProjects(projects, 'semen', 'all').map(p => p.project_code)).toEqual(['P-003']);
    expect(filterProjects(projects, 'alpha', 'all').map(p => p.project_code)).toEqual(['P-001', 'P-003']);
  });
  it('groups sub-projects / skids under their parent and matches parent searches', () => {
    const skids = [
      project('2260301-2', 'Montreal #2', 'Boccard Life Sciences', true, '2260301'),
      project('2260101', 'IFF', 'PT Essence'),
      project('2260301', 'Montreal', 'Boccard Life Sciences'),
      project('2260301-1', 'Montreal #1', 'Boccard Life Sciences', true, '2260301'),
    ];
    const ordered = orderProjectsTree(skids);
    expect(ordered.map(x => `${x.isChild ? '>' : ''}${x.project.project_code}`)).toEqual(['2260101', '2260301', '>2260301-1', '>2260301-2']);
    expect(filterProjects(skids, '2260301', 'active').map(p => p.project_code).sort()).toEqual(['2260301', '2260301-1', '2260301-2']);
  });
});

describe('people', () => {
  it('treats dev access as admin', () => {
    expect(people.map(isAdminLike)).toEqual([true, false, true]);
  });
  it('filters by role', () => {
    expect(filterPeople(people, '', 'admin').map(p => p.full_name)).toEqual(['Andi', 'Citra']);
    expect(filterPeople(people, '', 'user').map(p => p.full_name)).toEqual(['Budi']);
    expect(filterPeople(people, '', 'all')).toHaveLength(3);
  });
  it('searches name and email', () => {
    expect(filterPeople(people, 'BUDI', 'all').map(p => p.full_name)).toEqual(['Budi']);
    expect(filterPeople(people, 'citra@', 'all').map(p => p.full_name)).toEqual(['Citra']);
  });
});

describe('projectRow (Daftar Proyek, step H1)', () => {
  const p = (over: Partial<ReturnType<typeof project>> = {}) => ({ ...project('2261001', '2261001_TNS_Takasago_Revamping ECW', 'PT. Takasago'), ...over });
  const task = (planned_end: string | null, archived_at: string | null = null) => ({ planned_end, archived_at });

  it('drops the project number the name repeats, and nothing else', () => {
    expect(projectWork(p())).toBe('TNS_Takasago_Revamping ECW');
    expect(projectWork(p({ name: '2261001 - Revamping' }))).toBe('Revamping');
    expect(projectWork(p({ name: 'Henkel_ Ims ts ap small mixer', project_code: '2260801' }))).toBe('Henkel_ Ims ts ap small mixer');
    expect(projectWork(p({ name: '2261001' }))).toBe('2261001');            // a name that is only the number stays
  });

  it('shows no progress until something was reported', () => {
    expect(projectRow(p(), [], 0, '2026-12-08').progress).toBeNull();
    expect(projectRow(p(), [], null, '2026-12-08').progress).toBeNull();
    expect(projectRow(p(), [], 0.12, '2026-12-08').progress).toBe(0.12);
  });

  it('takes the plan finish from the latest live task', () => {
    const r = projectRow(p(), [task('2027-01-25'), task('2027-03-01', '2026-12-01'), task(null), task('2026-12-31')], 0.1, '2026-12-08');
    expect(r.planFinish).toBe('2027-01-25');
    expect(projectRow(p(), [], 0.1, '2026-12-08').planFinish).toBeNull();
  });

  it('status: inactive, done, late, else active', () => {
    expect(projectRow(p({ is_active: false }), [task('2026-01-01')], 0.2, '2026-12-08').status).toBe('inactive');
    expect(projectRow(p(), [task('2026-01-01')], 1, '2026-12-08').status).toBe('done');
    expect(projectRow(p(), [task('2026-12-07')], 0.5, '2026-12-08').status).toBe('late');
    expect(projectRow(p(), [task('2026-12-08')], 0.5, '2026-12-08').status).toBe('active');   // due today is not late yet
    expect(projectRow(p(), [], 0, '2026-12-08').status).toBe('active');
  });
});
