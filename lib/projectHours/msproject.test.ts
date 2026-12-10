import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareWithPlan, findRoots, mapTypes, matchPerson, parseXml, progressOf, readMsProject, revisionOf, type MsTypeRow } from './msproject';

const task = (o: Record<string, string | number | undefined>, extra = '') => `<Task>${Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}${extra}</Task>`;
const link = (uid: number, type = 1, lag = 0) => `<PredecessorLink><PredecessorUID>${uid}</PredecessorUID><Type>${type}</Type><LinkLag>${lag}</LinkLag></PredecessorLink>`;
const base = (s: string, f: string, work = 'PT0H0M0S') => `<Baseline><Number>0</Number><Start>${s}T08:00:00</Start><Finish>${f}T17:00:00</Finish><Work>${work}</Work></Baseline>`;
const text1 = (v: string) => `<ExtendedAttribute><FieldID>188743731</FieldID><Value>${v}</Value></ExtendedAttribute>`;

// A master schedule with two projects; project 2260801 follows the conventions (Text1, Work, resources, baseline),
// "Loreal CAN" does not (no code, split types, hours only on an assignment).
const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Project xmlns="http://schemas.microsoft.com/project"><SaveVersion>14</SaveVersion><Title>Automation Master Schedule</Title>
<LastSaved>2026-12-05T10:00:00</LastSaved>
<Tasks>
${task({ UID: 0, ID: 0, Name: 'Automation Master Schedule', OutlineLevel: 0, WBS: '0', Summary: 1, Start: '2026-01-05T08:00:00', Finish: '2027-02-01T17:00:00' })}
${task({ UID: 1, ID: 1, Name: '2260801_Henkel_ Ims ts ap small mixer', OutlineLevel: 1, WBS: '1', Summary: 1, Start: '2026-09-01T08:00:00', Finish: '2027-01-25T17:00:00' })}
${task({ UID: 2, ID: 2, Name: 'Electrical and Automation Engineering Design', OutlineLevel: 2, WBS: '1.1', Summary: 1, Start: '2026-09-01T08:00:00', Finish: '2027-01-25T17:00:00' })}
${task({ UID: 10, ID: 3, Name: 'Panel Arrangement &amp; Wiring Diagram', OutlineLevel: 3, WBS: '1.1.1', Summary: 0, Start: '2026-09-01T08:00:00', Finish: '2026-09-23T17:00:00', Work: 'PT40H0M0S' }, text1('1') + base('2026-09-01', '2026-09-20', 'PT40H0M0S'))}
${task({ UID: 11, ID: 4, Name: 'IO List & Load List', OutlineLevel: 3, WBS: '1.1.2', Summary: 0, Start: '2026-09-24T08:00:00', Finish: '2026-10-14T17:00:00', Work: 'PT40H0M0S' }, text1('2') + link(10) + base('2026-09-21', '2026-10-10'))}
${task({ UID: 12, ID: 5, Name: 'Fungsi (dinamai ulang)', OutlineLevel: 3, WBS: '1.1.3', Summary: 1, Start: '2026-10-15T08:00:00', Finish: '2026-12-11T17:00:00', Work: 'PT80H0M0S' }, text1('4') + link(11, 3, 9600))}
${task({ UID: 13, ID: 6, Name: 'Narrative', OutlineLevel: 4, WBS: '1.1.3.1', Summary: 0, Start: '2026-10-15T08:00:00', Finish: '2026-11-01T17:00:00', Work: 'PT20H0M0S' })}
${task({ UID: 14, ID: 7, Name: 'PLC Programming', OutlineLevel: 3, WBS: '1.1.4', Summary: 0, Start: '2026-12-14T08:00:00', Finish: '2027-01-01T17:00:00', Work: 'PT160H0M0S' }, link(12))}
${task({ UID: 3, ID: 8, Name: 'Loreal CAN Montreal_2x20T Skid', OutlineLevel: 1, WBS: '2', Summary: 1, Start: '2026-08-21T08:00:00', Finish: '2028-01-20T17:00:00' })}
${task({ UID: 4, ID: 9, Name: 'Electrical and Automation Engineering Design', OutlineLevel: 2, WBS: '2.1', Summary: 1, Start: '2026-08-21T08:00:00', Finish: '2026-12-10T17:00:00' })}
${task({ UID: 20, ID: 10, Name: 'Panel Arrangment', OutlineLevel: 3, WBS: '2.1.1', Summary: 0, Start: '2026-08-21T08:00:00', Finish: '2026-08-27T17:00:00' })}
${task({ UID: 21, ID: 11, Name: 'Wiring Diagram', OutlineLevel: 3, WBS: '2.1.2', Summary: 0, Start: '2026-08-28T08:00:00', Finish: '2026-09-24T17:00:00' }, link(20))}
${task({ UID: 22, ID: 12, Name: 'Functional Analysis', OutlineLevel: 3, WBS: '2.1.3', Summary: 0, Start: '2026-08-21T08:00:00', Finish: '2026-12-10T17:00:00' }, link(21))}
</Tasks>
<Resources><Resource><UID>0</UID></Resource><Resource><UID>1</UID><Name>Kinan</Name></Resource><Resource><UID>2</UID><Name>Bagas</Name></Resource>
<Resource><UID>3</UID><Name>Ijen</Name></Resource></Resources>
<Assignments>
<Assignment><UID>1</UID><TaskUID>10</TaskUID><ResourceUID>1</ResourceUID><Work>PT40H0M0S</Work></Assignment>
<Assignment><UID>2</UID><TaskUID>14</TaskUID><ResourceUID>2</ResourceUID><Work>PT80H0M0S</Work></Assignment>
<Assignment><UID>3</UID><TaskUID>14</TaskUID><ResourceUID>3</ResourceUID><Work>PT80H0M0S</Work></Assignment>
<Assignment><UID>4</UID><TaskUID>22</TaskUID><ResourceUID>-65535</ResourceUID><Work>PT896H0M0S</Work></Assignment>
</Assignments></Project>`;

const team = [
  { id: 'p-kinan', full_name: 'Kinan Kusuma', name: 'Kinan' },
  { id: 'p-bagas', full_name: 'Bagas Wicaksono', name: 'Bagas' },
  { id: 'p-ijl', full_name: 'Ijlaluddin Muhammad', name: 'Ijlaluddin', aliases: ['ijen'] },
];
const slot = (rows: MsTypeRow[], s: number) => rows.find(r => r.slot === s)!;

describe('parseXml', () => {
  it('reads elements, text and entities, and skips the declaration', () => {
    const r = parseXml('<?xml version="1.0"?><a x="1"><b>Fish &amp; chips &lt;3 &#65;&#x42;</b><c/><b>two</b></a>');
    expect(r.name).toBe('a');
    expect(r.children.filter(c => c.name === 'b').map(c => c.text)).toEqual(['Fish & chips <3 AB', 'two']);
    expect(r.children.find(c => c.name === 'c')?.text).toBe('');
  });
  it('refuses what is not XML', () => {
    expect(() => parseXml('PK\u0003\u0004binary')).toThrow();
  });
});

describe('readMsProject', () => {
  const f = readMsProject(XML, 'Automation Master Schedule_R1.xml');
  it('tasks, resources, assignments, revision', () => {
    expect(f.tasks).toHaveLength(13);
    expect(f.title).toBe('Automation Master Schedule');
    expect(f.revision).toBe('R1');
    const t10 = f.tasks.find(t => t.uid === 10)!;
    expect(t10).toMatchObject({ name: 'Panel Arrangement & Wiring Diagram', outline: 3, start: '2026-09-01', finish: '2026-09-23', work: 40, text1: '1', resources: ['Kinan'] });
    expect(t10.baseline).toEqual({ start: '2026-09-01', finish: '2026-09-20', work: 40 });
    expect(f.tasks.find(t => t.uid === 12)!.preds).toEqual([{ uid: 11, type: 'SS', lagDays: 2 }]);
  });
  it('a task without Work takes its assignments\' work', () => {
    expect(f.tasks.find(t => t.uid === 22)!.work).toBe(896);
  });
  it('not an MS Project file', () => {
    expect(() => readMsProject('<a/>', 'x.xml')).toThrow(/MS Project/);
  });
});

describe('findRoots', () => {
  const f = readMsProject(XML, 'x.xml');
  it('the summary whose name starts with the project number comes first', () => {
    expect(findRoots(f, '2260801')[0]).toMatchObject({ uid: 1, byCode: true });
  });
  it('without a match: the summaries a planner can pick from', () => {
    const r = findRoots(f, '2260301');
    expect(r.some(x => x.byCode)).toBe(false);
    expect(r.map(x => x.uid)).toContain(3);
  });
});

describe('mapTypes', () => {
  const f = readMsProject(XML, 'x.xml');
  it('by Weave Tipe (Text1) first, then by name; a type summary counts as the type, its children as detail', () => {
    const m = mapTypes(f, 1, team);
    expect(slot(m.types, 1)).toMatchObject({ start: '2026-09-01', finish: '2026-09-23', hours: 40, people: ['p-kinan'], tasks: [10] });
    expect(slot(m.types, 4)).toMatchObject({ start: '2026-10-15', finish: '2026-12-11', hours: 80, tasks: [12], detail: [13] });
    expect(slot(m.types, 5)).toMatchObject({ hours: 160, people: ['p-bagas', 'p-ijl'], unknown: [] });
    expect(slot(m.types, 6).tasks).toEqual([]);
    expect(m.missing).toEqual([3, 6, 7, 8]);
  });
  it('links between types, with type and lag in working days', () => {
    expect(mapTypes(f, 1, team).links).toEqual([
      { from: 1, to: 2, type: 'FS', lag: 0 }, { from: 2, to: 4, type: 'SS', lag: 2 }, { from: 4, to: 5, type: 'FS', lag: 0 }]);
  });
  it('baseline 0 per type, where the file has one', () => {
    const b = mapTypes(f, 1, team).baseline;
    expect(b).toEqual([{ slot: 1, start: '2026-09-01', finish: '2026-09-20', hours: 40 }, { slot: 2, start: '2026-09-21', finish: '2026-10-10', hours: 0 }]);
  });
  it('a file that splits a type (Montreal): the parts become one type, earliest start to latest finish, hours added', () => {
    const m = mapTypes(f, 3, team);
    expect(slot(m.types, 1)).toMatchObject({ start: '2026-08-21', finish: '2026-09-24', tasks: [20, 21] });
    expect(slot(m.types, 4)).toMatchObject({ hours: 896, tasks: [22] });   // "Functional Analysis"
    expect(m.links).toEqual([{ from: 1, to: 4, type: 'FS', lag: 0 }]);     // the link inside type 1 is not a type link
    expect(m.baseline).toBeNull();
  });
  it('Montreal two-skid XML: maps PLC Program & HMI Program inside sibling Automation Programming summary and ignores Process Item List', () => {
    const skidXml = `<Project xmlns="http://schemas.microsoft.com/project"><Tasks>
