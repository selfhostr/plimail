import { describe, expect, it } from 'vitest';
import {
  applyNotifyRules,
  inQuietHours,
  localTime,
  NO_RULES,
  type NotifyRules,
  notifyRulesOf,
  type QuietHours,
  vipOverrideApplies,
} from './rules.ts';

const night = (over: Partial<QuietHours> = {}): QuietHours => ({
  enabled: true,
  start: '22:00',
  end: '07:00',
  days: [0, 1, 2, 3, 4, 5, 6],
  timezone: 'Europe/Zurich',
  ...over,
});
const at = (iso: string) => new Date(iso);

describe('inQuietHours', () => {
  it('is off when disabled, when start equals end, and for a broken time', () => {
    expect(inQuietHours(night({ enabled: false }), at('2026-12-04T23:00:00Z'))).toBe(false);
    expect(inQuietHours(night({ start: '08:00', end: '08:00' }), at('2026-12-04T07:30:00Z'))).toBe(false);
    expect(inQuietHours(night({ start: '25:00' }), at('2026-12-04T23:00:00Z'))).toBe(false);
    expect(inQuietHours(null, at('2026-12-04T23:00:00Z'))).toBe(false);
  });

  it('a range within the day is [start, end)', () => {
    const q = night({ start: '12:00', end: '14:00', timezone: 'UTC' });
    expect(inQuietHours(q, at('2026-12-04T11:59:00Z'))).toBe(false);
    expect(inQuietHours(q, at('2026-12-04T12:00:00Z'))).toBe(true);
    expect(inQuietHours(q, at('2026-12-04T13:59:00Z'))).toBe(true);
    expect(inQuietHours(q, at('2026-12-04T14:00:00Z'))).toBe(false);
  });

  it('a range across midnight belongs to the day it starts on', () => {
    // Fridays only (5). Zurich is UTC+1 in December.
    const q = night({ days: [5] });
    expect(inQuietHours(q, at('2026-12-04T20:59:00Z'))).toBe(false); // Fri 21:59
    expect(inQuietHours(q, at('2026-12-04T21:00:00Z'))).toBe(true); // Fri 22:00
    expect(inQuietHours(q, at('2026-12-05T05:59:00Z'))).toBe(true); // Sat 06:59, Friday's night
    expect(inQuietHours(q, at('2026-12-05T06:00:00Z'))).toBe(false); // Sat 07:00
    expect(inQuietHours(q, at('2026-12-05T21:30:00Z'))).toBe(false); // Sat 22:30, Saturday is not listed
    expect(inQuietHours(q, at('2026-12-04T05:00:00Z'))).toBe(false); // Fri 06:00, Thursday's night
  });

  it('follows the zone through the spring DST change (Europe/Zurich, 2026-03-29)', () => {
    const q = night();
    // 05:30Z is 07:30 CEST after the change: no longer quiet. A fixed +01:00 would say 06:30, quiet.
    expect(inQuietHours(q, at('2026-03-29T05:30:00Z'))).toBe(false);
    // 04:30Z is 06:30 CEST: quiet.
    expect(inQuietHours(q, at('2026-03-29T04:30:00Z'))).toBe(true);
    // The day before, still CET: 05:30Z is 06:30, quiet.
    expect(inQuietHours(q, at('2026-03-28T05:30:00Z'))).toBe(true);
  });

  it('follows the zone through the autumn DST change (Europe/Zurich, 2026-10-25)', () => {
    const q = night();
    // 05:30Z is 06:30 CET after the change: quiet. A fixed +02:00 would say 07:30, not quiet.
    expect(inQuietHours(q, at('2026-10-25T05:30:00Z'))).toBe(true);
    expect(inQuietHours(q, at('2026-10-25T06:00:00Z'))).toBe(false);
  });

  it('a range inside the skipped hour is never reached that night, and a repeated hour is quiet twice', () => {
    const skipped = night({ start: '02:00', end: '03:00' });
    // 2026-03-29: 01:59 CET is followed by 03:00 CEST.
    expect(inQuietHours(skipped, at('2026-03-29T00:59:00Z'))).toBe(false);
    expect(inQuietHours(skipped, at('2026-03-29T01:00:00Z'))).toBe(false);
    // 2026-10-25: 02:00-03:00 happens at 00:00Z (CEST) and at 01:00Z (CET).
    expect(inQuietHours(skipped, at('2026-10-25T00:30:00Z'))).toBe(true);
    expect(inQuietHours(skipped, at('2026-10-25T01:30:00Z'))).toBe(true);
  });

  it('counts the day in the zone, not in UTC', () => {
    // Sunday 2026-12-06 23:30 in Zurich is Sunday 22:30Z; in Tokyo it is already Monday 07:30.
    expect(localTime(at('2026-12-06T22:30:00Z'), 'Europe/Zurich')).toEqual({ day: 0, minute: 23 * 60 + 30 });
    expect(localTime(at('2026-12-06T22:30:00Z'), 'Asia/Tokyo')).toEqual({ day: 1, minute: 7 * 60 + 30 });
    const sundays = night({ days: [0], timezone: 'America/New_York' });
    // Sunday 22:30 in New York is Monday 03:30Z.
    expect(inQuietHours(sundays, at('2026-12-08T03:30:00Z'))).toBe(false); // Mon 22:30 NY
    expect(inQuietHours(sundays, at('2026-12-07T03:30:00Z'))).toBe(true); // Sun 22:30 NY
  });

  it('falls back to UTC for a zone the runtime does not know', () => {
    expect(localTime(at('2026-12-04T10:15:00Z'), 'Mars/Olympus')).toEqual({ day: 5, minute: 615 });
  });
});

