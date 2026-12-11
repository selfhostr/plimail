import { describe, expect, it } from 'vitest';
import { allowNewMail, BACKLOG, BURST_MS, newClock, QUIET_AFTER_LOAD_MS } from './policy.ts';

const input = { alertCount: 1, enabled: true, interacted: true };

describe('when the new-mail sound plays', () => {
  it('plays for real new mail, once the page has settled', () => {
    const clock = newClock(0);
    expect(allowNewMail(clock, { ...input, now: QUIET_AFTER_LOAD_MS + 1 })).toBe(true);
  });

  it('never at the initial load', () => {
    const clock = newClock(0);
    expect(allowNewMail(clock, { ...input, now: QUIET_AFTER_LOAD_MS - 1 })).toBe(false);
  });

  it('one sound for mail that arrives together, then again later', () => {
    const clock = newClock(0);
    const t0 = QUIET_AFTER_LOAD_MS + 1;
    expect(allowNewMail(clock, { ...input, now: t0 })).toBe(true);
    expect(allowNewMail(clock, { ...input, now: t0 + 500 })).toBe(false);
    expect(allowNewMail(clock, { ...input, now: t0 + BURST_MS - 1 })).toBe(false);
    expect(allowNewMail(clock, { ...input, now: t0 + BURST_MS })).toBe(true);
  });

  it('not for a backlog of a synchronisation, nor when there is nothing to alert about', () => {
    const clock = newClock(0);
    const now = QUIET_AFTER_LOAD_MS + 1;
    expect(allowNewMail(clock, { ...input, now, alertCount: BACKLOG + 1 })).toBe(false);
    expect(allowNewMail(clock, { ...input, now, alertCount: 0 })).toBe(false);
    expect(allowNewMail(clock, { ...input, now, alertCount: undefined })).toBe(false);
    // A refused event does not use up the burst window.
    expect(allowNewMail(clock, { ...input, now: now + 1 })).toBe(true);
  });

  it('not when sounds are off, nor before the first interaction (autoplay policy)', () => {
    const clock = newClock(0);
    const now = QUIET_AFTER_LOAD_MS + 1;
    expect(allowNewMail(clock, { ...input, now, enabled: false })).toBe(false);
    expect(allowNewMail(clock, { ...input, now, interacted: false })).toBe(false);
  });
});
