import { describe, expect, it } from 'vitest';
import { readMsProject } from './msproject';
import { detectSkidSplits, differs, fileParts, matchProjects, outName, weaveTypes } from './mppSync';

const task = (o: Record<string, string | number>) => `<Task>${Object.entries(o).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</Task>`;
// A master schedule: Henkel with its number, L'Oréal Montreal without (two skids), Egypt without.
const XML = `<Project xmlns="http://schemas.microsoft.com/project"><Tasks>
${task({ UID: 0, Name: 'Automation Master Schedule', OutlineLevel: 0, Summary: 1 })}
${task({ UID: 1, Name: '2260801_Henkel_ Ims ts ap small mixer', OutlineLevel: 1, Summary: 1 })}
${task({ UID: 2, Name: 'Loreal CAN Montreal_2x20T Skid', OutlineLevel: 1, Summary: 1 })}
${task({ UID: 3, Name: '#1 Skid', OutlineLevel: 2, Summary: 1 })}
${task({ UID: 4, Name: '#2 Skid', OutlineLevel: 2, Summary: 1 })}
${task({ UID: 5, Name: 'Detail Design', OutlineLevel: 2, Summary: 1 })}
${task({ UID: 6, Name: 'Loreal Egypt Revamping for Aminolat Passport', OutlineLevel: 1, Summary: 1 })}
</Tasks></Project>`;
const f = readMsProject(XML, 'master.xml');
const projects = [
  { id: 'p-henkel', code: '2260801', name: 'Henkel_ Ims ts ap small mixer', company: 'PT. Henkel Indonesia' },
  { id: 'p-mtl1', code: '2260301', name: "L'Oreal Montreal #1", company: "L'Oreal Canada" },
  { id: 'p-mtl2', code: '2260302', name: "L'Oreal Montreal #2", company: "L'Oreal Canada" },
  { id: 'p-egypt', code: '2250601', name: 'Egypt Aminolat Passport', company: "L'Oreal Egypt" },
];

describe('fileParts: what can be a project', () => {
  it('level-1 summaries and the skids under them; not ordinary summaries', () => {
    expect(fileParts(f).map(p => p.name)).toEqual(['2260801_Henkel_ Ims ts ap small mixer', 'Loreal CAN Montreal_2x20T Skid',
      'Loreal Egypt Revamping for Aminolat Passport', '#1 Skid', '#2 Skid']);
  });
});

describe('matchProjects', () => {
  it('by number first, then by the name Weave remembered, then by words in the name', () => {
    const m = matchProjects(f, projects, [{ project_id: 'p-mtl1', code: '2260301', root_name: '#1 Skid', picks: {} }]);
    expect(m.map(x => [x.rootName, x.project?.id, x.how])).toEqual([
      ['2260801_Henkel_ Ims ts ap small mixer', 'p-henkel', 'kode'],
      ['Loreal Egypt Revamping for Aminolat Passport', 'p-egypt', 'nama'],
      ['#1 Skid', 'p-mtl1', 'diingat'],
      ['#2 Skid', 'p-mtl2', 'nama'],      // the skids are the projects; the Montreal summary is not matched as a whole
    ]);
  });
  it('a number alone is not enough: the names must agree (master schedule 9 Dec: 260101_Paragon vs IFF 2260101)', () => {
    const g = readMsProject(XML.replace('2260801_Henkel_ Ims ts ap small mixer', '260101_Paragon_Mixing 10T'), 'x.xml');
    const ps = [...projects, { id: 'p-iff', code: '2260101', name: 'IFF', company: 'PT. Essence Indonesia' }, { id: 'p-par', code: '2260704', name: 'Paragon', company: 'PT. Paragon Technology and Innovation' }];
    expect(matchProjects(g, ps, [])[0]).toMatchObject({ rootName: '260101_Paragon_Mixing 10T', how: 'nama', project: { id: 'p-par' } });
  });
  it('a number without its first digit still matches (250908 = 2250908)', () => {
    const g = readMsProject(XML.replace('2260801_Henkel', '260801_Henkel'), 'x.xml');
    expect(matchProjects(g, projects, [])[0]).toMatchObject({ how: 'kode', project: { id: 'p-henkel' } });
  });
});

