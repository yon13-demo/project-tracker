import { describe, expect, it } from 'vitest';
import { clockTime, fromAttendanceReply, hoursGap, isClockOpen, leaveLabel, matchAttendanceProject, pickLeave, summarizeDay, type AttendanceProject, type LeaveRow } from './attendance';

const leave = (patch: Partial<LeaveRow>): LeaveRow => ({ leave_type: 'cuti', status: 'approved', worked: false, is_rest_day: false, ...patch });

describe('summarizeDay', () => {
  it('takes span hours, overtime and clock times from one row', () => {
    const d = summarizeDay('2026-11-17', [{ first_in: '2026-11-17T01:36:12+00:00', last_out: '2026-11-17T11:21:45+00:00', regular_hours: '9.76', overtime_hours: 0, tz: 'Asia/Jakarta' }], []);
    expect(d).toMatchObject({ matched: true, hours: 9.76, overtimeHours: 0, firstIn: '2026-11-17T01:36:12+00:00', lastOut: '2026-11-17T11:21:45+00:00', leave: null });
  });
  it('merges several rows: earliest in, latest out, summed hours', () => {
    const d = summarizeDay('2026-11-17', [
      { first_in: '2026-11-17T05:00:00Z', last_out: '2026-11-17T09:00:00Z', regular_hours: 4, overtime_hours: 1, tz: null },
      { first_in: '2026-11-17T01:00:00Z', last_out: '2026-11-17T04:00:00Z', regular_hours: 3, overtime_hours: null, tz: 'Asia/Jakarta' },
    ], []);
    expect(d).toMatchObject({ hours: 7, overtimeHours: 1, firstIn: '2026-11-17T01:00:00Z', lastOut: '2026-11-17T09:00:00Z', tz: 'Asia/Jakarta' });
  });
  it('reports no hours when nobody clocked', () => {
    expect(summarizeDay('2026-11-17', [], []).hours).toBeNull();
    expect(summarizeDay('2026-11-17', [{ first_in: null, last_out: null, regular_hours: 0, overtime_hours: 0, tz: null }], []).hours).toBeNull();
  });
  it('keeps the hours of a day that is clocked in but not yet out', () => {
    expect(summarizeDay('2026-11-17', [{ first_in: '2026-11-17T01:00:00Z', last_out: null, regular_hours: 0, overtime_hours: 0, tz: null }], []).hours).toBe(0);
  });
});

describe('pickLeave', () => {
  it('returns the approved leave type', () => {
    expect(pickLeave([leave({ leave_type: 'sakit' })])).toBe('sakit');
  });
  it('ignores unapproved, worked-through and rest days', () => {
    expect(pickLeave([leave({ status: 'pending' }), leave({ worked: true }), leave({ is_rest_day: true })])).toBeNull();
  });
  it('is null without leave', () => {
    expect(pickLeave([])).toBeNull();
  });
});

describe('hoursGap', () => {
  it('rounds the remainder to half hours', () => {
    expect(hoursGap(9.76, 6)).toBe(4);
    expect(hoursGap(9.2, 6)).toBe(3);
    expect(hoursGap(8, 8)).toBe(0);
    expect(hoursGap(7, 8)).toBe(-1);
  });
  it('is null without attendance hours', () => {
    expect(hoursGap(null, 3)).toBeNull();
  });
});

describe('labels', () => {
  it('names leave types', () => {
    expect(leaveLabel('cuti')).toBe('Cuti');
    expect(leaveLabel('menikah')).toBe('Cuti menikah');
    expect(leaveLabel('dinas_luar')).toBe('Dinas luar');
  });
  it('formats clock time in the location time zone', () => {
    expect(clockTime('2026-11-17T01:36:12+00:00', 'Asia/Jakarta')).toBe('08:36');
    expect(clockTime(null, 'Asia/Jakarta')).toBe('–');
  });
});

describe('fromAttendanceReply', () => {
  it('summarizes a matched reply', () => {
    const d = fromAttendanceReply('2026-11-17', {
      matched: true,
      hours: [{ first_in: '2026-11-17T01:00:00+00:00', last_out: '2026-11-17T10:00:00+00:00', regular_hours: 9, overtime_hours: 0, tz: 'Asia/Jakarta' }],
      leaves: [],
    });
    expect(d).toMatchObject({ matched: true, hours: 9, leave: null });
  });
  it('treats an unmatched or empty reply as not linked', () => {
    expect(fromAttendanceReply('2026-11-17', { matched: false }).matched).toBe(false);
    expect(fromAttendanceReply('2026-11-17', null).matched).toBe(false);
  });
  it('tolerates missing lists', () => {
    expect(fromAttendanceReply('2026-11-17', { matched: true })).toMatchObject({ matched: true, hours: null, leave: null });
  });
});

