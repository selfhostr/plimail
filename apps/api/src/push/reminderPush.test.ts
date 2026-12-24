import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  type DueForPush,
  MAX_USER_DELIVERIES,
  mobileReminderPayload,
  REMINDER_CATCH_UP_MS,
  type ReminderPayload,
  ReminderPusher,
  type ReminderPusherDeps,
  reminderMobileOn,
  reminderPayload,
  type WsReminder,
} from './reminderPush.ts';

const NOW = Date.parse('2026-12-16T08:00:00Z');
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

/** An event starting at `startMs` with one alarm `minutes` before (none when null); `extra` adds lines (RRULE...). */
const ics = (startMs: number, minutes: number | null, extra = '') =>
  [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:u1',
    'SUMMARY:Standup',
    'LOCATION:Room 4',
    `DTSTART:${stamp(startMs)}`,
    `DTEND:${stamp(startMs + 1_800_000)}`,
    extra,
    ...(minutes === null ? [] : ['BEGIN:VALARM', 'ACTION:DISPLAY', `TRIGGER:-PT${minutes}M`, 'END:VALARM']),
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .filter((l) => l !== '')
    .join('\r\n');

/** An all-day event on `day` (YYYY-MM-DD), without alarm. */
const allDay = (day: string) =>
  [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:d1',
    'SUMMARY:Holiday',
    `DTSTART;VALUE=DATE:${day.replace(/-/g, '')}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

describe('the reminder push', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  async function setup(withSubscription = true) {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = (await q("INSERT INTO users (username) VALUES ('u') RETURNING id")).rows[0]?.id as string;
    const acc = (
      await q(
        "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'a', 'https://d.example/', 'u', 'p') RETURNING id",
        [user],
      )
    ).rows[0]?.id;
    const cal = (
      await q(
        "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, 'https://d.example/c/', 'c') RETURNING id",
        [acc, user],
      )
    ).rows[0]?.id;
    if (withSubscription)
      await q(
        "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, 'https://p.test/1', 'k', 'a')",
        [user],
      );
    let n = 0;
    const addCalendar = async (name: string) =>
      (
        await q(
          'INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, $3, $4) RETURNING id',
          [acc, user, `https://d.example/${name}/`, name],
        )
      ).rows[0]?.id as string;
    const add = async (
      ical: string,
      rangeStart: number,
      rangeEnd: number | null,
      calendarId: string = cal,
      uid: string | null = null,
    ) =>
      (
        await q(
          'INSERT INTO calendar_events (calendar_id, user_id, href, ical, range_start, range_end, uid) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
          [
            calendarId,
            user,
            `e${n++}.ics`,
            ical,
            new Date(rangeStart),
            rangeEnd === null ? null : new Date(rangeEnd),
            uid,
          ],
        )
      ).rows[0]?.id as string;
    const sent: { userId: string; payload: ReminderPayload }[] = [];
    const mobile: string[] = [];
    const live: WsReminder[] = [];
    const logs: { level: string; fields: Record<string, unknown>; msg: string }[] = [];
    const logAt =
      (level: string) =>
      (fields: unknown, msg?: string): void =>
        void logs.push({ level, fields: fields as Record<string, unknown>, msg: msg ?? '' });
    let clock = NOW;
    const make = (over: Partial<ReminderPusherDeps> = {}) =>
      new ReminderPusher({
        db: t.db,
        log: { info: logAt('info'), warn: logAt('warn'), error: logAt('error') } as never,
        push: async (userId, payload) => {
          sent.push({ userId, payload });
          return 1;
        },
        live: (_userId, event) => {
          live.push(event);
          return true;
        },
        env: {},
        now: () => clock,
        ...over,
      });
    const prefs = (value: Record<string, unknown>) =>
      q('UPDATE users SET preferences = $2::jsonb WHERE id = $1', [user, JSON.stringify(value)]);
    return {
      q,
      user,
      acc,
      cal,
      addCalendar,
      add,
      sent,
      mobile,
      live,
      logs,
      make,
      prefs,
      setClock: (ms: number) => {
        clock = ms;
      },
    };
  }

  it('sends a reminder that came due, once, even from a second process or after a restart', async () => {
    const s = await setup();
    const start = NOW + 10 * 60_000;
    const id = await s.add(ics(start, 15), start, start + 1_800_000);
    // due at NOW - 5 min
    expect((await s.make().tick()).sent).toBe(1);
    expect(s.sent).toHaveLength(1);
    const p = s.sent[0]?.payload;
    expect(p).toMatchObject({ kind: 'reminder', title: 'Standup', location: 'Room 4', allDay: false });
    expect(p?.url).toBe(`/calendar?view=day&week=2026-12-16&open=${id}`);
    expect(p?.body).toBe('In 10 min - Room 4');
    // a restart (new pusher) and two processes ticking together send nothing more
    await Promise.all([s.make().tick(), s.make().tick()]);
    s.setClock(NOW + 60_000);
    await s.make().tick();
    expect(s.sent).toHaveLength(1);
  });

  it('a push service that never answers holds neither the look nor the other users', async () => {
    const s = await setup();
    const start = NOW + 10 * 60_000;
    const event = (i: number) => ics(start, 15).replace('SUMMARY:Standup', `SUMMARY:Event ${i}`);
    for (let i = 0; i < MAX_USER_DELIVERIES + 3; i++) await s.add(event(i), start, start + 1_800_000);
    // The same events for a second user, with their own browser.
    const other = (await s.q("INSERT INTO users (username) VALUES ('other') RETURNING id")).rows[0]
      ?.id as string;
    await s.q(
      "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, 'https://p.test/2', 'k', 'a')",
      [other],
    );
    const cal = await s.addCalendar('other');
    await s.q('UPDATE calendars SET user_id = $2 WHERE id = $1', [cal, other]);
    const theirs = await s.add(event(0), start, start + 1_800_000, cal);
    await s.q('UPDATE calendar_events SET user_id = $2 WHERE id = $1', [theirs, other]);

    const asked: string[] = [];
    let release = () => {};
    const stuck = new Promise<number>((r) => {
      release = () => r(1);
    });
    const pusher = s.make({
      push: (userId) => {
        asked.push(userId);
        return userId === s.user ? stuck : Promise.resolve(1);
      },
    });
    const ended = await Promise.race([
      pusher.tick().then(() => true),
      new Promise((r) => setTimeout(r, 20_000, false)),
    ]);
    expect(ended).toBe(true);
    expect(asked.filter((u) => u === other)).toHaveLength(1);
    // Theirs are bounded; the ones past the bound were not claimed and go out at a later look.
    expect(asked.filter((u) => u === s.user)).toHaveLength(MAX_USER_DELIVERIES);
    release();
    await pusher.stop();
    await s.make().tick();
    expect(s.sent).toHaveLength(3);
  });

  it('sends once when two processes look at the same moment', async () => {
    const s = await setup();
    const start = NOW + 10 * 60_000;
    await s.add(ics(start, 15), start, start + 1_800_000);
    await Promise.all([s.make().tick(), s.make().tick(), s.make().tick()]);
    expect(s.sent).toHaveLength(1);
  });

  it('catches up what is under 10 minutes late and ignores older reminders', async () => {
    const s = await setup();
    const recent = NOW + 22 * 60_000; // due at NOW - 8 min
    await s.add(ics(recent, 30), recent, recent + 1_800_000);
    const old = NOW + 60 * 60_000; // due at NOW - 20 min (its default, NOW, is not due yet)
    await s.add(ics(old, 80), old, old + 1_800_000);
    await s.make().tick();
    expect(s.sent.map((x) => x.payload.start)).toEqual([new Date(recent).toISOString()]);
    expect(REMINDER_CATCH_UP_MS).toBe(10 * 60_000);
  });

  it('sends nothing for a reminder still to come, and the next look sends it', async () => {
    const s = await setup();
    const start = NOW + 30 * 60_000;
    await s.add(ics(start, 10), start, start + 1_800_000);
    await s.make().tick();
    expect(s.sent).toHaveLength(0);
    s.setClock(NOW + 21 * 60_000);
    await s.make().tick();
    expect(s.sent).toHaveLength(1);
  });

  it('rings each occurrence of a series once', async () => {
    const s = await setup();
    const first = NOW - 86_400_000 + 10 * 60_000;
    await s.add(ics(first, 15, 'RRULE:FREQ=DAILY;COUNT=5'), first, null);
    await s.make().tick();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]?.payload.start).toBe(new Date(NOW + 10 * 60_000).toISOString());
    s.setClock(NOW + 86_400_000);
    await s.make().tick();
    expect(s.sent).toHaveLength(2);
  });

  it('sends no Web Push to a user without a browser, but the open pages still get the event', async () => {
    const none = await setup(false);
    const start = NOW + 10 * 60_000;
    await none.add(ics(start, 15), start, start + 1_800_000);
    await none.make().tick();
    expect(none.sent).toHaveLength(0);
    expect(none.live).toHaveLength(1);
  });

  it('is held back by PUSH_DISABLED without claiming the reminder', async () => {
    const s = await setup();
    const start = NOW + 10 * 60_000;
    await s.add(ics(start, 15), start, start + 1_800_000);
    expect((await s.make({ env: { PUSH_DISABLED: '1' } }).tick()).skipped).toBe(true);
    expect(s.sent).toHaveLength(0);
    await s.make().tick();
    expect(s.sent).toHaveLength(1);
  });

  it('skips a hidden or ignored calendar and an event already over', async () => {
    const s = await setup();
    const start = NOW + 10 * 60_000;
    await s.add(ics(start, 15), start, start + 1_800_000);
    await s.q('UPDATE calendars SET visible = false');
    await s.make().tick();
    expect(s.sent).toHaveLength(0);
    await s.q('UPDATE calendars SET visible = true');
    const past = NOW - 20 * 60_000;
    await s.q('DELETE FROM calendar_events');
    await s.add(ics(past, 10), past, past + 1_800_000);
    await s.make().tick();
    expect(s.sent).toHaveLength(0);
  });

  describe('calendars and accounts with their reminders off', () => {
    const start = NOW + 10 * 60_000;

    it('sends nothing for a calendar whose reminders are off, and rings once they are back on', async () => {
      const s = await setup();
      await s.add(ics(start, 15), start, start + 1_800_000);
      await s.q('INSERT INTO calendar_reminder_mutes (calendar_id, user_id) VALUES ($1, $2)', [
        s.cal,
        s.user,
      ]);
      expect((await s.make().tick()).sent).toBe(0);
      expect(s.sent).toHaveLength(0);
      expect(s.live).toHaveLength(0);
      // Nothing was claimed while it was off: it goes out when switched back on (inside the catch-up window).
      await s.q('DELETE FROM calendar_reminder_mutes');
      await s.make().tick();
      expect(s.sent).toHaveLength(1);
    });

    it('sends nothing for a calendar of an account whose reminders are off, and still rings the others', async () => {
      const s = await setup();
      const other = (
        await s.q(
          "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'b', 'https://e.example/', 'u', 'p') RETURNING id",
          [s.user],
        )
      ).rows[0]?.id;
      const otherCal = (
        await s.q(
          "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, 'https://e.example/c/', 'c2') RETURNING id",
          [other, s.user],
        )
      ).rows[0]?.id as string;
      await s.add(ics(start, 15), start, start + 1_800_000);
      await s.add(
        ics(start, 15).replace('SUMMARY:Standup', 'SUMMARY:Dentist'),
        start,
        start + 1_800_000,
        otherCal,
      );
      await s.q('INSERT INTO caldav_account_reminder_mutes (account_id, user_id) VALUES ($1, $2)', [
        s.acc,
        s.user,
      ]);
      await s.make().tick();
      expect(s.sent.map((m) => m.payload.title)).toEqual(['Dentist']);
    });
  });

  describe('the same appointment on several calendars', () => {
    const start = NOW + 10 * 60_000;
    const end = start + 1_800_000;

    it('rings once when two calendars hold the same title, start and reminder', async () => {
      const s = await setup();
      const second = await s.addCalendar('shared');
      await s.add(ics(start, 15), start, end, s.cal, 'uid-a');
      await s.add(ics(start, 15), start, end, second, 'uid-b');
      expect((await s.make().tick()).sent).toBe(1);
      expect(s.sent).toHaveLength(1);
      expect(s.live).toHaveLength(1);
    });

    it('reads the title without case, edge spaces or doubled spaces', async () => {
      const s = await setup();
      const second = await s.addCalendar('shared');
      await s.add(ics(start, 15), start, end);
      await s.add(ics(start, 15).replace('SUMMARY:Standup', 'SUMMARY:  STANDUP   '), start, end, second);
      await s.make().tick();
      expect(s.sent).toHaveLength(1);
    });

    it('rings once for the same iCal UID even when a copy was renamed', async () => {
      const s = await setup();
      const second = await s.addCalendar('copy');
      await s.add(ics(start, 15), start, end, s.cal, 'same-uid');
      await s.add(ics(start, 15).replace('SUMMARY:Standup', 'SUMMARY:Daily'), start, end, second, 'same-uid');
      await s.make().tick();
      expect(s.sent).toHaveLength(1);
    });

    it('rings twice for two different appointments at the same time', async () => {
      const s = await setup();
      const second = await s.addCalendar('other');
      await s.add(ics(start, 15), start, end, s.cal, 'uid-a');
      await s.add(ics(start, 15).replace('SUMMARY:Standup', 'SUMMARY:Dentist'), start, end, second, 'uid-b');
      expect((await s.make().tick()).sent).toBe(2);
      expect(s.sent.map((m) => m.payload.title).sort()).toEqual(['Dentist', 'Standup']);
    });

    it('rings twice for the same title at another start or another reminder', async () => {
      const s = await setup();
      const second = await s.addCalendar('other');
      await s.add(ics(start, 15), start, end, s.cal, 'uid-a');
      await s.add(ics(start + 60_000, 16), start + 60_000, end + 60_000, second, 'uid-b');
      await s.make().tick();
      expect(s.sent).toHaveLength(2);
    });

    it('does not ring a duplicate again after a restart, a later look, or a copy that arrives later', async () => {
      const s = await setup();
      const second = await s.addCalendar('shared');
      await s.add(ics(start, 15), start, end, s.cal, 'uid-a');
      await s.add(ics(start, 15), start, end, second, 'uid-b');
      await s.make().tick();
      expect(s.sent).toHaveLength(1);
      // A restart (new pusher) and the next minutes of the same reminder.
      await s.make().tick();
      s.setClock(NOW + 60_000);
      await s.make().tick();
      // A third copy synced after the first rang.
      const third = await s.addCalendar('late');
      await s.add(ics(start, 15), start, end, third, 'uid-c');
      await Promise.all([s.make().tick(), s.make().tick()]);
      expect(s.sent).toHaveLength(1);
    });

    it('rings the copy of a calendar that is on when the other one has its reminders off', async () => {
      const s = await setup();
      const second = await s.addCalendar('shared');
      await s.add(ics(start, 15), start, end, s.cal, 'uid-a');
      await s.add(ics(start, 15), start, end, second, 'uid-b');
      await s.q('INSERT INTO calendar_reminder_mutes (calendar_id, user_id) VALUES ($1, $2)', [
        s.cal,
        s.user,
      ]);
      await s.make().tick();
      expect(s.sent).toHaveLength(1);
    });
  });

  it('reaches the native apps only when an install declared calendar_reminder', async () => {
    const s = await setup(false);
    const device = (
      await s.q(
        "INSERT INTO push_devices (user_id, platform, endpoint, p256dh, auth, app_version, locale) VALUES ($1, 'ios', 'https://relay.test/1', 'k', 'a', '1', 'en') RETURNING id",
        [s.user],
      )
    ).rows[0]?.id;
    const mobile = async (_u: string, d: DueForPush) => {
      s.mobile.push(d.eventId);
      return 1;
    };
    const start = NOW + 10 * 60_000;
    await s.add(ics(start, 15), start, start + 1_800_000);
    // An app that never said it can show one (today's apps: it would read as « Nouveau message »): nothing.
    await s.make({ mobile }).tick();
    expect(s.mobile).toEqual([]);
    await s.q("INSERT INTO push_device_features (device_id, feature) VALUES ($1, 'calendar_reminder')", [
      device,
    ]);
    const later = NOW + 40 * 60_000;
    await s.add(ics(later, 15), later, later + 1_800_000);
    s.setClock(NOW + 30 * 60_000);
    await s.make({ mobile }).tick();
    expect(s.mobile).toHaveLength(1);
    // On by default; REMINDER_PUSH_MOBILE=0 turns it off.
    expect(reminderMobileOn({})).toBe(true);
    expect(reminderMobileOn({ REMINDER_PUSH_MOBILE: '1' })).toBe(true);
    expect(reminderMobileOn({ REMINDER_PUSH_MOBILE: '0' })).toBe(false);
    expect(reminderMobileOn({ REMINDER_PUSH_MOBILE: 'false' })).toBe(false);
  });
});

