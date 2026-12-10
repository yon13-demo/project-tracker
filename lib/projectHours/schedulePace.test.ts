import { describe, expect, it } from 'vitest';
import { fmtSignedHours, fmtSignedPct, paceBadge, planPace, projectPlanPace, workdaysCount } from './schedulePace';

describe('workdaysCount', () => {
  it('counts Mon–Fri inclusive accurately across weekdays, weekends, and multi-week spans', () => {
    expect(workdaysCount('2026-12-07', '2026-12-11')).toBe(5); // Mon..Fri
    expect(workdaysCount('2026-12-08', '2026-12-14')).toBe(5); // Tue..Mon (skips Sat+Sun)
    expect(workdaysCount('2026-12-08', '2026-12-10')).toBe(3); // Tue..Thu
    expect(workdaysCount('2026-10-17', '2026-10-18')).toBe(0); // Sat..Sun
    expect(workdaysCount('2026-12-02', '2026-12-24')).toBe(17); // Montreal FA
    expect(workdaysCount('2026-12-02', '2026-12-10')).toBe(7);
    expect(workdaysCount('2026-12-10', '2026-12-05')).toBe(0); // reversed
  });
});

describe('planPace', () => {
  it('flags behind_crit (>15% lag) with planned & deficit hours mid-window (Montreal FA)', () => {
    const pc = planPace({
      plan_start: '2026-12-02', plan_finish: '2026-12-24', allocated: 184, progress: 0, status: 'Belum Mulai',
    }, '2026-12-10');
    expect(pc.hasPlan).toBe(true);
    expect(pc.useCal).toBe(false);
    expect(pc.elapsedDays).toBe(7);
    expect(pc.totalDays).toBe(17);
    expect(pc.planPct).toBeCloseTo(7 / 17, 4);
    expect(Math.round(pc.planHours!)).toBe(76);
    expect(Math.round(pc.varHours!)).toBe(-76);
    expect(pc.state).toBe('behind_crit');
    expect(paceBadge(pc)).toEqual({ label: 'Tertinggal −41%', delta: '−76 h', tone: 'bad' });
  });

  it('respects 5% tolerance so −2% stays on_pace (Paragon FA)', () => {
    const pc = planPace({
      plan_start: '2026-11-30', plan_finish: '2026-12-14', allocated: 80, progress: 0.8, status: 'Berjalan',
    }, '2026-12-10');
    expect(pc.elapsedDays).toBe(9);
    expect(pc.totalDays).toBe(11);
    expect(pc.state).toBe('on_pace');
    expect(paceBadge(pc).tone).toBe('ok');
  });

  it('flags behind_warn between −5% and −15% (IFF HMI using aligned MPP %)', () => {
    const pc = planPace({
      plan_start: '2026-01-08', plan_finish: '2026-12-18', allocated: 2760,
      progress: 0.8, mpp_pct: 0.9, mpp_pct_date: '2026-12-09', status: 'Berjalan',
    }, '2026-12-10');
    expect(pc.effPct).toBe(0.9);
    expect(pc.state).toBe('behind_warn');
    expect(pc.varHours!).toBeLessThan(-180);
    expect(paceBadge(pc).tone).toBe('warn');
  });

  it('sets Plan 100% after finish and computes exact overdue deficit hours (Paragon FAT)', () => {
    const pc = planPace({
      plan_start: '2026-12-01', plan_finish: '2026-12-02', allocated: 16,
      progress: 0.5, mpp_pct: 0.67, mpp_pct_date: '2026-12-09', status: 'Berjalan',
    }, '2026-12-10');
    expect(pc.planPct).toBe(1);
    expect(pc.planHours).toBe(16);
    expect(pc.daysOverdue).toBe(8);
    expect(pc.state).toBe('overdue');
    expect(Math.round(pc.varHours!)).toBe(-5);
    expect(paceBadge(pc)).toEqual({ label: 'Lewat 8 hr', delta: '−5 h', tone: 'bad' });
  });

  it('falls back to calendar days for weekend-only tasks (IFF FAT Sat–Sun)', () => {
    const pc = planPace({
      plan_start: '2026-10-17', plan_finish: '2026-10-18', allocated: 24, progress: 0.5, status: 'Berjalan',
    }, '2026-10-17');
    expect(pc.useCal).toBe(true);
    expect(pc.totalDays).toBe(2);
    expect(pc.elapsedDays).toBe(1);
    expect(pc.planPct).toBe(0.5);
    expect(pc.state).toBe('on_pace');
  });

  it('handles upcoming tasks before plan_start and ahead-of-schedule progress', () => {
    const upcoming = planPace({
      plan_start: '2026-12-22', plan_finish: '2027-01-17', allocated: 400, progress: 0, status: 'Belum Mulai',
    }, '2026-12-10');
    expect(upcoming.planPct).toBe(0);
    expect(upcoming.daysUntilStart).toBe(12);
    expect(upcoming.state).toBe('upcoming');

    const ahead = planPace({
      plan_start: '2026-12-22', plan_finish: '2027-01-17', allocated: 400, progress: 0.5, status: 'Berjalan',
    }, '2026-12-10');
    expect(ahead.state).toBe('ahead');
    expect(ahead.varHours).toBe(200);
  });

  it('handles tasks without plan dates safely', () => {
    const pc = planPace({ allocated: 40, progress: 0, status: 'Belum Mulai' }, '2026-12-10');
    expect(pc.hasPlan).toBe(false);
    expect(pc.planPct).toBeNull();
    expect(pc.state).toBe('unscheduled');
  });
});

describe('projectPlanPace & formatters', () => {
  it('computes hour-weighted project Plan % and exact SV hours', () => {
    const res = projectPlanPace([
      { plan_start: '2026-08-21', plan_finish: '2026-09-24', allocated: 500, progress: 1, status: 'Selesai' },
      { plan_start: '2026-12-02', plan_finish: '2026-12-24', allocated: 184, progress: 0, status: 'Belum Mulai' },
      { plan_start: '2027-03-01', plan_finish: '2027-04-25', allocated: 316, progress: 0, status: 'Belum Mulai' },
    ], '2026-12-10');
    expect(res.hasPlan).toBe(true);
    expect(Math.round(res.planHours)).toBe(576); // 500 + 184*(7/17)
    expect(Math.round(res.effHours)).toBe(500);
    expect(Math.round(res.varHours)).toBe(-76);
    expect(res.behindCrit).toBe(1);
    expect(res.behindWarn).toBe(0);
    expect(fmtSignedPct(-0.076)).toBe('−8%');
    expect(fmtSignedHours(-76)).toBe('−76 h');
    expect(fmtSignedHours(81)).toBe('+81 h');
  });
});
