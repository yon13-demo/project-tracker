import { describe, expect, it } from 'vitest';
import { mapTypes, readMsProject } from './msproject';
import { signedWorkdays, writeMsProject, type WriteOptions } from './msprojectWrite';

const task = (o: Record<string, string | number | undefined>, extra = '') => `<Task>${Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}${extra}</Task>`;
const text1 = (v: string) => `<ExtendedAttribute><FieldID>188743731</FieldID><Value>${v}</Value></ExtendedAttribute>`;
// One project, as MS Project writes it: Duration on each task, an "Automation Programming" task for PLC + HMI (template),
// a placeholder assignment, a non-Automation resource that must stay.
const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Project xmlns="http://schemas.microsoft.com/project"><SaveVersion>14</SaveVersion><Name>x.xml</Name><Title>Henkel</Title>
<DefaultStartTime>08:00:00</DefaultStartTime><DefaultFinishTime>17:00:00</DefaultFinishTime><MinutesPerDay>480</MinutesPerDay>
<ExtendedAttributes><ExtendedAttribute><FieldID>188743731</FieldID><FieldName>Text1</FieldName></ExtendedAttribute></ExtendedAttributes>
<Tasks>
${task({ UID: 0, ID: 0, Name: 'Henkel', OutlineLevel: 0, Summary: 1, Start: '2026-09-01T08:00:00', Finish: '2026-12-31T17:00:00' })}
${task({ UID: 1, ID: 1, Name: '2260801_Henkel_ Ims ts ap small mixer', OutlineLevel: 1, Summary: 1, Start: '2026-09-01T08:00:00', Finish: '2026-12-31T17:00:00' })}
${task({ UID: 2, ID: 2, Name: 'Electrical and Automation Engineering Design', OutlineLevel: 2, Summary: 1, Start: '2026-09-01T08:00:00', Finish: '2026-10-30T17:00:00' })}
${task({ UID: 10, ID: 3, Name: 'Panel Arrangement &amp; Wiring Diagram', OutlineLevel: 3, Summary: 0, Start: '2026-09-01T08:00:00', Finish: '2026-09-14T17:00:00', Duration: 'PT80H0M0S', ConstraintType: 0, CalendarUID: -1, LevelAssignments: 1 }, text1('1'))}
${task({ UID: 11, ID: 4, Name: 'IO List & Load List', OutlineLevel: 3, Summary: 0, Start: '2026-09-15T08:00:00', Finish: '2026-09-21T17:00:00', Duration: 'PT40H0M0S', ConstraintType: 0, LevelAssignments: 1 },
  '<PredecessorLink><PredecessorUID>10</PredecessorUID><Type>1</Type></PredecessorLink>')}
