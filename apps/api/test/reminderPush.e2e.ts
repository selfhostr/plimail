// End-to-end check of the reminder push (specs/api/calendar.md#reminder-push), against a real PostgreSQL and a test
// relay on this machine: an event with no VALARM is stored for a user who never set `eventReminderMinutes` (so 60),
// starting a little over an hour from now; the pusher assembled as main.ts assembles it (reminderPusherDeps) runs on
// its real one-minute timer, and the test relay decrypts what it gets with the keys of a fake install. It shows the
// reminder go out at its minute, once, to the install that declared `calendar_reminder` and to the browser, not to the
// install that did not; and nothing more after a restart. Never reaches a real device.
//
//   PLIMAIL_TEST_DATABASE_URL=postgres://plimail:plimail@localhost:5433/plimail node apps/api/test/reminderPush.e2e.ts
//
// Exit 0 when every check holds.
import { createDecipheriv, createECDH, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, globalAgent } from 'node:https';
import type { AddressInfo } from 'node:net';
import { createLogger } from '@plimail/core';
import { PushDeviceStore, PushStore } from '@plimail/push';
import { startReminderPusher } from '../src/push/reminderPush.ts';
import { reminderPusherDeps } from '../src/push/reminderWiring.ts';
import { createTestDb } from '../src/testing/db.ts';

const say = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), e2e: msg, ...extra }));

// ── A fake install: P-256 key and auth secret, as an app registers them ──
type Install = { name: string; ecdh: ReturnType<typeof createECDH>; auth: Buffer };
const install = (name: string): Install => {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return { name, ecdh, auth: randomBytes(16) };
};

/** RFC 8291 (aes128gcm), the receiving side: what the app's notification service does. */
function open(body: Buffer, to: Install): unknown {
  const salt = body.subarray(0, 16);
  const idlen = body.readUInt8(20);
  const serverKey = body.subarray(21, 21 + idlen);
  const sealed = body.subarray(21 + idlen);
  const shared = to.ecdh.computeSecret(serverKey);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), to.ecdh.getPublicKey(), serverKey]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, to.auth, info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  const end = plain.lastIndexOf(2);
  return JSON.parse(plain.subarray(0, end).toString('utf8'));
}

// ── The test relay: HTTPS on localhost with the push package's test certificate ──
const fixtures = new URL('../../../packages/push/src/fixtures/', import.meta.url);
const cert = readFileSync(new URL('localhost.crt', fixtures));
const key = readFileSync(new URL('localhost.key', fixtures));
globalAgent.options.ca = cert;

const ios = install('ios-with-calendar_reminder');
const old = install('ios-without-feature');
const browser = install('browser');
const byPath = new Map<string, Install>();
const received: { at: string; to: string; payload: unknown; headers: Record<string, unknown> }[] = [];
const relay = createServer({ key, cert }, (req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const at = new Date().toISOString();
    const to = byPath.get(req.url ?? '');
    let payload: unknown = null;
    try {
      payload = to ? open(Buffer.concat(chunks), to) : null;
    } catch (err) {
      payload = { undecryptable: String(err) };
    }
    const headers = {
      ttl: req.headers.ttl,
      urgency: req.headers.urgency,
      'content-encoding': req.headers['content-encoding'],
      'x-relay-token': req.headers['x-relay-token'] ? '(present)' : '(absent)',
      authorization: String(req.headers.authorization ?? '').slice(0, 12) + '…',
    };
    received.push({ at, to: to?.name ?? '?', payload, headers });
    console.log(
      JSON.stringify({
        time: at,
        relay: 'POST',
        path: `${(req.url ?? '').slice(0, 14)}…`,
        to: to?.name,
        headers,
        payload,
      }),
    );
    res.writeHead(201).end();
  });
});
await new Promise<void>((r) => relay.listen(0, '127.0.0.1', r));
const origin = `https://localhost:${(relay.address() as AddressInfo).port}`;

// ── The database: a throwaway one on the lab server, production schema and migrations ──
const t = await createTestDb({ backend: 'postgres' });
const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
let failed = false;
const check = (ok: boolean, what: string) => {
  say(ok ? `OK ${what}` : `FAIL ${what}`);
  if (!ok) failed = true;
};

