import { describe, expect, it } from 'vitest';
import { normDiscipline, withDivisionParam } from './discipline';

describe('discipline URL parameter helpers', () => {
  it('normalizes discipline strings safely', () => {
    expect(normDiscipline('process')).toBe('process');
    expect(normDiscipline(' PROCESS ')).toBe('process');
    expect(normDiscipline('electrical_automation')).toBe('electrical_automation');
    expect(normDiscipline('automation')).toBe('electrical_automation');
    expect(normDiscipline(null)).toBe('electrical_automation');
    expect(normDiscipline(undefined)).toBe('electrical_automation');
  });

  it('adds div=process cleanly without duplicating existing div params', () => {
    expect(withDivisionParam('/proyek', 'process')).toBe('/proyek?div=process');
    expect(withDivisionParam('/proyek?tab=proyek', 'process')).toBe('/proyek?tab=proyek&div=process');
    expect(withDivisionParam('/proyek?tab=proyek&div=process', 'process')).toBe('/proyek?tab=proyek&div=process');
    expect(withDivisionParam('/proyek/2260301#top', 'process')).toBe('/proyek/2260301?div=process#top');
  });

  it('removes div param cleanly when switching back to Automation', () => {
    expect(withDivisionParam('/proyek?tab=proyek&div=process', 'electrical_automation')).toBe('/proyek?tab=proyek');
    expect(withDivisionParam('/proyek?div=process', 'electrical_automation')).toBe('/proyek');
    expect(withDivisionParam('/proyek/rencana', 'electrical_automation')).toBe('/proyek/rencana');
  });
});
