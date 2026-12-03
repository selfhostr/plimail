import { describe, expect, it } from 'vitest';
import {
  addVip,
  defaultQuietHours,
  inQuietHours,
  isMuted,
  localTime,
  muteThread,
  normalizeAddress,
  notifiedFolders,
  removeVip,
  toggleFolder,
  unmuteThread,
} from './rules.ts';

const night = { ...defaultQuietHours('Europe/Zurich'), enabled: true };

describe('quiet hours', () => {
  // Zurich is UTC+1 in winter: 21:30Z is 22:30 there.
  it('covers the night across midnight, in the zone it was set in', () => {
    expect(inQuietHours(night, new Date('2026-12-04T21:30:00Z'))).toBe(true); // Fri 22:30
    expect(inQuietHours(night, new Date('2026-12-05T05:59:00Z'))).toBe(true); // Sat 06:59
    expect(inQuietHours(night, new Date('2026-12-05T06:00:00Z'))).toBe(false); // Sat 07:00
    expect(inQuietHours(night, new Date('2026-12-04T20:59:00Z'))).toBe(false); // Fri 21:59
  });

  it('gives a night to the day it starts on', () => {
    const weekdays = { ...night, days: [1, 2, 3, 4, 5] };
    expect(inQuietHours(weekdays, new Date('2026-12-05T05:00:00Z'))).toBe(true); // Sat 06:00, Friday's night
    expect(inQuietHours(weekdays, new Date('2026-12-05T21:30:00Z'))).toBe(false); // Sat 22:30
    expect(inQuietHours(weekdays, new Date('2026-12-06T05:00:00Z'))).toBe(false); // Sun 06:00, Saturday's
    expect(inQuietHours(weekdays, new Date('2026-12-07T05:00:00Z'))).toBe(false); // Mon 06:00, Sunday's
    expect(inQuietHours(weekdays, new Date('2026-12-07T21:30:00Z'))).toBe(true); // Mon 22:30
  });

  it('covers a range within one day', () => {
    const lunch = { ...night, start: '12:00', end: '13:30' };
    expect(inQuietHours(lunch, new Date('2026-12-04T11:15:00Z'))).toBe(true); // 12:15
    expect(inQuietHours(lunch, new Date('2026-12-04T12:30:00Z'))).toBe(false); // 13:30
  });

  it('is off when disabled, empty or malformed', () => {
    const at = new Date('2026-12-04T21:30:00Z');
    expect(inQuietHours({ ...night, enabled: false }, at)).toBe(false);
    expect(inQuietHours({ ...night, start: '07:00', end: '07:00' }, at)).toBe(false);
    expect(inQuietHours({ ...night, start: '25:00' }, at)).toBe(false);
    expect(inQuietHours(undefined, at)).toBe(false);
  });

  it('falls back to UTC for an unknown zone', () => {
    expect(localTime(new Date('2026-12-04T21:30:00Z'), 'Mars/Olympus')).toEqual({
      day: 5,
      minute: 21 * 60 + 30,
    });
  });
});

describe('important senders', () => {
  it('keeps addresses as the server compares them', () => {
    expect(normalizeAddress('  Ann@Example.org ')).toBe('ann@example.org');
    expect(normalizeAddress('<boss@corp.test>')).toBe('boss@corp.test');
    for (const bad of ['', 'ann', 'ann@', '@x.org', 'a b@x.org', 'ann@x', `${'a'.repeat(320)}@x.org`]) {
      expect(normalizeAddress(bad)).toBeNull();
    }
  });

  it('adds once and removes', () => {
    expect(addVip(['a@x.org'], 'a@x.org')).toEqual(['a@x.org']);
    expect(addVip(['a@x.org'], 'b@x.org')).toEqual(['a@x.org', 'b@x.org']);
    expect(removeVip(['a@x.org', 'b@x.org'], 'a@x.org')).toEqual(['b@x.org']);
  });
});

describe('muted threads', () => {
  it('mutes once, with its subject as a label, and unmutes', () => {
    const one = muteThread([], { id: '<t1@x>', subject: 'Point hebdo' });
    expect(muteThread(one, { id: '<t1@x>', subject: 'Re: Point hebdo' })).toEqual([
      { id: '<t1@x>', subject: 'Re: Point hebdo' },
    ]);
    expect(isMuted(one, '<t1@x>')).toBe(true);
    expect(isMuted(one, null)).toBe(false);
    expect(unmuteThread(one, '<t1@x>')).toEqual([]);
    expect(muteThread([], { id: 't', subject: 'x'.repeat(300) })[0]?.subject).toHaveLength(200);
  });
});

describe('folders', () => {
  it('defaults to the inbox and toggles a path', () => {
    expect(notifiedFolders({})).toEqual(['INBOX']);
    expect(notifiedFolders({ notificationFolders: [] })).toEqual([]);
    expect(toggleFolder(['INBOX'], 'Clients', true)).toEqual(['INBOX', 'Clients']);
    expect(toggleFolder(['INBOX', 'Clients'], 'INBOX', false)).toEqual(['Clients']);
  });
});
