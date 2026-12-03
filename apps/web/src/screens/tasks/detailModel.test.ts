process.env.TZ = 'Europe/Zurich';

import { describe, expect, it } from 'vitest';
import { joinDue, splitDue } from './detailModel.ts';

describe('splitDue', () => {
  it('gives the day, and the time of a timed task', () => {
    expect(splitDue({ due: { value: '2026-12-02T10:30:00', dateOnly: false, tzid: null } })).toEqual({
      date: '2026-12-02',
      time: '10:30',
    });
    expect(splitDue({ due: { value: '2026-12-02', dateOnly: true, tzid: null } })).toEqual({
      date: '2026-12-02',
      time: '',
    });
    expect(splitDue({ due: null })).toEqual({ date: '', time: '' });
  });

  it('shows a UTC time in the user zone', () => {
    // 09:00 UTC is 10:00 in Zurich in winter, 11:00 in summer.
    expect(splitDue({ due: { value: '2026-12-02T09:00:00Z', dateOnly: false, tzid: null } }).time).toBe(
      '10:00',
    );
    expect(splitDue({ due: { value: '2026-07-02T09:00:00Z', dateOnly: false, tzid: null } }).time).toBe(
      '11:00',
    );
  });
});

describe('joinDue', () => {
  it('builds the value the API takes', () => {
    expect(joinDue('2026-12-02', '10:30')).toEqual({
      value: '2026-12-02T10:30:00',
      dateOnly: false,
      tzid: null,
    });
    expect(joinDue('2026-12-02', '')).toEqual({ value: '2026-12-02', dateOnly: true, tzid: null });
    expect(joinDue('', '10:30')).toBeNull();
  });

  it('refuses a day that does not exist', () => {
    expect(joinDue('2026-02-31', '')).toBeUndefined();
    expect(joinDue('12/02/2026', '')).toBeUndefined();
  });

  it('keeps a wall-clock time the clocks skip over', () => {
    // 02:30 does not exist on 29 March 2026 in Zurich: the value is the one the user typed, not a shifted one.
    expect(joinDue('2026-03-29', '02:30')?.value).toBe('2026-03-29T02:30:00');
    expect(joinDue('2026-12-02', '25:00')).toEqual({ value: '2026-12-02', dateOnly: true, tzid: null });
  });
});