${task({ UID: 12, ID: 5, Name: 'Automation Programming', OutlineLevel: 2, Summary: 0, Start: '2026-10-01T08:00:00', Finish: '2026-10-28T17:00:00', Duration: 'PT160H0M0S', ConstraintType: 0, LevelAssignments: 1 })}
</Tasks>
<Resources><Resource><UID>0</UID><ID>0</ID><Type>1</Type></Resource><Resource><UID>1</UID><ID>1</ID><Name>Kinan</Name></Resource><Resource><UID>2</UID><ID>2</ID><Name>PM</Name></Resource></Resources>
<Assignments>
<Assignment><UID>1</UID><TaskUID>10</TaskUID><ResourceUID>1</ResourceUID><Work>PT80H0M0S</Work></Assignment>
<Assignment><UID>2</UID><TaskUID>10</TaskUID><ResourceUID>2</ResourceUID><Work>PT8H0M0S</Work></Assignment>
<Assignment><UID>3</UID><TaskUID>11</TaskUID><ResourceUID>-65535</ResourceUID><Work>PT0H0M0S</Work></Assignment>
</Assignments></Project>`;

const none = new Set<string>();
const opts: WriteOptions = { dates: true, deadline: true, people: true, progress: false, tag: true, wpw: 5, holidays: none,
  automation: ['Kinan', 'Bagas', 'Ijlaluddin'] };
const f = readMsProject(XML, 'Henkel_R1.xml');
const m = mapTypes(f, 1, []);
const bySlot = Object.fromEntries(m.types.map(r => [r.slot, r.tasks]));
const ppl = (...n: string[]) => n.map(name => ({ name, full_name: `${name} Test` }));
const weave = [
  { slot: 1, start: '2026-09-08', finish: '2026-09-23', hours: 96, people: ppl('Bagas'), deadline: '2026-09-25', progress: 0.5 },
  { slot: 2, start: '2026-09-15', finish: '2026-09-21', hours: 40, people: [], deadline: null, progress: 0 },
  { slot: 5, start: '2026-10-01', finish: '2026-10-21', hours: 60, people: ppl('Ijlaluddin'), deadline: null, progress: 0 },
  { slot: 6, start: '2026-10-05', finish: '2026-10-28', hours: 40, people: ppl('Bagas'), deadline: null, progress: 0 },
];
const run = () => writeMsProject(XML, f, [{ label: 'Henkel', root: 1, tasksBySlot: bySlot, weave }], opts);

describe('writeMsProject: Weave into the PM\'s own file', () => {
  it('the import found PLC + HMI in "Automation Programming" (template), so both are written to that one task', () => {
    expect(bySlot[5]).toEqual([12]);
    expect(bySlot[6]).toEqual([12]);
  });
  it('a moved type: new start (Start No Earlier Than, as MS Project does), finish and duration in working days', () => {
    const { xml } = run();
    const g = readMsProject(xml, 'out.xml');
    const t10 = g.tasks.find(t => t.uid === 10)!;
    expect([t10.start, t10.finish, t10.durationH]).toEqual(['2026-09-08', '2026-09-23', 96]);   // 8–23 Sep = 12 working days
    expect(xml).toMatch(/<UID>10<\/UID>[\s\S]*?<ConstraintType>4<\/ConstraintType><CalendarUID>-1<\/CalendarUID><ConstraintDate>2026-09-08T08:00:00<\/ConstraintDate><Deadline>2026-09-25T17:00:00<\/Deadline><LevelAssignments>/);
  });
  it('an unchanged type is not touched at all (tag and columns off; on, it only gets those)', () => {
    const { xml } = writeMsProject(XML, f, [{ label: 'Henkel', root: 1, tasksBySlot: bySlot, weave }], { ...opts, tag: false, columns: false });
    const block = (s: string) => /<Task><UID>11<\/UID>[\s\S]*?<\/Task>/.exec(s)![0];
    expect(block(xml)).toBe(block(XML));
  });
  it('two types on one task: the earliest start to the latest finish, their hours and PICs together', () => {
    const g = readMsProject(run().xml, 'out.xml');
    const t12 = g.tasks.find(t => t.uid === 12)!;
    expect([t12.start, t12.finish]).toEqual(['2026-10-01', '2026-10-28']);
    expect(t12.resources.sort()).toEqual(['Bagas', 'Ijlaluddin']);
    expect(t12.work).toBe(100);
  });
  it('PICs: Weave\'s replace the Automation people, others stay; missing people become resources; hours = allocated', () => {
    const { xml, changes } = run();
    const g = readMsProject(xml, 'out.xml');
    const t10 = g.tasks.find(t => t.uid === 10)!;
    expect(t10.resources.sort()).toEqual(['Bagas', 'PM']);        // Kinan (Automation) replaced, PM kept
    expect(g.resources.map(r => r.name)).toEqual(['Kinan', 'PM', 'Bagas', 'Ijlaluddin']);
    expect(xml).toContain('<Resource><UID>3</UID><ID>3</ID><Name>Bagas</Name><Type>1</Type>');
    expect(changes.find(c => c.uid === 10 && c.field === 'PIC')).toMatchObject({ from: 'Kinan, PM', to: 'Bagas' });
    // 96 h for Bagas over 12 days of 8 h = 100 % units
    expect(xml).toMatch(/<TaskUID>10<\/TaskUID><ResourceUID>3<\/ResourceUID><Finish>2026-09-23T17:00:00<\/Finish><Start>2026-09-08T08:00:00<\/Start><Units>1\.000<\/Units><Work>PT96H0M0S<\/Work>/);
  });
  it('a type without a PIC keeps its assignments (here the placeholder) and says so only when it has hours', () => {
    const { xml } = run();
    expect(xml).toContain('<Assignment><UID>3</UID><TaskUID>11</TaskUID><ResourceUID>-65535</ResourceUID>');
  });
  it('Text1 "Weave Tipe": the type number(s) on the mapped tasks, and the column named', () => {
    const { xml } = run();
    const g = readMsProject(xml, 'out.xml');
    expect(g.tasks.find(t => t.uid === 12)!.text1).toBe('5,6');
    expect(xml).toContain('<FieldName>Text1</FieldName><Alias>Weave Tipe</Alias>');
    // the next import maps by number, no guessing
    const m2 = mapTypes(g, 1, []);
    expect(m2.types.find(r => r.slot === 5)).toMatchObject({ tasks: [12], how: 'text1' });
  });
  it('what changed, field by field, for the preview', () => {
    const { changes } = run();
    expect(changes.filter(c => c.uid === 10).map(c => c.field)).toEqual(['mulai', 'selesai', 'durasi', 'tenggat', 'PIC', 'jam']);
  });
  it('signed working days', () => {
    expect(signedWorkdays('2026-09-01', '2026-09-08', 5, none)).toBe(5);
    expect(signedWorkdays('2026-09-08', '2026-09-01', 5, none)).toBe(-5);
    expect(signedWorkdays('2026-09-05', '2026-09-07', 5, none)).toBe(0);   // Saturday → Monday
  });
});

describe('work already done in MS Project stays', () => {
  const started = XML.replace('<Task><UID>10</UID>', '<Task><UID>10</UID>').replace(
    '<Duration>PT80H0M0S</Duration><ConstraintType>0</ConstraintType><CalendarUID>-1</CalendarUID>',
    '<Duration>PT80H0M0S</Duration><ActualStart>2026-09-01T08:00:00</ActualStart><ConstraintType>0</ConstraintType><CalendarUID>-1</CalendarUID>')
    .replace('<Assignment><UID>1</UID><TaskUID>10</TaskUID><ResourceUID>1</ResourceUID><Work>PT80H0M0S</Work></Assignment>',
      '<Assignment><UID>1</UID><TaskUID>10</TaskUID><ResourceUID>1</ResourceUID><ActualStart>2026-09-01T08:00:00</ActualStart><ActualWork>PT16H0M0S</ActualWork><Work>PT80H0M0S</Work></Assignment>');
  const g = readMsProject(started, 'x.xml');
  const res = writeMsProject(started, g, [{ label: 'Henkel', root: 1, tasksBySlot: Object.fromEntries(mapTypes(g, 1, []).types.map(r => [r.slot, r.tasks])), weave }], opts);
  it('a task started in MS Project keeps its dates and its people (MS Project would drop its progress); the note says so', () => {
    const t10 = readMsProject(res.xml, 'o.xml').tasks.find(t => t.uid === 10)!;
    expect([t10.start, t10.finish]).toEqual(['2026-09-01', '2026-09-14']);
    expect(t10.resources.sort()).toEqual(['Kinan', 'PM']);
    expect(/<Task><UID>10<\/UID>[\s\S]*?<\/Task>/.exec(res.xml)![0]).not.toContain('<ConstraintType>4</ConstraintType>');
    expect(res.xml).toContain('<Assignment><UID>1</UID><TaskUID>10</TaskUID><ResourceUID>1</ResourceUID><ActualStart>');
    expect(res.notes.some(n => n.includes('sudah berjalan di MS Project'))).toBe(true);
  });
  it('… and Weave\'s plan for it is in the Weave columns', () => {
    const b = /<Task><UID>10<\/UID>[\s\S]*?<\/Task>/.exec(res.xml)![0];
    expect(b).toContain('<FieldID>188743970</FieldID><Value>2026-09-08T08:00:00</Value>');
    expect(b).toContain('<FieldID>188743750</FieldID><Value>Bagas</Value>');
  });
});

describe('the Weave columns', () => {
  it('every mapped task: Weave Mulai / Selesai / PIC / Jam, named in the file', () => {
    const { xml } = run();
    const b = /<Task><UID>12<\/UID>[\s\S]*?<\/Task>/.exec(xml)![0];
    expect(b).toContain('<FieldID>188743970</FieldID><Value>2026-10-01T08:00:00</Value>');
    expect(b).toContain('<FieldID>188743971</FieldID><Value>2026-10-28T17:00:00</Value>');
    expect(b).toContain('<FieldID>188743750</FieldID><Value>Ijlaluddin, Bagas</Value>');
    expect(b).toContain('<FieldID>188743986</FieldID><Value>100</Value>');
    for (const a of ['Weave Tipe', 'Weave Mulai', 'Weave Selesai', 'Weave PIC', 'Weave Jam']) expect(xml).toContain(`<Alias>${a}</Alias>`);
  });
});

describe('writeMsProject: what MS Project keeps (review J1-J2 MUST, master schedule 9 Dec)', () => {
  const asg = (xml: string, uid: number) => new RegExp(`<Assignment><UID>${uid}</UID>[\\s\\S]*?</Assignment>`).exec(xml)?.[0] ?? '';
  it('a PIC with 0 hours: no assignment, the people on the task untouched (no made-up hours, no 0-day task); a note', () => {
    const w0 = weave.map(w => (w.slot === 1 ? { ...w, hours: 0 } : w));
    const { xml, notes, changes } = writeMsProject(XML, f, [{ label: 'Henkel', root: 1, tasksBySlot: bySlot, weave: w0 }], opts);
    expect(asg(xml, 1)).toMatch(/<ResourceUID>1<\/ResourceUID>/);                 // Kinan stays on task 10
    expect(xml).not.toMatch(/<TaskUID>10<\/TaskUID><ResourceUID>(?!1<|2<)/);       // nobody added to it
    expect(xml).not.toMatch(/<Units>1\.000<\/Units><\/Assignment>/);
    expect(changes.some(c => c.uid === 10 && c.field === 'PIC')).toBe(false);
    expect(notes.some(n => /tipe 1: PIC Bagas tanpa jam di Weave/.test(n))).toBe(true);
  });
  it('a moved task keeps its other people: their assignment gets the new dates and Work for the new length', () => {
    // PIC changes off: the moved type keeps Kinan (80 h) and the PM (8 h) on task 10, now 12 working days
    const { xml } = writeMsProject(XML, f, [{ label: 'Henkel', root: 1, tasksBySlot: bySlot, weave }], { ...opts, people: false });
    expect(asg(xml, 1)).toMatch(/<Start>2026-09-08T08:00:00<\/Start>/);
    expect(asg(xml, 1)).toMatch(/<Finish>2026-09-23T17:00:00<\/Finish>/);
    expect(asg(xml, 1)).toMatch(/<Work>PT96H0M0S<\/Work>/);       // Units 1 (none written) × 12 days × 8 h
    expect(asg(xml, 3)).toBe(asg(XML, 3));                         // a task that did not move: untouched
  });
  it('a task MS Project will keep after its predecessor: a note says so', () => {
    // IO List (11) follows Panel (10); Weave starts IO List on 15 Sep while Panel now ends on 23 Sep
    const w2 = weave.map(w => (w.slot === 2 ? { ...w, start: '2026-09-16', finish: '2026-09-22' } : w));
    const { notes } = writeMsProject(XML, f, [{ label: 'Henkel', root: 1, tasksBySlot: bySlot, weave: w2 }], opts);
    expect(notes.some(n => /IO List & Load List: di MS Project mulai setelah "Panel Arrangement & Wiring Diagram"/.test(n))).toBe(true);
  });
});

describe('writeMsProject: a manually scheduled summary holds its tasks', () => {
  it('a task moved before the start of a manual summary above it: a note says MS Project will not start it earlier', () => {
    const X2 = XML.replace('<Name>2260801_Henkel_ Ims ts ap small mixer</Name><OutlineLevel>1</OutlineLevel><Summary>1</Summary><Start>2026-09-01T08:00:00</Start>',
      '<Name>2260801_Henkel_ Ims ts ap small mixer</Name><OutlineLevel>1</OutlineLevel><Summary>1</Summary><Manual>1</Manual><Start>2026-09-10T08:00:00</Start>');
    expect(X2).not.toBe(XML);
    const f2 = readMsProject(X2, 'x.xml');
    const { notes } = writeMsProject(X2, f2, [{ label: 'Henkel', root: 1, tasksBySlot: bySlot, weave }], opts);
    expect(notes.some(n => /Panel Arrangement & Wiring Diagram: di MS Project ada di bawah "2260801_Henkel_ Ims ts ap small mixer" yang dijadwalkan manual mulai 2026-09-10/.test(n))).toBe(true);
  });
});

describe('writeMsProject: Process division writes Text2 ("Weave Process") without touching Text1', () => {
  it('tags mapped Process tasks into FieldID 188743732 (Text2) with alias "Weave Process"', () => {
    const res = writeMsProject(XML, f, [{ label: 'Henkel', root: 1, tasksBySlot: { 1: [11] }, weave: [
      { slot: 1, start: '2026-09-08', finish: '2026-09-23', hours: 80, people: [], deadline: null, progress: 0.5 },
    ] }], { ...opts, discipline: 'process', people: false });
    const t11 = /<Task><UID>11<\/UID>[\s\S]*?<\/Task>/.exec(res.xml)![0];
    expect(t11).toContain('<FieldID>188743732</FieldID><Value>1</Value>');
    expect(t11).not.toContain('<FieldID>188743731</FieldID>');
    expect(res.xml).toContain('<Alias>Weave Process</Alias>');
  });
});