${task({ UID: 14, Name: 'Loreal CAN Montreal_2x20T Skid', OutlineLevel: 1, Summary: 1 })}
${task({ UID: 1098, Name: '#1 Skid', OutlineLevel: 2, Summary: 1 })}
${task({ UID: 17, Name: 'Detail Design', OutlineLevel: 3, Summary: 1 })}
${task({ UID: 138, Name: 'Process Engineering', OutlineLevel: 4, Summary: 1 })}
${task({ UID: 684, Name: 'Item List', OutlineLevel: 5, Summary: 0, Start: '2026-08-21T08:00:00', Finish: '2026-08-21T17:00:00' })}
${task({ UID: 20, Name: 'Electrical and Automation Engineering Design', OutlineLevel: 4, Summary: 1 })}
${task({ UID: 693, Name: 'Panel Arrangment', OutlineLevel: 5, Summary: 0, Start: '2026-08-21T08:00:00', Finish: '2026-08-27T17:00:00', PercentComplete: 100 })}
${task({ UID: 692, Name: 'Wiring Diagram', OutlineLevel: 5, Summary: 0, Start: '2026-08-28T08:00:00', Finish: '2026-09-24T17:00:00', PercentComplete: 100 })}
${task({ UID: 696, Name: 'IO list', OutlineLevel: 5, Summary: 0, Start: '2026-09-25T08:00:00', Finish: '2026-10-01T17:00:00', PercentComplete: 100 })}
${task({ UID: 697, Name: 'Item List', OutlineLevel: 5, Summary: 0, Start: '2026-10-02T08:00:00', Finish: '2026-10-08T17:00:00', PercentComplete: 100 })}
${task({ UID: 698, Name: 'Load list', OutlineLevel: 5, Summary: 0, Start: '2026-10-09T08:00:00', Finish: '2026-10-15T17:00:00', PercentComplete: 100 })}
${task({ UID: 694, Name: 'Automation Configuration', OutlineLevel: 5, Summary: 0, Start: '2026-10-16T08:00:00', Finish: '2026-10-22T17:00:00', PercentComplete: 100 })}
${task({ UID: 699, Name: 'Functional Analysis', OutlineLevel: 5, Summary: 0, Start: '2026-12-02T08:00:00', Finish: '2026-12-24T17:00:00', Work: 'PT184H0M0S' })}
${task({ UID: 671, Name: 'Automation Programming', OutlineLevel: 4, Summary: 1, Start: '2027-01-26T08:00:00', Finish: '2027-04-25T17:00:00', Work: 'PT784H0M0S' })}
${task({ UID: 1218, Name: 'HMI Program', OutlineLevel: 5, Summary: 0, Start: '2027-01-26T08:00:00', Finish: '2027-03-08T17:00:00', Work: 'PT336H0M0S' })}
${task({ UID: 1217, Name: 'PLC Program', OutlineLevel: 5, Summary: 0, Start: '2027-03-01T08:00:00', Finish: '2027-04-25T17:00:00', Work: 'PT448H0M0S' })}
${task({ UID: 1092, Name: 'Pre FAT (Internal Boccard)', OutlineLevel: 4, Summary: 0, Start: '2027-04-11T08:00:00', Finish: '2027-04-25T17:00:00' })}
${task({ UID: 996, Name: 'FAT Static in Jakarta', OutlineLevel: 4, Summary: 0, Start: '2027-04-25T08:00:00', Finish: '2027-05-02T17:00:00' })}
${task({ UID: 538, Name: 'Commissioining', OutlineLevel: 3, Summary: 1, Start: '2027-09-22T08:00:00', Finish: '2027-10-17T17:00:00', Work: 'PT472H0M0S' })}
</Tasks></Project>`;
    const m = mapTypes(readMsProject(skidXml, 'master.xml'), 1098, team);
    expect(m.missing).toEqual([]);
    expect(slot(m.types, 3)).toMatchObject({ tasks: [697, 694], start: '2026-10-02', finish: '2026-10-22' });
    expect(slot(m.types, 4)).toMatchObject({ tasks: [699], hours: 184 });
    expect(slot(m.types, 5)).toMatchObject({ tasks: [1217], hours: 448, start: '2027-03-01', finish: '2027-04-25', how: 'name', shared: [] });
    expect(slot(m.types, 6)).toMatchObject({ tasks: [1218], hours: 336, start: '2027-01-26', finish: '2027-03-08', how: 'name', shared: [] });
    expect(slot(m.types, 7)).toMatchObject({ tasks: [996], start: '2027-04-25', finish: '2027-05-02' });
    expect(slot(m.types, 8)).toMatchObject({ tasks: [538], hours: 472, start: '2027-09-22', finish: '2027-10-17' });
  });
});

describe('compareWithPlan', () => {
  const f = readMsProject(XML, 'x.xml');
  const m = mapTypes(f, 1, team);
  it('only the types where the file differs, field by field', () => {
    const plan = [1, 2, 3, 4, 5, 6, 7, 8].map(s => ({ type_slot: s, plan_start: s === 1 ? '2026-09-01' : null, plan_finish: s === 1 ? '2026-09-23' : null,
      allocated: s === 1 ? 40 : s === 5 ? 120 : 0, pics: s === 1 ? ['Kinan Kusuma'] : [] }));
    const d = compareWithPlan(m.types, plan, team);
    expect(d.map(x => x.slot)).toEqual([2, 4, 5]);
    expect(d.find(x => x.slot === 5)!.fields).toEqual(['start', 'finish', 'hours', 'people']);
  });
});

describe('revisionOf', () => {
  it('reads R0, R1 … from the file name', () => {
    expect(revisionOf('Proj Sch LOreal Canada Montreal 20T SMS Skid_R3 111126.xml')).toBe('R3');
    expect(revisionOf('[PLAN] Proj Sch_R0.xml')).toBe('R0');
    expect(revisionOf('plan.xml')).toBeNull();
  });
});

// The real L'Oréal export, when it is on this PC (ms-projects/ is never committed).
const REAL = 'ms-projects/Proj Sch LOreal Canada Montreal 20T SMS Skid_R3 111126.xml';
describe.skipIf(!existsSync(REAL))('the real L\'Oréal R3 export', () => {
  it('reads, finds the two skids\' automation design and maps the split types', () => {
    const f = readMsProject(readFileSync(REAL, 'utf8'), REAL.split('/').pop()!);
    expect(f.tasks.length).toBeGreaterThan(150);
    const roots = findRoots(f, '2260301');
    expect(roots.length).toBeGreaterThan(0);
    const skid = f.tasks.find(t => t.name === '#1 Skid')!;
    const m = mapTypes(f, skid.uid, team);
    expect(slot(m.types, 1).tasks.length).toBe(2);   // Panel Arrangment + Wiring Diagram
    expect(slot(m.types, 4).hours).toBeGreaterThan(0);
  });
});

describe('matchPerson: the names the PM uses', () => {
  const team = [
    { id: 'a', name: 'Ijlaluddin', full_name: 'Ijlaluddin Something', aliases: ['ijen'] },
    { id: 'b', name: 'Muhammad A.', full_name: 'Muhammad Irsyad Anafi' },
    { id: 'c', name: 'Muhammad R.', full_name: 'Muhammad Reza Pratama' },
  ];
  it('an alias from Weave (Ijen = Ijlaluddin) and one word of a full name (Irsyad)', () => {
    expect(matchPerson('Ijen', team)?.id).toBe('a');
    expect(matchPerson('Ijen', team.map(p => ({ ...p, aliases: [] })))).toBeNull();   // without the alias: unknown
    expect(matchPerson('Irsyad', team)?.id).toBe('b');
  });
  it('a word two people share is not a match', () => {
    expect(matchPerson('Muhammad', team)?.id).toBeUndefined();
  });
});

describe('mapTypes: interleaved types', () => {
  it('links both ways between two types (a loop at type level) are dropped; others stay', () => {
    const tk = (o: Record<string, string | number>) => `<Task>${Object.entries(o).map(([k, v]) => k === 'Pred' ? `<PredecessorLink><PredecessorUID>${v}</PredecessorUID><Type>1</Type></PredecessorLink>` : `<${k}>${v}</${k}>`).join('')}</Task>`;
    const xml = `<Project xmlns="http://schemas.microsoft.com/project"><Tasks>