describe('the default reminder', () => {
  let t: TestDb;
  afterEach(() => t?.close());

  async function setup() {
    t = await createTestDb();
    const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
    const user = (await q("INSERT INTO users (username) VALUES ('d') RETURNING id")).rows[0]?.id as string;
    const acc = (
      await q(
        "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'a', 'https://d.example/', 'u', 'p') RETURNING id",
        [user],
      )
    ).rows[0]?.id;
    const cal = (
      await q(
        "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, 'https://d.example/c/', 'c') RETURNING id",
        [acc, user],
      )
    ).rows[0]?.id;
    await q(
      "INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, 'https://p.test/1', 'k', 'a')",
      [user],
    );
    let n = 0;
    const add = async (ical: string, rangeStart: number, rangeEnd: number | null) =>
      (
        await q(
          'INSERT INTO calendar_events (calendar_id, user_id, href, ical, range_start, range_end) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [
            cal,
            user,
            `e${n++}.ics`,
            ical,
            new Date(rangeStart),
            rangeEnd === null ? null : new Date(rangeEnd),
          ],
        )
      ).rows[0]?.id as string;
    const sent: ReminderPayload[] = [];
    const live: WsReminder[] = [];
    const logs: { level: string; fields: Record<string, unknown>; msg: string }[] = [];
    const logAt =
      (level: string) =>
      (fields: unknown, msg?: string): void =>
        void logs.push({ level, fields: fields as Record<string, unknown>, msg: msg ?? '' });
    let clock = NOW;
    let reach = 1;
    const make = (over: Partial<ReminderPusherDeps> = {}) =>
      new ReminderPusher({
        db: t.db,
        log: { info: logAt('info'), warn: logAt('warn'), error: logAt('error') } as never,
        push: async (_u, payload) => {
          sent.push(payload);
          return reach;
        },
        live: (_u, event) => {
          live.push(event);
          return true;
        },
        env: {},
        now: () => clock,
        ...over,
      });
    const prefs = (value: Record<string, unknown>) =>
      q('UPDATE users SET preferences = $2::jsonb WHERE id = $1', [user, JSON.stringify(value)]);
    return {
      q,
      user,
      add,
      sent,
      live,
      logs,
      make,
      prefs,
      setClock: (ms: number) => {
        clock = ms;
      },
      setReach: (r: number) => {
        reach = r;
      },
    };
  }

  it('rings an event without VALARM an hour before, by Web Push and on the open pages, once', async () => {
    const s = await setup();
    const start = NOW + 59 * 60_000; // default due at NOW - 1 min
    const id = await s.add(ics(start, null), start, start + 1_800_000);
    expect((await s.make().tick()).sent).toBe(1);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ kind: 'reminder', title: 'Standup', body: 'In 59 min - Room 4' });
    expect(s.live).toEqual([
      {
        type: 'calendar_reminder',
        key: `${id}||${Math.floor((NOW - 60_000) / 60_000)}`,
        eventId: id,
        recurrenceId: null,
        summary: 'Standup',
        location: 'Room 4',
        allDay: false,
        start: new Date(start).toISOString(),
        end: new Date(start + 1_800_000).toISOString(),
        at: new Date(NOW - 60_000).toISOString(),
        url: `/calendar?view=day&week=2026-12-16&open=${id}`,
      },
    ]);
    // A restart one minute later: the claim holds, nothing goes out twice.
    s.setClock(NOW + 60_000);
    await s.make().tick();
    expect(s.sent).toHaveLength(1);
    expect(s.live).toHaveLength(1);
    // One info line per reminder, without the title or the place.
    const lines = s.logs.filter((l) => l.msg === 'reminder sent');
    expect(lines).toHaveLength(1);
    expect(lines[0]?.fields).toMatchObject({ eventId: id, web: 1, ws: true });
    expect(JSON.stringify(s.logs)).not.toMatch(/Standup|Room 4/);
  });

  it('follows eventReminderMinutes, and sends nothing once it is off', async () => {
    const s = await setup();
    const start = NOW + 14 * 60_000; // 15 min default due at NOW - 1 min; 60 min default long past
    await s.add(ics(start, null), start, start + 1_800_000);
    await s.prefs({ eventReminderMinutes: 0 });
    await s.make().tick();
    expect(s.sent).toHaveLength(0);
    await s.prefs({ eventReminderMinutes: 15 });
    await s.make().tick();
    expect(s.sent.map((p) => p.body)).toEqual(['In 14 min - Room 4']);
  });

  it('ignores a default more than 10 minutes late (a restart), and sends it when it is just due', async () => {
    const s = await setup();
    const late = NOW + 45 * 60_000; // due at NOW - 15 min
    await s.add(ics(late, null), late, late + 1_800_000);
    await s.make().tick();
    expect(s.sent).toHaveLength(0);
  });

  it('rings each occurrence of a series', async () => {
    const s = await setup();
    const first = NOW - 2 * 86_400_000 + 59 * 60_000;
    await s.add(ics(first, null, 'RRULE:FREQ=DAILY;COUNT=5'), first, null);
    await s.make().tick();
    expect(s.sent.map((p) => p.start)).toEqual([new Date(NOW + 59 * 60_000).toISOString()]);
    s.setClock(NOW + 86_400_000);
    await s.make().tick();
    expect(s.sent.map((p) => p.start)).toEqual([
      new Date(NOW + 59 * 60_000).toISOString(),
      new Date(NOW + 86_400_000 + 59 * 60_000).toISOString(),
    ]);
  });

  it('rings an all-day event at 9:00 in the user zone on its day', async () => {
    const s = await setup();
    await s.prefs({ calendarTimezone: 'Europe/Zurich' });
    // 2026-12-16 9:00 in Zurich is 8:00 UTC: NOW, not due yet; a minute later it is.
    await s.add(allDay('2026-12-16'), NOW - 86_400_000, NOW + 2 * 86_400_000);
    await s.make().tick();
    expect(s.sent).toHaveLength(0);
    s.setClock(NOW + 60_000);
    await s.make().tick();
    expect(s.sent).toHaveLength(1);
    expect(s.live[0]).toMatchObject({ allDay: true, start: '2026-12-16', at: '2026-12-16T08:00:00.000Z' });
  });

  it('rings nothing for a cancelled event or one the user declined', async () => {
    const s = await setup();
    const start = NOW + 59 * 60_000;
    await s.add(ics(start, null, 'STATUS:CANCELLED'), start, start + 1_800_000);
    await s.add(
      ics(
        start,
        null,
        'ORGANIZER:mailto:boss@example.com\r\nATTENDEE;PARTSTAT=DECLINED:mailto:me@example.com',
      ),
      start,
      start + 1_800_000,
    );
    await s.make({ addresses: async () => ['me@example.com'] }).tick();
    expect(s.sent).toHaveLength(0);
    expect(s.live).toHaveLength(0);
  });

  it('warns when a browser the user has did not get it', async () => {
    const s = await setup();
    s.setReach(0);
    const start = NOW + 59 * 60_000;
    await s.add(ics(start, null), start, start + 1_800_000);
    await s.make().tick();
    expect(s.logs.filter((l) => l.level === 'warn').map((l) => l.fields)).toEqual([
      expect.objectContaining({ web: 0, ws: true }),
    ]);
  });
});

