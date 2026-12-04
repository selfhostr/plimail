import { describe, expect, it } from 'vitest';
import { pickCalendar } from './calendarPrefs.ts';

const cals = [
  { id: 'a', visible: false },
  { id: 'b', visible: true },
  { id: 'c', visible: true },
];

describe('the calendar a new event starts in', () => {
  it('is the default one of Réglages when it can be written to', () => {
    expect(pickCalendar(cals, 'c', 'b')).toBe('c');
  });
  it('falls back to the last one used, then to the first visible one', () => {
    expect(pickCalendar(cals, '', 'c')).toBe('c');
    expect(pickCalendar(cals, '', '')).toBe('b');
  });
  it('skips a default or a last calendar that is gone or read-only', () => {
    expect(pickCalendar(cals, 'gone', 'c')).toBe('c');
    expect(pickCalendar(cals, 'gone', 'gone-too')).toBe('b');
  });
  it('is empty when nothing can be written to', () => {
    expect(pickCalendar([], 'a', 'b')).toBe('');
  });
});