${tk({ UID: 1, Name: 'P', OutlineLevel: 1, Summary: 1 })}
${tk({ UID: 2, Name: 'Wiring Diagram', OutlineLevel: 2, Start: '2026-09-01T08:00:00', Finish: '2026-09-03T17:00:00' })}
${tk({ UID: 3, Name: 'IO list', OutlineLevel: 2, Start: '2026-09-04T08:00:00', Finish: '2026-09-05T17:00:00', Pred: 2 })}
${tk({ UID: 4, Name: 'Item List', OutlineLevel: 2, Start: '2026-09-06T08:00:00', Finish: '2026-09-07T17:00:00', Pred: 3 })}
${tk({ UID: 5, Name: 'Load list', OutlineLevel: 2, Start: '2026-09-08T08:00:00', Finish: '2026-09-09T17:00:00', Pred: 4 })}
</Tasks></Project>`;
    const m = mapTypes(readMsProject(xml, 'x.xml'), 1, []);
    expect(m.links.map(l => `${l.from}->${l.to}`)).toEqual(['1->2']);
  });
});

describe('progressOf and the status date: the weekly meeting in the file (v28)', () => {
  it('% complete weighted by hours; by task when none has hours; first actual start; finish only when all finished', () => {
    expect(progressOf([{ percent: 100, work: 30, actualStart: '2026-11-02', actualFinish: '2026-11-20' }, { percent: 40, work: 10, actualStart: '2026-11-10', actualFinish: null }]))
      .toEqual({ percent: 85, actualStart: '2026-11-02', actualFinish: null });
    expect(progressOf([{ percent: 100, work: 0, actualStart: '2026-11-02', actualFinish: '2026-11-05' }, { percent: 50, work: 0, actualStart: '2026-11-06', actualFinish: '2026-11-09' }]))
      .toEqual({ percent: 75, actualStart: '2026-11-02', actualFinish: '2026-11-09' });
    expect(progressOf([])).toEqual({ percent: null, actualStart: null, actualFinish: null });
  });
  it('the status date: MS Project\'s Status date, else its Current date', () => {
    const x = (extra: string) => readMsProject(`<Project xmlns="http://schemas.microsoft.com/project">${extra}<Tasks></Tasks></Project>`, 'x.xml').statusDate;
    expect(x('<CurrentDate>2026-12-09T08:00:00</CurrentDate>')).toBe('2026-12-09');
    expect(x('<StatusDate>2026-12-05T17:00:00</StatusDate><CurrentDate>2026-12-09T08:00:00</CurrentDate>')).toBe('2026-12-05');
    expect(x('')).toBeNull();
  });
});

describe('Process division XML mapping (v33 — Option B 8 stages)', () => {
  const tk = (o: Record<string, string | number>) =>
    `<Task>${Object.entries(o).map(([k, v]) => k === 'Text2'
      ? `<ExtendedAttribute><FieldID>188743732</FieldID><Value>${v}</Value></ExtendedAttribute>`
      : `<${k}>${v}</${k}>`).join('')}</Task>`;

  const PROC_XML = `<Project xmlns="http://schemas.microsoft.com/project"><Tasks>