describe('the timer', () => {
  afterEach(() => vi.useRealTimers());

  it('looks at start, then just after each whole minute, so a reminder goes out on its minute', async () => {
    vi.useFakeTimers();
    const start = Date.parse('2026-12-16T08:00:20Z');
    vi.setSystemTime(start);
    const p = new ReminderPusher({
      db: {} as never,
      log: { info() {}, warn() {}, error() {} },
      now: () => Date.now(),
    });
    const tick = vi.spyOn(p, 'tick').mockResolvedValue({ sent: 0, skipped: false });
    p.start();
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(40_000); // 08:01:00.000
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(600); // 08:01:00.600
    expect(tick).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000); // 08:02:00.600
    expect(tick).toHaveBeenCalledTimes(3);
    await p.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(tick).toHaveBeenCalledTimes(3);
  });
});

describe('the payload', () => {
  const due = {
    key: 'e|r|1',
    eventId: 'e',
    recurrenceId: null,
    summary: 'Dentist',
    location: null,
    allDay: false,
    start: '2026-12-16T22:30:00.000Z',
    end: '2026-12-16T23:00:00.000Z',
    at: '2026-12-16T22:15:00.000Z',
  };

  it('opens the agenda on the day of the event in the user zone', () => {
    expect(reminderPayload(due, Date.parse(due.at), 'Pacific/Auckland').url).toBe(
      '/calendar?view=day&week=2026-12-17&open=e',
    );
    expect(reminderPayload(due, Date.parse(due.at), null).url).toBe(
      '/calendar?view=day&week=2026-12-16&open=e',
    );
  });

  it('gives the native app the event, its title and place only with previews on', () => {
    expect(mobileReminderPayload({ ...due, location: 'Bern' }, { previews: false })).toEqual({
      v: 1,
      type: 'calendar_reminder',
      key: 'e|r|1',
      eventId: 'e',
      recurrenceId: null,
      at: due.at,
      start: due.start,
      end: due.end,
      allDay: false,
    });
    expect(mobileReminderPayload({ ...due, location: 'Bern' }, { previews: true })).toMatchObject({
      summary: 'Dentist',
      location: 'Bern',
    });
  });

  it('cuts a very long title', () => {
    const p = reminderPayload({ ...due, summary: 'x'.repeat(5000) }, Date.parse(due.at), null);
    expect(p.title.length).toBeLessThan(300);
  });
});