describe('isClockOpen', () => {
  const day = (firstIn: string | null, lastOut: string | null) => summarizeDay('2026-11-19', firstIn || lastOut ? [{ first_in: firstIn, last_out: lastOut, regular_hours: 0, overtime_hours: 0, tz: null }] : [], []);
  it('is true when clocked in but never out', () => {
    expect(isClockOpen(day('2026-11-19T01:43:00Z', null))).toBe(true);
  });
  it('is false for a complete day or no clocking', () => {
    expect(isClockOpen(day('2026-11-19T01:43:00Z', '2026-11-19T10:00:00Z'))).toBe(false);
    expect(isClockOpen(day(null, null))).toBe(false);
  });
});

describe('department in the attendance reply', () => {
  it('keeps the department when the attendance function sends it', () => {
    expect(fromAttendanceReply('2026-11-17', { matched: true, department: 'Automation', hours: [], leaves: [] }).department).toBe('Automation');
    expect('department' in fromAttendanceReply('2026-11-17', { matched: true, hours: [], leaves: [] })).toBe(false);
  });
});

describe('badge in the attendance reply', () => {
  it('keeps the badge number as text when the attendance function sends it (schema v11 needs it)', () => {
    expect(fromAttendanceReply('2026-11-17', { matched: true, badge: '0002', hours: [], leaves: [] }).badge).toBe('0002');
    expect(fromAttendanceReply('2026-11-17', { matched: true, badge: 2, hours: [], leaves: [] }).badge).toBe('2');
  });
  it('leaves it out when the function does not send one, or sends an empty one', () => {
    expect('badge' in fromAttendanceReply('2026-11-17', { matched: true, hours: [], leaves: [] })).toBe(false);
    expect('badge' in fromAttendanceReply('2026-11-17', { matched: true, badge: '  ', hours: [], leaves: [] })).toBe(false);
  });
});

describe('project in the attendance reply', () => {
  it('parses a library project (normalizing weave_id -> weaveId)', () => {
    const d = fromAttendanceReply('2026-11-17', {
      matched: true,
      project: { weave_id: '11111111-1111-1111-1111-111111111111', code: 'PRJ-2026-001', name: 'Revamping Line 2', typed: false },
      hours: [],
      leaves: [],
    });
    expect(d.project).toEqual({
      weaveId: '11111111-1111-1111-1111-111111111111',
      code: 'PRJ-2026-001',
      name: 'Revamping Line 2',
      typed: false,
    });
  });
  it('parses a typed project with null weaveId and code', () => {
    const d = fromAttendanceReply('2026-11-17', {
      matched: true,
      project: { weave_id: null, code: null, name: '  Site Visit North  ', typed: true },
      hours: [],
      leaves: [],
    });
    expect(d.project).toEqual({ weaveId: null, code: null, name: 'Site Visit North', typed: true });
  });
  it('omits project when null, absent, or missing a name', () => {
    expect(fromAttendanceReply('2026-11-17', { matched: true, project: null, hours: [], leaves: [] }).project).toBeUndefined();
    expect('project' in fromAttendanceReply('2026-11-17', { matched: true, hours: [], leaves: [] })).toBe(false);
    expect(fromAttendanceReply('2026-11-17', { matched: true, project: { weave_id: null, code: 'X', name: '   ', typed: false }, hours: [], leaves: [] }).project).toBeUndefined();
  });
});

describe('matchAttendanceProject', () => {
  const projects = [
    { id: 'p-1', project_code: 'PRJ-001', name: 'Line Alpha', is_active: true },
    { id: 'p-2-old', project_code: 'PRJ-002', name: 'Line Beta', is_active: false },
    { id: 'p-2-new', project_code: 'PRJ-002', name: 'Line Beta', is_active: true },
    { id: 'p-3', project_code: 'PRJ-003', name: 'Packing Skid', is_active: true },
  ];

  it('prefers weaveId over code and name', () => {
    const att: AttendanceProject = { weaveId: 'p-1', code: 'PRJ-003', name: 'Packing Skid', typed: false };
    expect(matchAttendanceProject(projects, att)?.id).toBe('p-1');
  });
  it('falls back to case-insensitive trimmed code and breaks ties toward active rows', () => {
    const att: AttendanceProject = { weaveId: null, code: '  prj-002 ', name: 'Different Name', typed: false };
    expect(matchAttendanceProject(projects, att)?.id).toBe('p-2-new');
  });
  it('falls back to case-insensitive trimmed name when code does not match', () => {
    const att: AttendanceProject = { weaveId: null, code: null, name: '  packing skid  ', typed: true };
    expect(matchAttendanceProject(projects, att)?.id).toBe('p-3');
  });
  it('breaks name ties toward active rows and returns null when unmatched', () => {
    const att: AttendanceProject = { weaveId: null, code: null, name: 'line beta', typed: true };
    expect(matchAttendanceProject(projects, att)?.id).toBe('p-2-new');
    expect(matchAttendanceProject(projects, { weaveId: null, code: 'NOPE', name: 'Unknown Site', typed: true })).toBeNull();
    expect(matchAttendanceProject(projects, null)).toBeNull();
  });
});