${tk({ UID: 1, Name: '2260301_LOreal Montreal', OutlineLevel: 1, Summary: 1 })}
${tk({ UID: 2, Name: 'Process Engineering', OutlineLevel: 2, Summary: 1 })}
${tk({ UID: 3, Name: 'P&ID', OutlineLevel: 3, Start: '2026-08-03T08:00:00', Finish: '2026-08-14T17:00:00', PercentComplete: 100 })}
${tk({ UID: 4, Name: 'Process Description', OutlineLevel: 3, Start: '2026-08-17T08:00:00', Finish: '2026-08-21T17:00:00', PercentComplete: 50 })}
${tk({ UID: 5, Name: 'Item List', OutlineLevel: 3, Start: '2026-08-24T08:00:00', Finish: '2026-08-28T17:00:00' })}
${tk({ UID: 6, Name: 'Calculation', OutlineLevel: 3, Start: '2026-09-01T08:00:00', Finish: '2026-09-04T17:00:00' })}
${tk({ UID: 7, Name: 'Item Specification', OutlineLevel: 3, Start: '2026-09-07T08:00:00', Finish: '2026-09-11T17:00:00' })}
${tk({ UID: 8, Name: 'Automation Engineering', OutlineLevel: 2, Summary: 1 })}
${tk({ UID: 9, Name: 'Item List', OutlineLevel: 3, Start: '2026-10-01T08:00:00', Finish: '2026-10-05T17:00:00' })}
${tk({ UID: 10, Name: 'PID Approval', OutlineLevel: 2, Start: '2026-09-14T08:00:00', Finish: '2026-09-18T17:00:00' })}
${tk({ UID: 11, Name: 'Process Component', OutlineLevel: 2, Start: '2026-09-21T08:00:00', Finish: '2026-10-02T17:00:00' })}
${tk({ UID: 12, Name: 'Commissioning & CIP Validation', OutlineLevel: 2, Start: '2026-11-02T08:00:00', Finish: '2026-11-13T17:00:00' })}
</Tasks></Project>`;

  it('maps all 8 Process Option B stages and ignores Automation Item List', () => {
    const f = readMsProject(PROC_XML, 'proc.xml');
    const m = mapTypes(f, 1, [], undefined, 'process');
    expect(m.missing).toEqual([]);
    expect(slot(m.types, 1).tasks).toEqual([3]);          // P&ID
    expect(slot(m.types, 2).tasks).toEqual([4]);          // Process Description
    expect(slot(m.types, 3).tasks).toEqual([5]);          // Process Item List ONLY (not UID 9 under Automation!)
    expect(slot(m.types, 4).tasks).toEqual([6]);          // Calculation
    expect(slot(m.types, 5).tasks).toEqual([7]);          // Item Specification
    expect(slot(m.types, 6).tasks).toEqual([10]);         // P&ID Approval
    expect(slot(m.types, 7).tasks).toEqual([11]);         // Procurement Technical Support
    expect(slot(m.types, 8).tasks).toEqual([12]);         // Commissioning & Validation
    expect(slot(m.types, 1).percent).toBe(100);
    expect(slot(m.types, 2).percent).toBe(50);
  });

  it('prefers explicit Text2 ("Weave Process") tag over name matching', () => {
    const xml = `<Project xmlns="http://schemas.microsoft.com/project"><Tasks>
${tk({ UID: 1, Name: '2260301_Project', OutlineLevel: 1, Summary: 1 })}
${tk({ UID: 2, Name: 'Custom Hydraulic Study', OutlineLevel: 2, Text2: '4', Start: '2026-09-01T08:00:00', Finish: '2026-09-04T17:00:00' })}
</Tasks></Project>`;
    const f = readMsProject(xml, 'tag.xml');
    expect(f.tasks.find(t => t.uid === 2)?.text2).toBe('4');
    const m = mapTypes(f, 1, [], undefined, 'process');
    expect(slot(m.types, 4).tasks).toEqual([2]);
    expect(slot(m.types, 4).how).toBe('text1');
  });
});