describe('weaveTypes: Weave\'s plan as rows for the file', () => {
  it('dates, hours, PICs named as the team names them, deadline = baseline finish', () => {
    const rows = weaveTypes({
      plan: { version: 3 },
      tasks: [{ task_id: 't4', type_slot: 4, start: '2026-09-24', finish: '2026-11-04', allocated_hours: 300, progress: 0.25 }],
      people: [{ task_id: 't4', profile_id: 'u-b', name: 'Bagas Wicaksono' }],
      baseline: { tasks: [{ task_id: 't4', type_slot: 4, finish: '2026-10-30' }] },
    }, [{ id: 'u-b', name: 'Bagas', full_name: 'Bagas Wicaksono' }]);
    expect(rows).toEqual([{ slot: 4, start: '2026-09-24', finish: '2026-11-04', hours: 300, people: [{ name: 'Bagas', full_name: 'Bagas Wicaksono' }], deadline: '2026-10-30', progress: 0.25 }]);
  });
});

describe('differs and outName', () => {
  const ms = { slot: 4, name: 'Function Analysis', start: '2026-09-17', finish: '2026-10-21', hours: 280, people: [], names: [], unknown: [], tasks: [699], detail: [], fileNames: [], how: 'name' as const, shared: [], percent: null, actualStart: null, actualFinish: null };
  it('dates, hours and PICs, each only when Weave has something else', () => {
    expect(differs(ms, { slot: 4, start: '2026-09-17', finish: '2026-10-21', hours: 280, people: [], deadline: null, progress: 0 }, () => '')).toEqual([]);
    expect(differs(ms, { slot: 4, start: '2026-09-24', finish: '2026-11-04', hours: 300, people: [{ name: 'Bagas', full_name: 'B' }], deadline: null, progress: 0 }, () => '')).toEqual(['tanggal', 'jam', 'PIC']);
  });
  it('the download never overwrites the PM\'s own file', () => {
    expect(outName('Proj Sch Henkel_R1.xml', '2026-12-08')).toBe('Proj Sch Henkel_R1_Weave_20261208.xml');
  });
});

describe('detectSkidSplits (Opsi A sub-projects)', () => {
  it('detects missing #1/#2 skid sub-projects under one parent Weave project', () => {
    const oneParent = [
      { id: 'p-henkel', code: '2260801', name: 'Henkel_ Ims ts ap small mixer', company: 'PT. Henkel Indonesia' },
      { id: 'p-mtl', code: '2260301', name: 'Montreal', company: 'Boccard Life Sciences, Inc' },
    ];
    const splits = detectSkidSplits(f, oneParent);
    expect(splits).toHaveLength(1);
    expect(splits[0].parent.code).toBe('2260301');
    expect(splits[0].skids.map(s => ({ code: s.code, name: s.name, exists: s.exists }))).toEqual([
      { code: '2260301-1', name: 'Montreal #1', exists: false },
      { code: '2260301-2', name: 'Montreal #2', exists: false },
    ]);
  });
  it('returns nothing once both skid sub-projects already exist in Weave', () => {
    expect(detectSkidSplits(f, projects)).toEqual([]);
  });
  it('skips a stale remembered L1 parent mapping once child skid sub-projects exist', () => {
    const withSplit = [
      { id: 'p-mtl', code: '2260301', name: 'LOreal Canada Montreal 2x20T', company: "L'Oreal Canada", parent_project_id: null },
      { id: 'p-mtl1', code: '2260301-1', name: 'LOreal Canada Montreal 2x20T #1', company: "L'Oreal Canada", parent_project_id: 'p-mtl' },
      { id: 'p-mtl2', code: '2260301-2', name: 'LOreal Canada Montreal 2x20T #2', company: "L'Oreal Canada", parent_project_id: 'p-mtl' },
    ];
    const staleMap = [{ project_id: 'p-mtl', code: '2260301', root_name: 'Loreal CAN Montreal_2x20T Skid', picks: {} }];
    const m = matchProjects(f, withSplit, staleMap);
    expect(m.map(x => [x.rootName, x.project?.code])).toEqual([
      ['#1 Skid', '2260301-1'],
      ['#2 Skid', '2260301-2'],
    ]);
  });
});
