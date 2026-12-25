import { describe, expect, it } from 'vitest';
import { pickCalendar, workingHoursOf } from './calendarPrefs.ts';

const cals = [
  { id: 'a', visible: false },
  { id: 'b', visible: true },
  { id: 'c', visible: true },
];

describe('the calendar a new event starts in', () => {
  it('is the last one used, whatever the default of Réglages', () => {
    expect(pickCalendar(cals, 'c', 'b')).toBe('b');
  });
  it('is the default one before any event, then the first shown', () => {
    expect(pickCalendar(cals, 'c', '')).toBe('c');
    expect(pickCalendar(cals, '', '')).toBe('b');
  });
  it('skips a calendar that is gone, read-only or hidden', () => {
    expect(pickCalendar(cals, 'c', 'gone')).toBe('c');
    expect(pickCalendar(cals, 'c', 'a')).toBe('c');
    expect(pickCalendar(cals, 'a', 'gone')).toBe('b');
  });
  it('still offers a hidden one when it is the only one to write to', () => {
    expect(pickCalendar([{ id: 'a', visible: false }], '', '')).toBe('a');
  });
  it('is empty when nothing can be written to', () => {
    expect(pickCalendar([], 'a', 'b')).toBe('');
  });
});

describe('working hours', () => {
  it('read 08:00 to 18:00 until they are set, or when the stored value is out of range', () => {
    expect(workingHoursOf(undefined)).toEqual({ start: 8, end: 18 });
    for (const bad of [
      { start: 18, end: 8 },
      { start: -1, end: 5 },
      { start: 8, end: 25 },
      { start: 8.5, end: 18 },
    ])
      expect(workingHoursOf(bad)).toEqual({ start: 8, end: 18 });
  });
  it('read what the user chose', () => {
    expect(workingHoursOf({ start: 9, end: 17 })).toEqual({ start: 9, end: 17 });
  });
});
