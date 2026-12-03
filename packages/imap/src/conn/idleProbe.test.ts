import { describe, expect, it } from 'vitest';
import { idleMissed, parseIdleProbeSeconds } from './idleProbe.ts';

describe('idleMissed', () => {
  it('more messages on the server than the idling session knows of is a miss', () => {
    expect(idleMissed({ messages: 4, uidNext: 10 }, { exists: 3, heard: 0 }, null)).toBe(true);
    expect(idleMissed({ messages: 3, uidNext: 10 }, { exists: 3, heard: 0 }, null)).toBe(false);
  });

  it('a UIDNEXT that moved with no EXISTS since the previous probe is a miss, even when an expunge hid the count', () => {
    const base = { uidNext: 10, heard: 2 };
    expect(idleMissed({ messages: 3, uidNext: 11 }, { exists: 3, heard: 2 }, base)).toBe(true);
    // an EXISTS came in: IDLE works
    expect(idleMissed({ messages: 3, uidNext: 11 }, { exists: 3, heard: 3 }, base)).toBe(false);
    // nothing new
    expect(idleMissed({ messages: 3, uidNext: 10 }, { exists: 3, heard: 2 }, base)).toBe(false);
    // the first probe of a session has nothing to compare UIDNEXT with
    expect(idleMissed({ messages: 3, uidNext: 11 }, { exists: 3, heard: 2 }, null)).toBe(false);
  });
});

describe('parseIdleProbeSeconds', () => {
  it('keeps the default when unset or not a number, turns off at 0, and floors at 5 s', () => {
    for (const raw of [undefined, '', '  ', 'abc']) expect(parseIdleProbeSeconds(raw, 30_000)).toBe(30_000);
    expect(parseIdleProbeSeconds('0', 30_000)).toBe(0);
    expect(parseIdleProbeSeconds('-3', 30_000)).toBe(0);
    expect(parseIdleProbeSeconds('1', 30_000)).toBe(5_000);
    expect(parseIdleProbeSeconds('45.7', 30_000)).toBe(45_000);
  });
});
