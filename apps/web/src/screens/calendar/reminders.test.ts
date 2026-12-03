import { describe, expect, it } from 'vitest';
import { dueAt, fitsLegacy, legacyMinutes, normalize, relative, sameReminders, unitOf } from './reminders.ts';

describe('reminders', () => {
  it('maps to the contract single field: the first relative one', () => {
    expect(legacyMinutes([])).toBeNull();
    expect(
      legacyMinutes([{ kind: 'absolute', at: '2026-12-02T08:00:00.000Z' }, relative(15), relative(60)]),
    ).toBe(15);
  });

  it('knows what the single field can hold', () => {
    expect(fitsLegacy([])).toBe(true);
    expect(fitsLegacy([relative(5)])).toBe(true);
    expect(fitsLegacy([relative(5), relative(60)])).toBe(false);
    expect(fitsLegacy([{ kind: 'absolute', at: '2026-12-02T08:00:00.000Z' }])).toBe(false);
  });

  it('compares lists in order and drops duplicates', () => {
    expect(sameReminders([relative(5)], [relative(5)])).toBe(true);
    expect(sameReminders([relative(5)], [relative(10)])).toBe(false);
    expect(normalize([relative(5), relative(5), relative(15)])).toEqual([relative(5), relative(15)]);
  });

  it('reads minutes in the largest whole unit', () => {
    expect(unitOf(2880)).toBe('days');
    expect(unitOf(120)).toBe('hours');
    expect(unitOf(90)).toBe('minutes');
    expect(unitOf(0)).toBe('minutes');
  });

  it('says when a reminder is due', () => {
    const start = new Date('2026-12-02T10:00:00.000Z');
    expect(dueAt(relative(15), start)?.toISOString()).toBe('2026-12-02T09:45:00.000Z');
    expect(dueAt({ kind: 'absolute', at: '2026-12-01T08:00:00.000Z' }, start)?.toISOString()).toBe(
      '2026-12-01T08:00:00.000Z',
    );
    expect(dueAt({ kind: 'absolute', at: 'nope' }, start)).toBeNull();
  });
});
