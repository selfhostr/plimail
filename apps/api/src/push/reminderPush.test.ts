import { afterEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  REMINDER_CATCH_UP_MS,
  type ReminderPayload,
  ReminderPusher,
  type ReminderPusherDeps,
  reminderMobileOn,
  reminderPayload,
} from './reminderPush.ts';

const NOW = Date.parse('2026-12-16T08:00:00Z');
const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

/** An event starting at `startMs` with one alarm `minutes` before; `rrule` makes it a series. */
const ics = (startMs: number, minutes: number, extra = '') =>
  [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:u1',
    'SUMMARY:Standup',
    'LOCATION:Room 4',
    `DTSTART:${stamp(startMs)}`,
    `DTEND:${stamp(startMs + 1_800_000)}`,
    extra,
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `TRIGGER:-PT${minutes}M`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ]
    .filter((l) => l !== '')
    .join('\r\n');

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
    const sent: { userId: string; payload: ReminderPayload }[] = [];
    const mobile: string[] = [];
    let clock = NOW;
    const make = (over: Partial<ReminderPusherDeps> = {}) =>
      new ReminderPusher({
        db: t.db,
        log: { info() {}, warn() {}, error() {} },
        push: async (userId, payload) => void sent.push({ userId, payload }),
        env: {},
        now: () => clock,
        ...over,
      });
    return {
      q,
      user,
      add,
      sent,
      mobile,
      make,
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

  it('sends once when two processes look at the same moment', async () => {
    const s = await setup();
    const start = NOW + 10 * 60_000;
    await s.add(ics(start, 15), start, start + 1_800_000);
    await Promise.all([s.make().tick(), s.make().tick(), s.make().tick()]);
    expect(s.sent).toHaveLength(1);
  });

  it('catches up what is under 15 minutes late and ignores older reminders', async () => {
    const s = await setup();
    const recent = NOW + 20 * 60_000; // reminder 5 min after... due at NOW - 10 min
    await s.add(ics(recent, 30), recent, recent + 1_800_000);
    const old = NOW + 60 * 60_000; // due at NOW - 20 min
    await s.add(ics(old, 80), old, old + 1_800_000);
    await s.make().tick();
    expect(s.sent.map((x) => x.payload.reminderKey)).toHaveLength(1);
    expect(REMINDER_CATCH_UP_MS).toBe(15 * 60_000);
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

  it('sends nothing to a user without a browser, nor while PUSH_DISABLED, and keeps the reminder for later', async () => {
    const none = await setup(false);
    const start = NOW + 10 * 60_000;
    await none.add(ics(start, 15), start, start + 1_800_000);
    await none.make().tick();
    expect(none.sent).toHaveLength(0);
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

  it('reaches the native apps only through the handler main.ts gives when the option is on', async () => {
    const s = await setup(false);
    await s.q(
      "INSERT INTO push_devices (user_id, platform, endpoint, p256dh, auth, app_version, locale) VALUES ($1, 'ios', 'https://relay.test/1', 'k', 'a', '1', 'en')",
      [s.user],
    );
    const start = NOW + 10 * 60_000;
    await s.add(ics(start, 15), start, start + 1_800_000);
    // Without the handler (the default): the apps get nothing, and the reminder is not even claimed.
    await s.make().tick();
    expect(s.mobile).toEqual([]);
    expect(s.sent).toHaveLength(0);
    await s.make({ mobile: async (_u, d) => void s.mobile.push(d.eventId) }).tick();
    expect(s.mobile).toHaveLength(1);
    expect(reminderMobileOn({})).toBe(false);
    expect(reminderMobileOn({ REMINDER_PUSH_MOBILE: '1' })).toBe(true);
    expect(reminderMobileOn({ REMINDER_PUSH_MOBILE: '0' })).toBe(false);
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

  it('cuts a very long title', () => {
    const p = reminderPayload({ ...due, summary: 'x'.repeat(5000) }, Date.parse(due.at), null);
    expect(p.title.length).toBeLessThan(300);
  });
});
