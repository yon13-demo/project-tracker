import { describe, expect, it } from 'vitest';
import { num, plain, text, toIsoDate } from './cells';

describe('plain: the value Excel shows in a cell', () => {
  it('keeps numbers, text, booleans and dates', () => {
    const d = new Date(Date.UTC(2026, 10, 30));
    expect(plain(8)).toBe(8);
    expect(plain('Paragon')).toBe('Paragon');
    expect(plain(true)).toBe(true);
    expect(plain(d)).toBe(d);
    expect(plain(null)).toBeNull();
    expect(plain(undefined)).toBeNull();
  });

  it('uses the cached result of a formula, and null when there is none', () => {
    expect(plain({ formula: 'SUM(D16:K16)', result: 704 } as never)).toBe(704);
    expect(plain({ sharedFormula: 'I6', result: '-' } as never)).toBe('-');
    expect(plain({ formula: 'TODAY()' } as never)).toBeNull();
  });

  it('joins rich text, reads a hyperlink as its text, and turns an Excel error into null', () => {
    expect(plain({ richText: [{ text: 'Mont' }, { text: 'real #1' }] } as never)).toBe('Montreal #1');
    expect(plain({ text: 'site', hyperlink: 'https://x' } as never)).toBe('site');
    expect(plain({ error: '#N/A' } as never)).toBeNull();
    expect(plain({ formula: '1/0', result: { error: '#DIV/0!' } } as never)).toBeNull();
  });
});

describe('text', () => {
  it('trims, turns empty into null, and writes numbers as text', () => {
    expect(text('  Bagas ')).toBe('Bagas');
    expect(text('   ')).toBeNull();
    expect(text(null)).toBeNull();
    expect(text(1219)).toBe('1219');
  });
});

describe('num', () => {
  it('reads numbers, and numbers typed as text with a dot or an Indonesian comma', () => {
    expect(num(7.5)).toBe(7.5);
    expect(num('8')).toBe(8);
    expect(num(' 7,5 ')).toBe(7.5);
  });

  it('reads a percentage typed as text as a fraction', () => {
    expect(num('50%')).toBe(0.5);
    expect(num('100 %')).toBe(1);
  });

  it('is null for an empty cell and undefined for text that is not a number', () => {
    expect(num(null)).toBeNull();
    expect(num('')).toBeNull();
    expect(num('delapan')).toBeUndefined();
    expect(num(true)).toBeUndefined();
  });
});

describe('toIsoDate', () => {
  it('reads a date cell (exceljs gives UTC midnight) and drops the time of day', () => {
    expect(toIsoDate(new Date(Date.UTC(2026, 8, 14)))).toBe('2026-09-14');
    expect(toIsoDate(new Date(Date.UTC(2025, 11, 31, 8, 0)))).toBe('2025-12-31');
    expect(toIsoDate(new Date(Date.UTC(2027, 0, 6, 17, 0)))).toBe('2027-01-06');
  });

  it('reads an Excel serial number, ignoring the fraction (time)', () => {
    expect(toIsoDate(46169)).toBe('2026-05-27');   // MPP Mapping AA5 → J5 in workbook v23
    expect(toIsoDate(46279)).toBe('2026-09-14');
    expect(toIsoDate(46022.333)).toBe('2025-12-31');
  });

  it('reads text dates: ISO, day-first with / - or ., and two-digit years', () => {
    expect(toIsoDate('2026-09-14')).toBe('2026-09-14');
    expect(toIsoDate('14/09/2026')).toBe('2026-09-14');
    expect(toIsoDate('14-09-2026')).toBe('2026-09-14');
    expect(toIsoDate('14.09.26')).toBe('2026-09-14');
    expect(toIsoDate('3/1/2026')).toBe('2026-01-03');
  });

  it('reads month first when the first number cannot be a month day-first reading allows', () => {
    expect(toIsoDate('09/14/2026')).toBe('2026-09-14');
  });

  it('reads English and Indonesian month names', () => {
    expect(toIsoDate('14-Sep-2026')).toBe('2026-09-14');
    expect(toIsoDate('14 Agustus 2026')).toBe('2026-08-14');
    expect(toIsoDate('1 Mei 26')).toBe('2026-05-01');
    expect(toIsoDate('December 31, 2025')).toBe('2025-12-31');
    expect(toIsoDate('31 Des 2025 08:00')).toBe('2025-12-31');
  });

  it('skips a weekday in front, as MS Project writes it ("Wed 31/12/25 08:00")', () => {
    expect(toIsoDate('Wed 31/12/25 08:00')).toBe('2025-12-31');
    expect(toIsoDate('Rab 31/12/25')).toBe('2025-12-31');
    expect(toIsoDate('Mon 1/6/26 8:00 AM')).toBe('2026-06-01');
  });

  it('is null for an empty cell and undefined for something that is not a date', () => {
    expect(toIsoDate(null)).toBeNull();
    expect(toIsoDate('  ')).toBeNull();
    expect(toIsoDate('besok')).toBeUndefined();
    expect(toIsoDate('31/02/2026')).toBeUndefined();
    expect(toIsoDate(12)).toBeUndefined();
    expect(toIsoDate(true)).toBeUndefined();
  });
});