describe('notifyRulesOf', () => {
  it('reads the three keys and skips what it cannot use', () => {
    const r = notifyRulesOf({
      notifyVips: [' Boss@Example.ORG ', 3],
      mutedThreads: [{ id: '<t@x>', subject: 's' }, { id: '' }, null],
      quietHours: night(),
    });
    expect([...r.vips]).toEqual(['boss@example.org']);
    expect([...r.mutedThreads]).toEqual(['<t@x>']);
    expect(r.quietHours?.start).toBe('22:00');
    expect(notifyRulesOf({ quietHours: night({ enabled: false }) }).quietHours).toBeNull();
    expect(notifyRulesOf(null)).toBe(NO_RULES);
    expect(notifyRulesOf([])).toBe(NO_RULES);
  });
});

describe('applyNotifyRules', () => {
  const msg = (id: string, fromEmail: string | null = 'ann@example.org') => ({
    id,
    subject: 's',
    fromName: null,
    fromEmail,
  });
  const rules = (over: Partial<NotifyRules> = {}): NotifyRules => ({ ...NO_RULES, ...over });
  const threads = new Map([
    ['1', { threadKey: 'muted', threadId: 'muted', messageId: '<1@x>' }],
    ['2', { threadKey: 'other', threadId: null, messageId: '<2@x>' }],
    ['3', { threadKey: '3', threadId: null, messageId: '<lone@x>' }],
  ]);
  const day = at('2026-12-04T12:00:00Z');
  const quietNow = night({ start: '12:00', end: '13:00', timezone: 'UTC' });

  it('without rules, keeps everything', () => {
    expect(
      applyNotifyRules({ rules: NO_RULES, messages: [msg('1')], count: 4, folderNotified: true, now: day }),
    ).toEqual({ messages: [msg('1')], count: 4 });
  });

  it('drops a muted thread, matched by thread key, thread id or Message-ID, and lowers the count', () => {
    const r = rules({ mutedThreads: new Set(['muted', '<lone@x>']) });
    const out = applyNotifyRules({
      rules: r,
      messages: [msg('1'), msg('2'), msg('3')],
      count: 5,
      folderNotified: true,
      now: day,
      threads,
    });
    expect(out).toEqual({ messages: [msg('2')], count: 3 });
  });

  it('a muted thread stays silent even for an important sender', () => {
    const r = rules({ mutedThreads: new Set(['muted']), vips: new Set(['ann@example.org']) });
    expect(
      applyNotifyRules({ rules: r, messages: [msg('1')], count: 1, folderNotified: true, now: day, threads }),
    ).toBeNull();
  });

  it('quiet hours silence everyone but the important senders, case ignored', () => {
    const r = rules({ quietHours: quietNow, vips: new Set(['boss@example.org']) });
    const messages = [msg('1'), msg('2', 'BOSS@Example.org')];
    expect(applyNotifyRules({ rules: r, messages, count: 9, folderNotified: true, now: day })).toEqual({
      messages: [msg('2', 'BOSS@Example.org')],
      count: 1,
    });
    expect(
      applyNotifyRules({ rules: r, messages: [msg('1')], count: 1, folderNotified: true, now: day }),
    ).toBeNull();
    // Outside the quiet hours everyone pushes.
    const later = at('2026-12-04T13:00:00Z');
    expect(applyNotifyRules({ rules: r, messages, count: 2, folderNotified: true, now: later })?.count).toBe(
      2,
    );
  });

  it('a folder that is not notified pushes only the important senders', () => {
    const r = rules({ vips: new Set(['boss@example.org']) });
    const messages = [msg('1'), msg('2', 'boss@example.org')];
    expect(applyNotifyRules({ rules: r, messages, count: 2, folderNotified: false, now: day })).toEqual({
      messages: [msg('2', 'boss@example.org')],
      count: 1,
    });
    expect(
      applyNotifyRules({ rules: NO_RULES, messages, count: 2, folderNotified: false, now: day }),
    ).toBeNull();
  });

  it('an important sender in Junk or Trash never overrides, in INBOX or Archive it does', () => {
    const r = rules({ quietHours: quietNow, vips: new Set(['boss@example.org']) });
    const messages = [msg('1', 'boss@example.org')];
    const run = (folderNotified: boolean, folderSpecialUse: string | null) =>
      applyNotifyRules({ rules: r, messages, count: 1, folderNotified, folderSpecialUse, now: day });
    // A spoofed VIP address in spam or deleted mail: no push, notified folder or not.
    for (const use of ['\\Junk', '\\Trash', '\\junk', ' \\TRASH ']) {
      expect(run(false, use)).toBeNull();
      expect(run(true, use)).toBeNull();
    }
    // INBOX during quiet hours, and an archive, still push the VIP.
    expect(run(true, null)).toEqual({ messages, count: 1 });
    expect(run(false, '\\Archive')).toEqual({ messages, count: 1 });
    // Outside the quiet hours, a Junk folder the user chose to be notified about pushes as usual.
    const later = at('2026-12-04T13:00:00Z');
    expect(
      applyNotifyRules({
        rules: r,
        messages,
        count: 1,
        folderNotified: true,
        folderSpecialUse: '\\Junk',
        now: later,
      }),
    ).toEqual({ messages, count: 1 });
  });
});

describe('vipOverrideApplies', () => {
  it('is off for the Junk and Trash special uses only, case ignored', () => {
    expect(vipOverrideApplies(null)).toBe(true);
    expect(vipOverrideApplies(undefined)).toBe(true);
    expect(vipOverrideApplies('\\Archive')).toBe(true);
    expect(vipOverrideApplies('\\All')).toBe(true);
    expect(vipOverrideApplies('\\Junk')).toBe(false);
    expect(vipOverrideApplies('\\TRASH')).toBe(false);
  });
});
