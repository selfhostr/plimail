import { describe, expect, it } from 'vitest';
import { activeStatus, dayValue, expiryFor, graphemes, statusLine } from './profile.ts';

const status = (expiresAt: string | null) => ({ text: 'En vacances', emoji: '🏖️', expiresAt });

describe('the status of a member', () => {
  const now = Date.parse('2026-12-18T10:00:00Z');

  it('lasts until its end and is hidden by the client once it is past', () => {
    expect(activeStatus({ customStatus: status(null) }, now)).toMatchObject({ text: 'En vacances' });
    expect(activeStatus({ customStatus: status('2026-12-18T10:00:01Z') }, now)).not.toBeNull();
    expect(activeStatus({ customStatus: status('2026-12-18T10:00:00Z') }, now)).toBeNull();
    expect(activeStatus({ customStatus: status('2026-12-17T10:00:00Z') }, now)).toBeNull();
    expect(activeStatus({ customStatus: null }, now)).toBeNull();
    expect(activeStatus(undefined, now)).toBeNull();
    expect(activeStatus({}, now)).toBeNull();
  });

  it('is said as the emoji then the text, either alone', () => {
    expect(statusLine(status(null))).toBe('🏖️ En vacances');
    expect(statusLine({ text: '', emoji: '🏖️', expiresAt: null })).toBe('🏖️');
    expect(statusLine({ text: 'Absent', emoji: null, expiresAt: null })).toBe('Absent');
  });
});

describe('the end of a status', () => {
  // Friday 18 December 2026, 10:00 in the zone of the test.
  const now = new Date(2026, 11, 18, 10, 0, 0);
  const local = (iso: string | null) => (iso === null ? null : new Date(iso));

  it('is never, in an hour, the end of today, the end of Sunday, or the end of a chosen day', () => {
    expect(expiryFor('never', now, '')).toBeNull();
    expect(local(expiryFor('hour', now, ''))?.getTime()).toBe(now.getTime() + 3_600_000);
    const today = local(expiryFor('today', now, ''));
    expect([today?.getDate(), today?.getHours(), today?.getMinutes()]).toEqual([18, 23, 59]);
    const week = local(expiryFor('week', now, ''));
    expect([week?.getDate(), week?.getDay(), week?.getHours()]).toEqual([20, 0, 23]);
    const date = local(expiryFor('date', now, '2027-01-03'));
    expect([date?.getFullYear(), date?.getMonth(), date?.getDate(), date?.getHours()]).toEqual([
      2027, 0, 3, 23,
    ]);
    expect(expiryFor('date', now, '')).toBeNull();
  });

  it('on a Sunday, this week ends the same day, and keeping gives back the end it had', () => {
    const sunday = new Date(2026, 11, 20, 9, 0, 0);
    expect(local(expiryFor('week', sunday, ''))?.getDate()).toBe(20);
    expect(expiryFor('keep', now, '', '2026-12-25T12:00:00.000Z')).toBe('2026-12-25T12:00:00.000Z');
    expect(dayValue(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});

describe('counting characters', () => {
  it('counts what the server counts: an emoji is one', () => {
    expect(graphemes('abc')).toBe(3);
    expect(graphemes('🏖️')).toBe(1);
    expect(graphemes('👨‍👩‍👧')).toBe(1);
  });
});
