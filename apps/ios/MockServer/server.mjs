// A stand-in for the Plimail API that the UI test runs the app against (`node server.mjs`, PORT 8787).
// Same answers as PlimailKitTesting.FixtureTransport: the fixtures, the user `alex` / `demo-password`,
// TOTP `123456`, and the session in a `connect.sid` cookie. No dependencies.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const fixture = (name) => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'));
// The state the UI tests change (accounts muted, invitations answered, keys imported, reminders set, device
// tokens...) is built here, and built again by `GET /__mock/reset`: each UI test starts from the fixtures, with
// dates moved to the day of the reset.
let chat, pushDevices, user, accounts, folders, messages, bodies, pgp, ownKeys, keyring, contacts, sessions, calendar, tasks, draftUid, prefs;
const day = 24 * 3600 * 1000;
// OpenPGP: the user's key (Bob's test key, passphrase "bob passphrase"), the keyring (Alice, verified) and the raw
// source of the two OpenPGP messages, all from PGPCore/testdata (made by OpenPGP.js, as the web app writes them).
const testdata = (name) => readFileSync(new URL(`../PGPCore/testdata/${name}`, import.meta.url));

// The team chat (specs/api/chat.md): the user `alex` is in the organisation "Lac" with Camille and Marc; `seq` counts
// the messages of the whole mock. `GET /__mock/chat?org=none` takes the user out of the organisation.
function loadChat() {
  const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const people = [
    { id: '0d4e6f8a-1b2c-4d3e-8f5a-6b7c8d9e0f12', username: 'alex', displayName: 'Alex Martin', role: 'member', online: true },
    { id: 'a1000000-0000-4000-8000-000000000002', username: 'camille', displayName: 'Camille Roy', role: 'admin', online: true },
    { id: 'a1000000-0000-4000-8000-000000000003', username: 'marc', displayName: null, role: 'member', online: false },
  ];
  const general = 'b1000000-0000-4000-8000-000000000001';
  const direct = 'b1000000-0000-4000-8000-000000000002';
  const msg = (seq, conversationId, who, text, minutes) => ({
    id: `d1000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    seq: String(seq),
    conversationId,
    authorId: people[who].id,
    authorName: people[who].displayName ?? people[who].username,
    webhookId: null,
    webhook: false,
    text,
    card: null,
    mentions: [],
    createdAt: at(minutes),
  });
  chat = {
    org: { id: 'e1000000-0000-4000-8000-000000000001', name: 'Lac' },
    people,
    seq: 5,
    conversations: [
      { id: general, kind: 'team', name: 'general', peer: null, lastReadSeq: '1' },
      { id: direct, kind: 'direct', name: 'Camille Roy', peer: people[1], lastReadSeq: '0' },
    ],
    messages: [
      msg(1, general, 0, 'Bienvenue dans le salon.', 600),
      msg(2, general, 1, 'La réunion est à 14 h.', 30),
      msg(3, general, 1, 'Salle B, apportez le budget.', 29),
      msg(4, general, 2, 'Bien reçu.', 12),
      msg(5, direct, 1, 'Tu as vu le budget ?', 5),
    ],
  };
}
const chatConversation = (c) => {
  const mine = chat.messages.filter((m) => m.conversationId === c.id);
  const unread = mine.filter((m) => Number(m.seq) > Number(c.lastReadSeq) && m.authorId !== chat.people[0].id).length;
  return { ...c, unread, mentioned: false, lastMessageAt: mine.at(-1)?.createdAt ?? null };
};

function load() {
  loadChat();
  user = fixture('user');
  accounts = fixture('accounts');
  folders = fixture('folders');
  // The fixtures are written as of 2026-12-03; the dates move with the clock so that the list always has an
  // "Aujourd'hui" and a "Plus anciens" part.
  const FIXTURE_DAY = Date.parse('2026-12-03T00:00:00Z');
  const shift = new Date().setUTCHours(0, 0, 0, 0) - FIXTURE_DAY;
  messages = fixture('messages');
  for (const list of Object.values(messages)) {
    for (const m of list.messages) m.date = new Date(Date.parse(m.date) + shift).toISOString();
  }
  // A conversation of three mails in the first account's inbox (`_thread` is the mock's own mark, never sent): the
  // threaded list shows one row for it, the flat list three. Not in the Swift fixtures: their counts stay.
  const inbox = messages['3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11/INBOX'];
  const conversation = [
    ['c1a20011-3b4c-4d5e-9f6a-7b8c9d0e1f2a', 'Budget du projet Lac', 'Élise Rey', 'elise@example.net', '2026-12-01T16:00:00.000Z'],
    ['c1a20012-3b4c-4d5e-9f6a-7b8c9d0e1f2a', 'Re: Budget du projet Lac', 'Marc Aubert', 'marc@example.net', '2026-12-01T17:00:00.000Z'],
    ['c1a20013-3b4c-4d5e-9f6a-7b8c9d0e1f2a', 'Re: Budget du projet Lac', 'Élise Rey', 'elise@example.net', '2026-12-01T18:00:00.000Z'],
  ];
  conversation.forEach(([id, subject, name, email, date], n) => {
    inbox.messages.push({
      ...inbox.messages[0],
      id,
      uid: String(1300 + n),
      message_id: `<lac${n}@example.net>`,
      subject,
      from_name: name,
      from_email: email,
      date: new Date(Date.parse(date) + shift).toISOString(),
      snippet: ['Voici le budget, dites-moi ce que vous en pensez.', 'Il manque la ligne des déplacements.', 'Ajoutée, merci.'][n],
      is_read: true,
      is_answered: false,
      is_replied_all: false,
      _thread: 'lac-thread',
    });
  });
  inbox.total += conversation.length;
  bodies = fixture('bodies');
  prefs = { autoLockMinutes: '1', theme: 'dark', groupByConversation: false, workingHours: { start: 8, end: 18 } };
  pushDevices = [];
  pgp = fixture('pgp');
  ownKeys = pgp.ownKeys.map(({ publicFile, privateFile, ...key }) => ({
    ...key,
    armoredPublic: testdata(publicFile).toString('utf8'),
    armoredPrivate: testdata(privateFile).toString('utf8'),
  }));
  keyring = pgp.keyring.map(({ file, ...row }) => ({ ...row, armored: testdata(file).toString('utf8') }));
  contacts = fixture('contacts');
  sessions = fixture('sessions');
  calendar = fixture('calendar');
  for (const e of calendar.events) {
    // An all-day event's dates are days (YYYY-MM-DD): they move by whole days.
    const move = (text) =>
      e.allDay
        ? new Date(Date.parse(`${text}T00:00:00Z`) + Math.round(shift / day) * day).toISOString().slice(0, 10)
        : new Date(Date.parse(text) + shift).toISOString();
    e.start = move(e.start);
    e.end = move(e.end);
    e.id = `${e.eventId}:${e.start}`;
  }
  // The reminders due and the invitations move with the events; a reply takes an invitation off the list.
  const moveDate = (text, allDay) =>
    allDay
      ? new Date(Date.parse(`${text}T00:00:00Z`) + Math.round(shift / day) * day).toISOString().slice(0, 10)
      : new Date(Date.parse(text) + shift).toISOString();
  for (const r of calendar.due) {
    r.start = moveDate(r.start, r.allDay);
    r.end = moveDate(r.end, r.allDay);
    r.at = moveDate(r.at, false);
    r.key = `${r.eventId}|${r.recurrenceId ?? ''}|${Math.floor(Date.parse(r.at) / 60000)}`;
  }
  for (const i of calendar.invitations) {
    i.start = moveDate(i.start, i.allDay);
    i.end = moveDate(i.end, i.allDay);
  }
  // The tasks' due dates move with the clock as the events do.
  tasks = fixture('tasks');
  for (const list of Object.values(tasks.tasks)) {
    for (const t of list) {
      if (!t.due) continue;
      const { value, dateOnly } = t.due;
      t.due.value = dateOnly
        ? new Date(Date.parse(`${value}T00:00:00Z`) + Math.round(shift / day) * day).toISOString().slice(0, 10)
        : new Date(Date.parse(value.endsWith('Z') ? value : `${value}Z`) + shift).toISOString().slice(0, 19) +
          (value.endsWith('Z') ? 'Z' : '');
    }
  }
  draftUid = 100;
}
load();
// `limit` and `cursor` (the offset as text) over a fixture list, as the server pages.
function page(list, params) {
  const all = list?.messages ?? [];
  const start = Number(params.get('cursor') ?? 0) || 0;
  const limit = Number(params.get('limit') ?? 50) || 50;
  const end = Math.min(all.length, start + limit);
  return {
    messages: all.slice(start, end),
    total: all.length,
    nextCursor: end < all.length ? String(end) : null,
  };
}
// The mock's own mark never leaves it.
const wire = ({ _thread, ...m }) => m;
const threadKey = (m) => m._thread ?? m.id;
// The same list read as `threaded=true`: one row per conversation, its newest mail, as the server groups.
function threaded(list, params) {
  const rows = [];
  for (const m of list?.messages ?? []) {
    const same = (list.messages ?? []).filter((o) => threadKey(o) === threadKey(m));
    const newest = same.reduce((a, b) => (Date.parse(b.date) > Date.parse(a.date) ? b : a));
    if (newest !== m) continue;
    // The newest mail stands for the row; the subject and the sender are the thread's oldest, as the server says.
    const oldest = same.reduce((a, b) => (Date.parse(b.date) < Date.parse(a.date) ? b : a));
    rows.push({
      ...wire(m),
      subject: oldest.subject,
      from_name: oldest.from_name,
      from_email: oldest.from_email,
      thread_id: threadKey(m),
      reply_from_name: null,
      reply_from_email: null,
      reply_subject: null,
      has_contact_photo: false,
      message_count: same.length,
      unread_count: same.filter((o) => !o.is_read).length,
      others_starred: same.some((o) => o !== m && o.is_starred),
    });
  }
  const { messages: shown, nextCursor } = page({ messages: rows }, params);
  return { messages: shown, total: rows.length, nextCursor, threaded: true };
}
// What the actions take out of the lists (archive, move, delete): only the ids they name, so that a test sees
// whether the app touched one mail or the whole conversation.
function takeOut(ids) {
  const gone = new Set(ids);
  for (const list of Object.values(messages)) {
    const kept = list.messages.filter((m) => !gone.has(m.id));
    list.total -= list.messages.length - kept.length;
    list.messages = kept;
  }
}
const findMessage = (id) =>
  Object.values(messages)
    .flatMap((list) => list.messages)
    .find((m) => m.id === id);
// A 1×1 transparent PNG, for the image proxy.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const PENDING = 'pending-2fa';
const SIGNED_IN = 'signed-in';

function send(res, status, body, cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers['Set-Cookie'] = `connect.sid=${cookie}; Path=/; HttpOnly; SameSite=Lax`;
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {};
  }
}

/** The fixture body, or the snippet as text; remote images blocked unless asked for. */
function bodyOf(m, remoteImages) {
  const body = bodies[m.id] ?? {
    html: null,
    darkCss: null,
    lightOnly: false,
    inlineImagesFitted: false,
    text: m.snippet ?? '',
    attachments: [],
    pgp: null,
    hasBlockedRemoteImages: false,
    remoteImagesBlocked: false,
    remoteImagesProxied: false,
    trackersBlocked: 0,
    senderEmail: null,
    senderName: null,
    forwardedFromEmail: null,
    forwardedFromName: null,
    forwardedVia: null,
    bccAddresses: [],
  };
  if (!remoteImages || !body.hasBlockedRemoteImages) return body;
  const image = `<p><img src="/api/mail/messages/${m.id}/image?u=${encodeURIComponent('https://example.net/photo.png')}" alt=""></p>`;
  return {
    ...body,
    html: `${body.html ?? ''}${image}`,
    remoteImagesBlocked: false,
    remoteImagesProxied: true,
  };
}

// Device tokens (Authorization: Bearer plmd_...), the QR pairing of flow A and the browser request of flow B,
// as PlimailKitTesting.FixtureTransport answers them. The pairing completes on its second exchange: the browser
// "confirms" meanwhile.
const PAIRING_CODE = `pair${'A'.repeat(39)}`;
const LOGIN_REQUEST = `login${'B'.repeat(38)}`;
const LOCK_PIN = '1234';
const tokens = new Set();
const pairings = new Map();
let unlockFailures = 0;
// The UI test's network cut (`GET /__mock/offline`, then `/__mock/online`): every other request loses its connection.
let offline = false;
const device = {
  id: 'd0000000-0000-4000-8000-000000000001',
  name: 'iPhone',
  platform: 'ios',
  createdAt: '2026-12-03T08:00:00.000Z',
  lastUsedAt: null,
  lastIp: null,
  current: false,
};
const issueToken = () => {
  const token = `plmd_${randomBytes(32).toString('base64url')}`;
  tokens.add(token);
  return token;
};
const s256 = (verifier) => createHash('sha256').update(verifier).digest('base64url');
const later = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const session = /(?:^|;\s*)connect\.sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  const route = `${req.method} ${url.pathname}`;
  console.log(route, session ?? '-');
  if (route === 'GET /__mock/chat') {
    if (url.searchParams.get('org') === 'none') chat.org = null;
    return send(res, 200, { org: chat.org });
  }
  if (route === 'GET /__mock/offline' || route === 'GET /__mock/online') {
    offline = route.endsWith('offline');
    return send(res, 200, { offline });
  }
  // The UI tests' fresh start (`setUp`): the fixtures as at launch, no device token or pairing, the network on.
  if (route === 'GET /__mock/reset') {
    load();
    tokens.clear();
    pairings.clear();
    unlockFailures = 0;
    offline = false;
    return send(res, 200, { reset: true });
  }
  // What the agenda's bell has to show: `?invitations=N` keeps the first N, `?reminders=M` replaces the reminders due
  // by M an hour from now (the fixtures' depend on the time of day, so a test never relies on them).
  if (route === 'GET /__mock/agenda') {
    const invitations = url.searchParams.get('invitations');
    if (invitations !== null) calendar.invitations = calendar.invitations.slice(0, Number(invitations));
    const reminders = url.searchParams.get('reminders');
    if (reminders !== null) {
      const template = calendar.due[0];
      const at = Date.now() + 3600_000;
      calendar.due = Array.from({ length: Number(reminders) }, (_, n) => ({
        ...template,
        at: new Date(at + n * 60_000).toISOString(),
        start: new Date(at + 900_000).toISOString(),
        end: new Date(at + 2_700_000).toISOString(),
        key: `${template.eventId}||${n}`,
      }));
    }
    return send(res, 200, { invitations: calendar.invitations.length, reminders: calendar.due.length });
  }
  // The plaintext of a `calendar_reminder` push as the server builds it (specs/api/push.md#calendar-reminder), for a
  // test to feed the notification's decoding: `?previews=0` leaves out the summary and the location, `?allDay=1` makes
  // it an all-day event.
  if (route === 'GET /__mock/reminder-payload') {
    const previews = url.searchParams.get('previews') !== '0';
    const allDay = url.searchParams.get('allDay') === '1';
    const start = new Date(Date.now() + 3600_000);
    start.setUTCSeconds(0, 0);
    const day = start.toISOString().slice(0, 10);
    const eventId = 'd0000000-0000-4000-8000-000000000001';
    return send(res, 200, {
      v: 1, type: 'calendar_reminder', key: `${eventId}||${Math.floor(Date.now() / 60000)}`, eventId, recurrenceId: null,
      at: new Date().toISOString(), start: allDay ? day : start.toISOString(),
      end: allDay ? new Date(Date.parse(day) + 86400_000).toISOString().slice(0, 10) : new Date(+start + 3600_000).toISOString(),
      allDay, ...(previews ? { summary: 'Point équipe', location: 'Salle 4' } : {}),
    });
  }
  // What the server holds now, for a test to compare with what the app did: the ids left in the first account's
  // inbox and the preferences.
  if (route === 'GET /__mock/state') {
    const inbox = messages['3f6c2a1e-8b4d-4c2a-9e71-5d0b6a7c8e11/INBOX'].messages.map((m) => m.id);
    return send(res, 200, { inbox, prefs, pushDevices });
  }
  if (offline) return req.socket.destroy();
  if (req.method !== 'GET' && !req.headers['x-requested-with']) {
    return send(res, 403, { error: 'Missing required X-Requested-With header' });
  }
  if (route === 'POST /api/auth/login') {
    const { username, password } = await readJson(req);
    if (username !== 'alex' || password !== 'demo-password')
      return send(res, 401, { error: 'Invalid credentials' });
    return send(res, 200, { requiresTOTP: true, deviceTrustAvailable: false }, PENDING);
  }
  if (route === 'POST /api/auth/2fa/challenge') {
    const { code } = await readJson(req);
    if (session !== PENDING || code !== '123456') return send(res, 401, { error: 'Invalid code' });
    return send(res, 200, { user }, SIGNED_IN);
  }
  if (route === 'POST /api/auth/device-login') {
    const body = await readJson(req);
    if (body.challenge !== undefined) {
      if (body.challenge !== 'challenge-1') return send(res, 400, { error: 'No pending authentication' });
      if (body.code !== '123456') return send(res, 401, { error: 'Invalid code' });
      return send(res, 200, { token: issueToken(), expiresAt: later(90 * 86400), device, user });
    }
    if (body.username !== 'alex' || body.password !== 'demo-password') {
      return send(res, 401, { error: 'Invalid credentials' });
    }
    if (typeof body.deviceName !== 'string' || body.platform !== 'ios') {
      return send(res, 400, { error: 'deviceName is required (1 to 100 characters)' });
    }
    return send(res, 200, { requiresTOTP: true, challenge: 'challenge-1', expiresIn: 300 });
  }
  if (route === 'POST /api/auth/qr/pairings/claim') {
    const { code, codeChallenge } = await readJson(req);
    if (code !== PAIRING_CODE || typeof codeChallenge !== 'string') {
      return send(res, 404, { error: 'Pairing code not found or expired', code: 'expired' });
    }
    const id = `pairing${'C'.repeat(36)}`;
    pairings.set(id, { challenge: codeChallenge, exchanges: 0 });
    return send(res, 200, { id, status: 'claimed', expiresAt: later(120), expiresIn: 120 });
  }
  if (route === 'POST /api/auth/qr/pairings/exchange') {
    const { id, codeVerifier } = await readJson(req);
    const pairing = pairings.get(id);
    if (!pairing) return send(res, 404, { error: 'Pairing not found or expired', code: 'expired' });
    if (s256(codeVerifier ?? '') !== pairing.challenge) {
      return send(res, 403, { error: 'Wrong verifier', code: 'wrong_verifier' });
    }
    pairing.exchanges += 1;
    if (pairing.exchanges === 1) {
      // The computer has not confirmed yet: answer after a moment, as the long poll does.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return send(res, 200, { status: 'claimed', expiresAt: later(120) });
    }
    pairings.delete(id);
    return send(res, 200, { status: 'completed', token: issueToken(), device, user });
  }
  const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (bearer && !tokens.has(bearer))
    return send(res, 401, { error: 'Not authenticated', code: 'invalid_token' });
  if (session !== SIGNED_IN && !bearer) return send(res, 401, { error: 'Not authenticated' });
  if (route === 'POST /api/auth/device-refresh') {
    if (!bearer)
      return send(res, 400, { error: 'Only a device token can be refreshed', code: 'device_token_required' });
    tokens.delete(bearer);
    return send(res, 200, {
      token: issueToken(),
      expiresAt: later(90 * 86400),
      device: { ...device, current: true },
    });
  }
  // No relay on the mock, as on an instance without one: the app registers nothing.
  // What an install registers with: kept for GET /__mock/state. Each registration replaces the device's `features`.
  if (route === 'POST /api/push/devices') {
    const body = await readJson(req);
    const device = {
      id: 'e0000000-0000-4000-8000-000000000001', platform: body.platform, appVersion: body.appVersion ?? '',
      locale: body.locale ?? '', previews: body.previews ?? false, features: Array.isArray(body.features) ? body.features : [],
    };
    pushDevices = [device];
    return send(res, 200, { device });
  }
  if (route === 'GET /api/push/config') return send(res, 200, { vapidPublicKey: null, relayUrl: null });
  if (route === 'GET /api/auth/preferences') return send(res, 200, { eventReminderMinutes: 60, ...prefs });
  if (route === 'PATCH /api/auth/preferences') {
    const patch = await readJson(req);
    const hours = patch.workingHours;
    if (
      hours !== undefined &&
      !(Number.isInteger(hours?.start) && Number.isInteger(hours?.end) && hours.start >= 0 && hours.start < hours.end && hours.end <= 24)
    ) {
      return send(res, 400, { error: 'workingHours: whole hours, 0 <= start < end <= 24' });
    }
    if (patch.groupByConversation !== undefined && typeof patch.groupByConversation !== 'boolean') {
      return send(res, 400, { error: 'groupByConversation must be a boolean' });
    }
    const reminder = patch.eventReminderMinutes;
    if (reminder !== undefined && ![0, 5, 10, 15, 30, 60, 120, 1440].includes(reminder)) {
      return send(res, 400, { error: 'eventReminderMinutes: one of 0, 5, 10, 15, 30, 60, 120, 1440' });
    }
    Object.assign(prefs, patch);
    return send(res, 200, { ok: true });
  }
  if (route === 'POST /api/auth/unlock') {
    const { pin } = await readJson(req);
    if (pin === LOCK_PIN) {
      unlockFailures = 0;
      return send(res, 200, { ok: true });
    }
    unlockFailures += 1;
    if (unlockFailures >= 5) {
      if (bearer) tokens.delete(bearer);
      return send(res, 401, { error: 'Too many attempts', signedOut: true });
    }
    return send(res, 401, { error: 'Incorrect PIN' });
  }
  if (route === `POST /api/auth/qr/logins/${LOGIN_REQUEST}/scan`) {
    return send(res, 200, {
      id: LOGIN_REQUEST,
      status: 'scanned',
      createdAt: new Date(Date.now() - 12_000).toISOString(),
      expiresAt: later(108),
      pinRequired: true,
      requester: {
        ip: '198.51.100.7',
        location: { city: 'Lausanne', country: 'Suisse' },
        browser: 'Firefox 140',
        os: 'Linux',
        userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0',
        sameNetwork: false,
      },
    });
  }
  if (route === `POST /api/auth/qr/logins/${LOGIN_REQUEST}/approve`) {
    const { pin } = await readJson(req);
    if (pin === undefined)
      return send(res, 403, { error: 'Enter your lock PIN to approve', code: 'pin_required' });
    if (pin !== LOCK_PIN) return send(res, 403, { error: 'Incorrect PIN', code: 'wrong_pin' });
    return send(res, 200, { ok: true });
  }
  if (route === `POST /api/auth/qr/logins/${LOGIN_REQUEST}/deny`) return send(res, 200, { ok: true });
  if (route === 'GET /api/auth/me') {
    return send(res, 200, {
      user: { ...user, hasPassword: true, hasLockPin: true, lockPinLength: 4, locked: false },
    });
  }
  if (route === 'POST /api/auth/logout') return send(res, 200, { ok: true, endSessionUrl: null }, 'ended');
  if (route === 'GET /api/accounts') return send(res, 200, accounts);
  const accountUpdate = /^PUT \/api\/accounts\/([^/]+)$/.exec(route);
  if (accountUpdate) {
    const account = accounts.find((a) => a.id === accountUpdate[1]);
    if (!account) return send(res, 404, { error: 'Account not found' });
    const { notifications_muted } = await readJson(req);
    if (typeof notifications_muted === 'boolean') account.notifications_muted = notifications_muted;
    return send(res, 200, account);
  }
  const folderList = /^GET \/api\/accounts\/([^/]+)\/folders$/.exec(route);
  if (folderList) return send(res, 200, folders[folderList[1]] ?? []);
  if (route === 'GET /api/mail/messages') {
    const key = `${url.searchParams.get('accountId')}/${url.searchParams.get('folder')}`;
    if (url.searchParams.get('threaded') === 'true') return send(res, 200, threaded(messages[key], url.searchParams));
    const flat = page(messages[key], url.searchParams);
    return send(res, 200, { ...flat, messages: flat.messages.map(wire) });
  }
  if (route === 'GET /api/mail/thread') {
    const id = url.searchParams.get('id');
    const found = Object.values(messages)
      .flatMap((list) => list.messages)
      .filter((m) => threadKey(m) === id)
      .sort((a, b) => Date.parse(a.date) - Date.parse(b.date))
      .map((m) => ({ ...wire(m), thread_id: m._thread ?? null, unsubscribed_at: null, is_draft: false, in_trash: false }));
    return send(res, 200, { messages: found });
  }
  if (route === 'POST /api/mail/threads/archive' || route === 'POST /api/mail/threads/trash') {
    // Every mail of the conversation in that folder goes, as the server does.
    const { threads = [] } = await readJson(req);
    const answers = threads.map(({ threadId, folder, accountId }) => {
      const ids = Object.values(messages)
        .flatMap((list) => list.messages)
        .filter((m) => threadKey(m) === threadId && m.folder === folder && (!accountId || m.account_id === accountId))
        .map((m) => m.id);
      takeOut(ids);
      return { threadId, folder, accountId: accountId ?? null, ids, moved: ids };
    });
    return send(res, 200, route.endsWith('archive')
      ? { ok: true, threads: answers, noArchiveFolder: [] }
      : { ok: true, threads: answers });
  }
  if (route === 'GET /api/search') {
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const account = url.searchParams.get('accountId');
    const found = Object.values(messages)
      .flatMap((list) => list.messages)
      .filter((m) => q && (!account || m.account_id === account) && m.folder !== 'Trash')
      .filter((m) => `${m.subject} ${m.from_name} ${m.from_email} ${m.snippet}`.toLowerCase().includes(q))
      .map((m) => ({ ...wire(m), thread_id: null }));
    return send(res, 200, { messages: found, query: url.searchParams.get('q') ?? '' });
  }
  if (route === 'POST /api/mail/draft') {
    const { accountId } = await readJson(req);
    if (!accountId) return send(res, 400, { error: 'accountId required' });
    draftUid += 1;
    return send(res, 200, { uid: draftUid, folder: 'Drafts' });
  }
  if (/^DELETE \/api\/mail\/draft\/\d+$/.test(route)) return send(res, 200, { ok: true });
  const one = /^(GET|DELETE) \/api\/mail\/messages\/([0-9a-f-]{36})$/.exec(route);
  if (one) {
    const m = findMessage(one[2]);
    if (!m) return send(res, 404, { error: 'Message not found' });
    if (one[1] === 'DELETE') takeOut([m.id]);
    return send(res, 200, one[1] === 'GET' ? { ...wire(m), thread_id: m._thread ?? null, unsubscribed_at: null } : { ok: true });
  }
  const sub =
    /^(GET|PATCH|POST) \/api\/mail\/messages\/([0-9a-f-]{36})\/(body|read|star|image|attachments\/\d+)$/.exec(
      route,
    );
  if (sub) {
    const m = findMessage(sub[2]);
    if (!m) return send(res, 404, { error: 'Message not found' });
    if (sub[3] === 'body') return send(res, 200, bodyOf(m, url.searchParams.get('remoteImages') === '1'));
    if (sub[3] === 'read') return send(res, 200, { ok: true, is_read: (await readJson(req)).read === true });
    if (sub[3] === 'star')
      return send(res, 200, { ok: true, is_starred: (await readJson(req)).starred === true });
    res.writeHead(200, { 'Content-Type': sub[3] === 'image' ? 'image/png' : 'application/octet-stream' });
    return res.end(sub[3] === 'image' ? PIXEL : Buffer.from('%PDF-1.4\n%mock\n'));
  }
  if (route === 'POST /api/mail/messages/bulk-archive') {
    const ids = (await readJson(req)).ids ?? [];
    takeOut(ids);
    return send(res, 200, { ok: true, archived: ids, noArchiveFolder: [] });
  }
  if (route === 'POST /api/mail/messages/bulk-move') {
    const ids = (await readJson(req)).ids ?? [];
    takeOut(ids);
    return send(res, 200, { ok: true, moved: ids });
  }
  if (route === 'POST /api/mail/sync') return send(res, 200, { ok: true });
  if (route === 'POST /api/mail/send') {
    const { to, undoSeconds } = await readJson(req);
    if (!Array.isArray(to) || to.length === 0)
      return send(res, 400, { error: 'At least one recipient is required' });
    // Held for undoSeconds, as the server does: "Annuler" can still stop it.
    if (undoSeconds > 0) {
      return send(res, 202, {
        ok: true,
        pending: true,
        pendingId: 'held-1',
        sendAt: later(undoSeconds),
        remainingMs: undoSeconds * 1000,
      });
    }
    return send(res, 200, {
      ok: true,
      sentCopySaved: true,
      rejected: [],
      sentFolder: 'Sent',
      messageId: '<sent@example.org>',
    });
  }
  if (route === 'POST /api/mail/send/held-1/cancel') return send(res, 200, { cancelled: true });
  if (route === 'GET /api/calendar/accounts') return send(res, 200, calendar.accounts);
  if (/^POST \/api\/calendar\/accounts\/[^/]+\/sync$/.test(route)) {
    return send(res, 200, { ok: true, account: calendar.accounts[0] });
  }
  if (route === 'GET /api/calendar/calendars') return send(res, 200, calendar.calendars);
  if (route === 'GET /api/calendar/events') return send(res, 200, { events: calendar.events });
  if (route === 'POST /api/calendar/events') {
    // A colour the calendar does not offer is refused, as the server does.
    const { calendarId, color } = await readJson(req);
    const offered = calendar.calendars.find((c) => c.id === calendarId)?.eventColors ?? [];
    if (typeof color === 'string' && !offered.includes(color)) {
      return send(res, 400, { error: 'This colour is not available for this calendar', code: 'color_unavailable' });
    }
    return send(res, 200, { ok: true, eventId: 'new-event' });
  }
  if (route === 'GET /api/calendar/reminder-defaults') return send(res, 200, { defaults: calendar.reminderDefaults });
  if (route === 'GET /api/calendar/reminders/due') {
    const from = Date.parse(url.searchParams.get('from') ?? '');
    const to = Date.parse(url.searchParams.get('to') ?? '');
    const reminders = calendar.due.filter((r) => Date.parse(r.at) >= from && Date.parse(r.at) < to);
    return send(res, 200, { reminders });
  }
  {
    const m = /^(GET|PUT) \/api\/calendar\/events\/([^/]+)\/reminders$/.exec(route);
    if (m) {
      if (m[1] === 'PUT') {
        const body = await readJson(req);
        calendar.reminders[m[2]] = body.reminders ?? [];
        return send(res, 200, { ok: true });
      }
      return send(res, 200, { reminders: calendar.reminders[m[2]] ?? [] });
    }
  }
  if (route === 'GET /api/calendar/invitations') {
    return send(res, 200, { invitations: calendar.invitations, answered: [] });
  }
  if (route === 'POST /api/calendar/invitations/reply') {
    const body = await readJson(req);
    const index = calendar.invitations.findIndex((i) => i.uid === body.uid);
    if (index < 0) return send(res, 404, { error: 'This invitation is no longer open', code: 'gone' });
    calendar.invitations.splice(index, 1);
    return send(res, 200, { ok: true, invitesSent: 1 });
  }
  if (route === 'GET /api/tasks/lists') return send(res, 200, { lists: tasks.lists, errors: tasks.errors });
  {
    const m = /^GET \/api\/tasks\/lists\/([^/]+)\/tasks$/.exec(route);
    if (m) {
      const list = tasks.tasks[decodeURIComponent(m[1])];
      return list ? send(res, 200, { tasks: list, invalid: 0 }) : send(res, 404, { error: 'Not found' });
    }
  }
  if (/^POST \/api\/calendar\/events\/[^/]+\/reply$/.test(route))
    return send(res, 200, { ok: true, invitesSent: 1 });
  if (route === 'GET /api/contacts') {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const auto = url.searchParams.get('is_auto');
    const list = contacts.filter(
      (c) =>
        (auto === null || String(c.is_auto) === auto) &&
        (!q ||
          `${c.display_name ?? ''} ${c.first_name ?? ''} ${c.last_name ?? ''} ${c.primary_email ?? ''}`
            .toLowerCase()
            .includes(q)),
    );
    return send(res, 200, { contacts: list, total: list.length });
  }
  if (route === 'POST /api/contacts') {
    const input = await readJson(req);
    const { has_contact_photo, ...base } = contacts[0];
    return send(res, 201, {
      ...base,
      id: 'c0000000-0000-4000-8000-000000000099',
      display_name: input.displayName ?? null,
      primary_email: input.emails?.[0]?.value ?? null,
      emails: input.emails ?? [],
      phones: input.phones ?? [],
      organization: input.organization ?? null,
    });
  }
  if (route === 'PATCH /api/contacts/c0000000-0000-4000-8000-000000000001') {
    const input = await readJson(req);
    const { has_contact_photo, ...base } = contacts[0];
    // A partial update, as the API's: a field that is absent keeps its value.
    const emails = input.emails ?? base.emails;
    return send(res, 200, {
      ...base,
      display_name: input.displayName ?? base.display_name,
      primary_email: emails[0]?.value ?? null,
      emails,
      phones: input.phones ?? base.phones,
      organization: input.organization ?? base.organization,
      is_auto: false,
    });
  }
  if (route === 'DELETE /api/contacts/c0000000-0000-4000-8000-000000000001')
    return send(res, 200, { ok: true });
  if (url.pathname.startsWith('/api/chat/')) {
    if (route === 'GET /api/chat/me')
      return send(res, 200, { org: chat.org, role: chat.org ? 'member' : null, userId: chat.people[0].id });
    const closed = () => send(res, 404, { error: 'Not found', code: 'chat_not_found' });
    if (!chat.org) return closed();
    if (route === 'GET /api/chat/members') return send(res, 200, { members: chat.people });
    if (route === 'GET /api/chat/conversations')
      return send(res, 200, { conversations: chat.conversations.map(chatConversation) });
    if (route === 'POST /api/chat/directs') {
      const { userId } = await readJson(req);
      const person = chat.people.find((p) => p.id === userId);
      if (!person || userId === chat.people[0].id) return send(res, 400, { error: 'Cannot open a conversation with yourself' });
      let c = chat.conversations.find((x) => x.peer?.id === userId);
      if (!c) {
        c = { id: `b1000000-0000-4000-8000-${String(100 + chat.conversations.length).padStart(12, '0')}`, kind: 'direct', name: person.displayName ?? person.username, peer: person, lastReadSeq: '0' };
        chat.conversations.push(c);
      }
      return send(res, 200, { conversation: chatConversation(c) });
    }
    const thread = /^(GET|POST) \/api\/chat\/conversations\/([^/]+)\/(messages|read)$/.exec(route);
    if (thread) {
      const c = chat.conversations.find((x) => x.id === thread[2]);
      if (!c) return closed();
      if (thread[3] === 'read') {
        const { seq } = await readJson(req);
        c.lastReadSeq = String(Math.max(Number(c.lastReadSeq), Number(seq)));
        return send(res, 200, { ok: true });
      }
      if (thread[1] === 'POST') {
        const { text } = await readJson(req);
        if (typeof text !== 'string' || !text.trim()) return send(res, 400, { error: 'Invalid body: text: Message is empty' });
        chat.seq += 1;
        const message = {
          id: `d1000000-0000-4000-8000-${String(chat.seq).padStart(12, '0')}`, seq: String(chat.seq), conversationId: c.id,
          authorId: chat.people[0].id, authorName: 'Alex Martin', webhookId: null, webhook: false, text: text.trimEnd(), card: null,
          mentions: [], createdAt: new Date().toISOString(),
        };
        chat.messages.push(message);
        c.lastReadSeq = message.seq;
        return send(res, 201, { message });
      }
      const before = url.searchParams.get('before');
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const all = chat.messages.filter((m) => m.conversationId === c.id && (before === null || Number(m.seq) < Number(before)));
      return send(res, 200, { messages: all.slice(-limit), hasMore: all.length > limit });
    }
    return send(res, 404, { error: 'Not found' });
  }
  if (route === 'GET /api/auth/sessions') return send(res, 200, sessions);
  if (route === 'GET /api/pgp/kdf') return send(res, 200, { salt: pgp.salt });
  if (route === 'GET /api/pgp/keys') return send(res, 200, { keys: ownKeys });
  if (route === 'GET /api/pgp/keyring') return send(res, 200, { keys: keyring });
  if (route === 'POST /api/pgp/keyring') {
    // The server reads the key; here, a known test key is recognized by its armor.
    const { armored = '' } = await readJson(req);
    const known = pgp.importable.find((k) => testdata(k.file).toString('utf8').trim() === armored.trim());
    if (!known) return send(res, 400, { error: 'Not an OpenPGP public key', code: 'invalid_key' });
    const { file, ...row } = known;
    const added = { ...row, armored };
    keyring = [...keyring.filter((k) => k.fingerprint !== row.fingerprint), added];
    return send(res, 201, { added: [added] });
  }
  const ring = /^(PATCH|DELETE) \/api\/pgp\/keyring\/([0-9a-fA-F]+)$/.exec(route);
  if (ring) {
    const fingerprint = ring[2].toLowerCase();
    if (!keyring.some((k) => k.fingerprint === fingerprint)) return send(res, 404, { error: 'Not found' });
    if (ring[1] === 'DELETE') keyring = keyring.filter((k) => k.fingerprint !== fingerprint);
    else {
      const { verified } = await readJson(req);
      keyring = keyring.map((k) =>
        k.fingerprint === fingerprint ? { ...k, verified: verified === true } : k,
      );
    }
    return send(res, 200, { ok: true });
  }
  if (route === 'POST /api/pgp/lookup') {
    const { emails = [] } = await readJson(req);
    const results = {};
    for (const email of emails) {
      const address = String(email).toLowerCase();
      const keys = keyring
        .filter((k) => k.email === address)
        .map(({ fingerprint, armored, source, verified }) => ({ fingerprint, armored, source, verified }));
      results[address] = { source: keys.length ? 'keyring' : null, keys };
    }
    return send(res, 200, { results });
  }
  const raw = /^GET \/api\/mail\/messages\/([0-9a-f-]{36})\/raw\.eml$/.exec(route);
  if (raw) {
    const file = pgp.raw[raw[1]];
    if (!file) return send(res, 404, { error: 'Message not found' });
    res.writeHead(200, { 'Content-Type': 'message/rfc822' });
    return res.end(testdata(file));
  }
  send(res, 404, { error: 'Not found' });
}).listen(Number(process.env.PORT ?? 8787), () => console.log('mock API ready'));