try {
  const user = (
    await q('INSERT INTO users (username, preferences) VALUES ($1, $2::jsonb) RETURNING id', [
      `e2e-${randomUUID().slice(0, 8)}`,
      JSON.stringify({ calendarTimezone: 'Europe/Zurich' }),
    ])
  ).rows[0]?.id as string;
  const acc = (
    await q(
      "INSERT INTO caldav_accounts (user_id, name, server_url, username, password) VALUES ($1, 'a', 'https://dav.example/', 'u', 'p') RETURNING id",
      [user],
    )
  ).rows[0]?.id;
  const cal = (
    await q(
      "INSERT INTO calendars (account_id, user_id, url, name) VALUES ($1, $2, 'https://dav.example/c/', 'c') RETURNING id",
      [acc, user],
    )
  ).rows[0]?.id;

  // The installs sign in with a cookie session, as the web-registered ones; the relay endpoints are on the test relay.
  const sessionId = randomUUID();
  await q(
    "INSERT INTO sessions (id, user_id, data, expires_at) VALUES ($1, $2, '{}'::jsonb, now() + interval '1 day')",
    [sessionId, user],
  );
  const devices = new PushDeviceStore(t.db);
  for (const [i, d, features] of [
    [1, ios, ['calendar_reminder']],
    [2, old, []],
  ] as const) {
    const path = `/push/${randomBytes(16).toString('hex')}`;
    byPath.set(path, d);
    await devices.upsert(user, {
      platform: 'ios',
      endpoint: `${origin}${path}`,
      p256dh: d.ecdh.getPublicKey().toString('base64url'),
      auth: d.auth.toString('base64url'),
      signIn: { sessionId },
      appVersion: `e2e-${i}`,
      locale: 'fr-CH',
      previews: true,
      features,
    });
  }
  const browserPath = `/browser/${randomBytes(8).toString('hex')}`;
  byPath.set(browserPath, browser);
  await new PushStore(t.db).upsert(
    user,
    `${origin}${browserPath}`,
    browser.ecdh.getPublicKey().toString('base64url'),
    browser.auth.toString('base64url'),
    { sessionId },
  );

  // Starts at the next whole minute plus 61 minutes: the default reminder (60) is due a minute or two from now.
  const nextMinute = Math.ceil((Date.now() + 1000) / 60_000) * 60_000;
  const startMs = nextMinute + 61 * 60_000;
  const dueMs = startMs - 60 * 60_000;
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//e2e//EN',
    'BEGIN:VEVENT',
    'UID:e2e-1',
    'DTSTAMP:20261217T000000Z',
    'SUMMARY:Rendez-vous de test',
    'LOCATION:Salle 4',
    `DTSTART:${stamp(startMs)}`,
    `DTEND:${stamp(startMs + 30 * 60_000)}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  const eventId = (
    await q(
      'INSERT INTO calendar_events (calendar_id, user_id, href, ical, range_start, range_end) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [
        cal,
        user,
        'https://dav.example/c/e2e.ics',
        ics,
        new Date(startMs - 86_400_000),
        new Date(startMs + 86_400_000),
      ],
    )
  ).rows[0]?.id as string;
  say('event stored, no VALARM, preference eventReminderMinutes not set (60)', {
    eventId,
    start: new Date(startMs).toISOString(),
    reminderDue: new Date(dueMs).toISOString(),
  });

  const live: { at: string; type: string; key: string }[] = [];
  const wiring = {
    db: t.db,
    log: createLogger({ logLevel: 'info' }),
    vapid: (() => {
      const v = createECDH('prime256v1');
      v.generateKeys();
      return {
        publicKey: v.getPublicKey().toString('base64url'),
        privateKey: v.getPrivateKey().toString('base64url'),
        subject: 'mailto:e2e@example.org',
      };
    })(),
    relay: { origin, token: 'e2e-relay-token-'.padEnd(40, 'x') },
    hub: {
      send: (_userId: string, event: { type: string; key?: string }) => {
        live.push({ at: new Date().toISOString(), type: event.type, key: String(event.key) });
        say('WebSocket event to the user', { type: event.type, key: event.key });
      },
      isOnline: () => true,
    },
    addresses: async () => [],
    env: {},
    // The test relay is on 127.0.0.1: the only opt-out of the push sender's network guard.
    network: { allowLocal: true },
  };
  const pusher = startReminderPusher(reminderPusherDeps(wiring as never));
  say('pusher started on its real 60 s timer');

  const deadline = dueMs + 3 * 60_000;
  while (received.length < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 1000));
  await new Promise((r) => setTimeout(r, 2000));
  await pusher.stop();

  const toIos = received.filter((r) => r.to === ios.name);
  const toBrowser = received.filter((r) => r.to === browser.name);
  check(toIos.length === 1, 'the install with calendar_reminder got exactly one push');
  check(
    received.every((r) => r.to !== old.name),
    'the install without the feature got nothing',
  );
  check(toBrowser.length === 1, 'the browser got exactly one Web Push');
  check(live.length === 1, 'one WebSocket event');
  const first = toIos[0];
  if (first) {
    const lateMs = Date.parse(first.at) - dueMs;
    check(
      lateMs >= 0 && lateMs < 70_000,
      `sent ${Math.round(lateMs / 1000)} s after its due minute (one tick at most)`,
    );
    const p = first.payload as Record<string, unknown>;
    check(
      p.type === 'calendar_reminder' && p.eventId === eventId && p.summary === 'Rendez-vous de test',
      'the app payload names the event',
    );
    check(first.headers.ttl === '1800' && first.headers.urgency === 'high', 'TTL 1800 and urgency high');
    check(first.headers['x-relay-token'] === '(present)', 'the relay token goes to the relay');
  }

  // A restart: a new pusher, the same minute. The claim holds.
  const before = received.length;
  const again = startReminderPusher(reminderPusherDeps(wiring as never));
  await new Promise((r) => setTimeout(r, 3000));
  await again.stop();
  check(received.length === before, 'a restart sends nothing again');
  const claims = (
    await q('SELECT key, due_at, sent_at FROM calendar_reminder_pushes WHERE user_id = $1', [user])
  ).rows;
  say('claims', { claims });
  // The event's own, and the one of its title and start (dedupeKeysOf): the row has no iCal UID, or there would be three.
  const keys = claims.map((r) => String(r.key).split('|')[0]).sort();
  check(
    JSON.stringify(keys) === JSON.stringify([eventId, 't'].sort()),
    'one claim for the event and one for the appointment in calendar_reminder_pushes',
  );
} finally {
  await t.close();
  relay.close();
}
say(failed ? 'FAILED' : 'ALL CHECKS PASSED');
process.exit(failed ? 1 : 0);
