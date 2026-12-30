// The trust boundary between the routes and the engine (specs/invariants.md, INV-24): MailEngine, the SMTP
// side and the CalDAV client act on whatever account or message they are handed, so every route resolves the
// ids of a request from rows filtered on the session's user before anything reaches them.
//
// One case per route that takes an id: Ann (signed in) sends the id of something Bob owns. The answer is the
// route's "not found" (or what its spec gives for an id that is not yours), checked against the contract, and
// nothing reached the engine, SMTP, CalDAV or the rules runner. The same request from Bob is the control: it
// must not be that answer, so a 404 that comes from a malformed request does not count as a pass.
//
// The last test lists every registered route that takes an id (path parameter, or an `...Id`/`ids` field of
// its query or body): each one is either in CASES or in EXEMPT with the reason. A new route fails it until
// it is added to one of them.
import { randomUUID } from 'node:crypto';
import { type RouteContract, v11EmptyRoutes } from '@plimail/contract';
import { createLogger, encrypt } from '@plimail/core';
import { Hono } from 'hono';
import { generateKey } from 'openpgp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAccountStore } from '../accounts/pgStore.ts';
import { aiConfigFromEnv } from '../ai/config.ts';
import { type FakeProvider, sendJson, startFakeProvider } from '../ai/fakeProvider.ts';
import { createAiServices } from '../ai/services.ts';
import { fakeCaldav } from '../calendar/fakeCaldav.ts';
import { upsertEvent } from '../calendar/store.ts';
import { ics } from '../calendar/testKit.ts';
import { FAKE_KEY, FAKE_SECRET, FakeLiveKit } from '../chat/fakeLiveKit.ts';
import { createRooms } from '../chat/rooms.ts';
import { PgpKeyStore } from '../pgp/store.ts';
import { createApi } from '../route.ts';
import type { RulesRunner } from '../rules/runner.ts';
import { engineMailbox } from '../send/engineMailbox.ts';
import { PgSendStore } from '../send/pgStore.ts';
import { createSendServices } from '../send/sending.ts';
import { accountsOf, sendStore } from '../send/store.ts';
import { sanitizeSignatureHtml } from '../signatureHtml.ts';
import { PgSignatureStore } from '../signatureStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
  testAccountsDeps,
} from '../testing.ts';
import { sessionHandle } from './authSessions.ts';
import { routeModules } from './index.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
const enc = (s: string) => new TextEncoder().encode(s);

let t: TestDb;
let n = 0;
/** The AI provider (an operator Ollama on a local server): a request reaching it counts as reached. */
let aiProvider: FakeProvider;
/** A LiveKit that enforces what it is given: the voice routes of the bots are on, so their ids are looked at. */
let livekit: FakeLiveKit;

beforeAll(async () => {
  t = await createTestDb();
  livekit = new FakeLiveKit();
  await livekit.start();
  aiProvider = await startFakeProvider();
  aiProvider.handler = (_req, res) => sendJson(res, 200, { message: { content: 'summary' }, done: true });
});
afterAll(async () => {
  await aiProvider?.close();
  await livekit?.close();
  await t?.close();
});

type Row = Record<string, unknown>;

/** Key material per fixture name, made once: a key per user is what the keys routes are scoped by. */
const pgpKeys = new Map<
  string,
  Promise<{ own: { privateKey: string }; ring: { publicKey: string; fingerprint: string } }>
>();
function pgpMaterial(name: string) {
  let made = pgpKeys.get(name);
  if (!made) {
    const make = async (email: string) => {
      const { privateKey, publicKey } = await generateKey({
        type: 'ecc',
        curve: 'curve25519Legacy',
        userIDs: [{ email }],
        passphrase: 'owner passphrase',
        format: 'armored',
      });
      return { privateKey, publicKey };
    };
    made = (async () => {
      const own = await make(`own-${name}@example.org`);
      const ring = await make(`ring-${name}@example.org`);
      const { readKey } = await import('openpgp');
      const fingerprint = (await readKey({ armoredKey: ring.publicKey })).getFingerprint().toLowerCase();
      return { own, ring: { publicKey: ring.publicKey, fingerprint } };
    })();
    pgpKeys.set(name, made);
  }
  return made;
}
const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function insert(table: string, row: Row): Promise<string> {
  const cols = Object.keys(row);
  const [r] = await q(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(row),
  );
  return r?.id as string;
}

/** What one user owns: a mail account with its folders and messages, a calendar, a contact, a rule... */
type Owned = {
  userId: string;
  cookie: string;
  /** Address of the mail account. */
  email: string;
  accountId: string;
  messageId: string;
  /** Message-ID header of `messageId`. */
  messageRef: string;
  threadKey: string;
  draftUid: number;
  aliasId: string;
  caldavAccountId: string;
  carddavAccountId: string;
  calendarId: string;
  eventId: string;
  eventUid: string;
  /** A share of `calendarId`, addressed to a third person. */
  shareId: string;
  /** A file uploaded for a send (`mailSend.uploadAttachment`). */
  uploadId: string;
  contactId: string;
  contactGroupId: string;
  ruleId: string;
  blockedId: string;
  scheduledId: string;
  signatureId: string;
  signatureImageId: string;
  /** Two of the user's labels (users.preferences.mailLabels). */
  labelId: string;
  otherLabelId: string;
  categorySourceId: string;
  /** One of the user's own OpenPGP keys, its private half (passphrase-protected), and a keyring entry's fingerprint. */
  pgpKeyId: string;
  pgpPrivate: string;
  pgpFingerprint: string;
  /** Public handle of the user's session (auth.sessions). */
  sessionHandle: string;
  /** A device token of the user (auth.listDevices). */
  deviceId: string;
  /** A QR pairing the user's session created (auth.qrPairCreate), still waiting. */
  qrPairingId: string;
  /** A QR sign-in request the user's session scanned (auth.qrLoginScan). */
  qrLoginId: string;
  /** The user is admin of an organisation of their own, with a bot, its token, and its channel. */
  botId: string;
  botToken: string;
  botChannelId: string;
  /** The user's command in the bot channel, and the bot's own message there. */
  commandMessageId: string;
  botMessageId: string;
  /** The user's message in a discussion channel of the organisation. */
  teamMessageId: string;
  teamId: string;
  /** A link preview of `teamMessageId`. */
  previewId: string;
};

type World = {
  deps: TestDeps;
  app: Hono;
  ann: Owned;
  bob: Owned;
  dav: ReturnType<typeof fakeCaldav>;
  runner: RulesRunner & { calls: unknown[] };
};

/** A fresh app on the shared database, the fake engine, a fake CalDAV server and a recording rules runner. */
async function world(): Promise<World> {
  const deps = createTestDeps({
    livekit: {
      url: livekit.origin,
      publicUrl: 'wss://rtc.example.test',
      apiKey: FAKE_KEY,
      apiSecret: FAKE_SECRET,
    },
  });
  deps.db = t.db;
  deps.rooms = createRooms({
    db: t.db,
    hub: deps.hub,
    log: deps.log,
    config: {
      url: livekit.origin,
      publicUrl: 'wss://rtc.example.test',
      apiKey: FAKE_KEY,
      apiSecret: FAKE_SECRET,
    },
  });
  const accounts = new PgAccountStore(t.db);
  deps.mailAccounts = { ...testAccountsDeps(), store: accounts } as never;
  const store = sendStore(accountsOf(accounts), new PgSendStore(t.db));
  deps.send = createSendServices({
    store,
    mailbox: engineMailbox(deps.engine),
    smtp: deps.smtp.connect,
    key: TEST_ENCRYPTION_KEY,
    push: () => {},
    log: deps.log,
    db: t.db,
    later: () => {},
  });
  const calls: unknown[] = [];
  const runner: World['runner'] = {
    calls,
    async applyToInbox(accountId, rowIds) {
      calls.push(['applyToInbox', accountId, rowIds]);
      return { remaining: [...rowIds], skipped: [] };
    },
    plan(message) {
      calls.push(['plan', message]);
      return { actions: [], matched: [], category: null } as never;
    },
    isUnsafePattern: () => false,
  };
  deps.rules = runner;
  deps.signatures = new PgSignatureStore(t.db, sanitizeSignatureHtml) as never;
  deps.log = createLogger({ logLevel: process.env.OWN_LOG ? 'error' : 'silent' });
  const dav = fakeCaldav({ home: `/cal/${++n}/` });
  deps.calendar.dav.handler = dav.handler;
  deps.hub.send = () => {};
  deps.ai = createAiServices(
    aiConfigFromEnv({ AI_PROVIDERS: 'ollama', AI_OLLAMA_URL: aiProvider.origin, AI_OLLAMA_MODEL: 'm' }),
  );
  const { app } = createTestApp(deps);
  const ann = await owner(deps, app as never, dav, 'ann');
  const bob = await owner(deps, app as never, dav, 'bob');
  return { deps, app: app as never, ann, bob, dav, runner };
}

async function owner(deps: TestDeps, app: Hono, dav: ReturnType<typeof fakeCaldav>, name: string) {
  const tag = `${name}-${++n}-${randomUUID().slice(0, 8)}`;
  const userId = await insert('users', { username: tag, password_hash: 'x' });
  deps.users.add(userId);
  await q("INSERT INTO user_ai_settings (user_id, enabled, provider) VALUES ($1, true, 'ollama')", [userId]);
  const sessionId = `sess-${tag}`;
  // A recent re-authentication: auth.qrPairCreate (a device token outlives the session) asks for one.
  const cookie = await loginCookie(deps, { userId, reauthAt: Date.now() }, sessionId);
  const as = (method: string, path: string, body?: unknown) => call(app, cookie, method, path, body);
  const email = `${tag}@example.org`;
  const accountId = await insert('email_accounts', {
    user_id: userId,
    name,
    email_address: email,
    imap_host: 'imap.example.org',
    imap_port: 993,
    smtp_host: 'smtp.example.org',
    smtp_port: 465,
    auth_user: email,
    auth_pass: encrypt('pw', TEST_ENCRYPTION_KEY),
    // so the owner's own recategorize is accepted (the control)
    categorization_enabled: true,
  });
  for (const [path, specialUse] of [
    ['INBOX', null],
    ['Drafts', '\\Drafts'],
    ['Trash', '\\Trash'],
    ['Junk', '\\Junk'],
    ['Archive', '\\Archive'],
    ['Projects', null],
  ] as const) {
    await q(
      'INSERT INTO folders (account_id, name, path, delimiter, special_use) VALUES ($1, $2, $2, $3, $4)',
      [accountId, path, '/', specialUse],
    );
    deps.engine.addFolder(accountId, path);
  }
  const messageRef = `m-${tag}@example.org`;
  const threadKey = `t-${tag}`;
  const uid = deps.engine.seed(accountId, 'INBOX', {
    messageId: messageRef,
    body: { html: '<p>hi</p>', text: 'hi', attachments: [] },
    raw: enc(
      `Message-ID: <${messageRef}>\r\nSubject: hi\r\nDisposition-Notification-To: x@example.org\r\n\r\nhi`,
    ),
    parts: { '2': { content: enc('file'), contentType: 'text/plain', filename: 'a.txt' } },
    headers: `Message-ID: <${messageRef}>\r\nDisposition-Notification-To: x@example.org\r\nList-Unsubscribe: <https://example.org/u>`,
  });
  const messageId = await insert('messages', {
    account_id: accountId,
    folder: 'INBOX',
    uid,
    message_id: messageRef,
    thread_id: threadKey,
    subject: 'hi',
    from_name: 'Zoe',
    from_email: 'zoe@example.org',
    to_addresses: JSON.stringify([{ name: name, email }]),
    date: new Date(),
    is_read: false,
    has_attachments: true,
    attachments: JSON.stringify([{ part: '2', filename: 'a.txt', type: 'text/plain', size: 4 }]),
    body_html: '<p>hi <img src="https://example.org/i.png"></p>',
    body_text: 'hi',
  });
  const draftRef = `d-${tag}@example.org`;
  const draftUid = deps.engine.seed(accountId, 'Drafts', { messageId: draftRef, flags: ['\\Draft'] });
  await insert('messages', {
    account_id: accountId,
    folder: 'Drafts',
    uid: draftUid,
    message_id: draftRef,
    in_reply_to: messageRef,
    subject: 'Re: hi',
    date: new Date(),
  });

  const alias = await json(await as('POST', `/api/accounts/${accountId}/aliases`, { name: 'Al', email }));
  const caldavAccountId = await insert('caldav_accounts', {
    user_id: userId,
    name: 'Cal',
    server_url: `${dav.origin}${dav.home}`,
    username: email,
    password: encrypt('pw', TEST_ENCRYPTION_KEY),
  });
  // A server the guard refuses: the owner's own test of it answers without leaving the process.
  const carddavAccountId = await insert('carddav_accounts', {
    user_id: userId,
    name: 'Books',
    server_url: 'https://127.0.0.1/dav/',
    username: email,
    password: encrypt('pw', TEST_ENCRYPTION_KEY),
  });
  const calUrl = dav.addCalendar(`cal-${tag}`);
  const calendarId = await insert('calendars', {
    account_id: caldavAccountId,
    user_id: userId,
    url: calUrl,
    name: 'Work',
    read_only: false,
  });
  const shareId = await insert('calendar_shares', {
    calendar_id: calendarId,
    email: `carol-${tag}@example.org`,
  });
  const deviceId = await insert('device_tokens', {
    user_id: userId,
    token_hash: `hash-${tag}`,
    name: 'Phone',
    platform: 'ios',
  });
  const uploadId = await insert('mail_attachment_uploads', {
    user_id: userId,
    filename: 'a.png',
    // A picture: `inlineUploads` takes nothing else.
    content_type: 'image/png',
    size: 1,
    data: Buffer.from('x'),
    expires_at: new Date(Date.now() + 3_600_000),
  });
  const eventUid = `e-${tag}`;
  const ical = ics({
    uid: eventUid,
    organizer: 'org@example.org',
    attendees: [{ email }],
  });
  const href = dav.seed(calUrl, `${eventUid}.ics`, ical);
  const etag = dav.events.get(new URL(href).pathname)?.etag ?? null;
  const eventId = await upsertEvent(t.db, { calendarId, userId, href, etag, ical });

  const contact = await json(
    await as('POST', '/api/contacts', { name: 'Carl', emails: [{ value: 'carl@example.org' }] }),
  );
  const contactGroup = await json(await as('POST', '/api/contact-groups', { name: 'Neighbours' }));
  const rule = await json(
    await as('POST', '/api/rules', {
      name: 'r',
      accountId,
      conditions: [{ field: 'from', operator: 'contains', value: 'zoe' }],
      actions: [{ type: 'mark_read' }],
    }),
  );
  const blocked = await json(await as('POST', '/api/block-list', { emailAddress: 'spam@example.org' }));
  const scheduled = await json(
    await as('POST', '/api/mail/scheduled', {
      clientKey: randomUUID(),
      sendAt: new Date(Date.now() + 86_400_000).toISOString(),
      accountId,
      to: ['carl@example.org'],
      subject: 'later',
      body: 'later',
    }),
  );
  const signature = await json(await as('POST', '/api/signatures', { name: 's', content: '<p>s</p>' }));
  const label = await json(await as('POST', '/api/labels', { name: 'l1' }));
  const otherLabel = await json(await as('POST', '/api/labels', { name: 'l2' }));
  const image = await new PgSendStore(t.db).addSignatureImage(userId, {
    contentType: 'image/png',
    data: Buffer.from('png'),
    width: 1,
    height: 1,
  } as never);
  const source = await json(
    await as('POST', '/api/categories/sources', { sourceType: 'manual', value: `${tag}.example.org` }),
  );
  const categorySource = (source as Row)?.source;
  const ids = { alias, contact, rule, blocked, scheduled, signature, image, categorySource };
  for (const [k, v] of Object.entries(ids)) {
    if (!pick(v, 'id') && !pick((v as Row)?.signature, 'id'))
      throw new Error(`fixture ${k} for ${name}: ${JSON.stringify(v)}`);
  }
  const keys = await pgpMaterial(name);
  const pgpStore = new PgpKeyStore(t.db);
  const ownKey = await pgpStore.addOwn(userId, {
    armoredPrivate: keys.own.privateKey,
    accountId,
    protection: 'passphrase',
  });
  await pgpStore.addToKeyring(userId, { armored: keys.ring.publicKey, source: 'manual', email: null });
  const pairing = await json(await as('POST', '/api/auth/qr/pairings'));
  const qrLogin = await json(await as('POST', '/api/auth/qr/logins', { codeChallenge: QR_CHALLENGE }));
  await as('POST', `/api/auth/qr/logins/${pick(qrLogin, 'id')}/scan`);
  // An organisation of their own (they are its admin) with a bot, a command, a message of the bot and a discussion.
  const orgId = await insert('chat_orgs', { name: `org-${tag}` });
  await q("INSERT INTO chat_org_members (org_id, user_id, role) VALUES ($1, $2, 'admin')", [orgId, userId]);
  const made = (await json(
    await as('POST', '/api/chat/bots', { name: `bot-${tag}`.slice(0, 40), prefix: '!' }),
  )) as Row;
  const botToken = made.token as string;
  const botChannelId = made.channelId as string;
  const command = (await json(
    await as('POST', `/api/chat/conversations/${botChannelId}/messages`, { text: '!play x' }),
  )) as Row;
  const botSaid = (await json(
    await app.request('/api/bot/messages', {
      method: 'POST',
      headers: { authorization: `Bearer ${botToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'now playing' }),
    }),
  )) as Row;
  const team = (await json(
    await as('POST', '/api/chat/teams', { name: `team-${tag}`.slice(0, 40), memberIds: [userId] }),
  )) as Row;
  const teamSaid = (await json(
    await as('POST', `/api/chat/conversations/${pick(team.team, 'id')}/messages`, { text: 'hello team' }),
  )) as Row;
  for (const [k, v] of Object.entries({
    botToken,
    botChannelId,
    command: pick(command.message, 'id'),
    botSaid: pick(botSaid.message, 'id'),
    teamSaid: pick(teamSaid.message, 'id'),
  }))
    if (!v) throw new Error(`bot fixture ${k} for ${name}`);
  // As the background reading stores it; the server refuses to read the address of its picture.
  const previewId = await insert('chat_link_previews', {
    message_id: pick(teamSaid.message, 'id'),
    org_id: orgId,
    conversation_id: pick(team.team, 'id'),
    position: 0,
    url: 'https://example.org/',
    site_name: 'Example',
    title: 'A page',
    image_url: 'https://127.0.0.1/a.png',
    image_width: 600,
    image_height: 300,
  });
  deps.engine.calls.length = 0;
  return {
    botId: pick(made.bot, 'id'),
    botToken,
    botChannelId,
    commandMessageId: pick(command.message, 'id'),
    botMessageId: pick(botSaid.message, 'id'),
    teamMessageId: pick(teamSaid.message, 'id'),
    teamId: pick(team.team, 'id'),
    previewId,
    pgpKeyId: ownKey.id,
    pgpPrivate: keys.own.privateKey,
    pgpFingerprint: keys.ring.fingerprint,
    userId,
    cookie,
    email,
    accountId,
    messageId,
    messageRef,
    threadKey,
    draftUid,
    aliasId: pick(alias, 'id'),
    caldavAccountId,
    carddavAccountId,
    calendarId,
    eventId,
    eventUid,
    shareId,
    uploadId,
    contactId: pick(contact, 'id'),
    contactGroupId: pick(contactGroup, 'id'),
    ruleId: pick(rule, 'id'),
    blockedId: pick(blocked, 'id'),
    scheduledId: pick(scheduled, 'id'),
    signatureId: pick(signature, 'id') || pick((signature as Row).signature, 'id'),
    signatureImageId: pick(image, 'id'),
    labelId: pick((label as Row).label, 'id'),
    otherLabelId: pick((otherLabel as Row).label, 'id'),
    categorySourceId: pick(categorySource, 'id'),
    sessionHandle: sessionHandle(sessionId),
    deviceId,
    qrPairingId: pick(pairing, 'id'),
    qrLoginId: pick(qrLogin, 'id'),
  } satisfies Owned;
}

function pick(v: unknown, key: string): string {
  const got = v && typeof v === 'object' ? (v as Row)[key] : undefined;
  return typeof got === 'string' ? got : '';
}

async function json(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function call(app: Hono, cookie: string, method: string, path: string, body?: unknown) {
  return app.request(path, {
    method,
    headers: {
      cookie,
      ...XRW,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

// ── The cases ──

/** `bot`: the request is a bot's, by the bearer token of whoever sends it, no cookie. */
type Req = { method: string; path: string; body?: unknown; bot?: true };

type Case = {
  /** What the other user's id gets. Default: 404 with that error text. */
  status?: number;
  error?: string;
  /** Extra check of the answer, for routes whose spec answers a foreign id with 200. */
  check?: (body: Row, victim: Owned) => void;
  /** The control (the owner's own request) is skipped: the reason. */
  noControl?: string;
  req: (victim: Owned) => Req;
};

const get = (path: string): Req => ({ method: 'GET', path });
const post = (path: string, body: unknown = {}): Req => ({ method: 'POST', path, body });
const put = (path: string, body: unknown = {}): Req => ({ method: 'PUT', path, body });
const patch = (path: string, body: unknown = {}): Req => ({ method: 'PATCH', path, body });
const del = (path: string, body?: unknown): Req => ({ method: 'DELETE', path, body });
const asBot = (r: Req): Req => ({ ...r, bot: true });

/** A request sent as `who`: with their session, or with their bot's token when it is a bot request. */
function callAs(app: Hono, who: Owned, r: Req) {
  if (!r.bot) return call(app, who.cookie, r.method, r.path, r.body);
  return app.request(r.path, {
    method: r.method,
    headers: {
      authorization: `Bearer ${who.botToken}`,
      ...(r.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(r.body === undefined ? {} : { body: JSON.stringify(r.body) }),
  });
}

const ACCOUNT = 'Account not found';
/** S256 of a verifier the test never sends, and a verifier that is not its match. */
const QR_CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const QR_OTHER_VERIFIER = 'x'.repeat(43);
const MESSAGE = 'Message not found';
const GROUP = 'Group not found';
const SCHEDULED = 'Scheduled message not found';
const EVENT = 'Event not found';

/** An id list with the victim's message: answered per id, never acted on. */
const bulk = (check: (body: Row, v: Owned) => void): Pick<Case, 'status' | 'check'> => ({
  status: 200,
  check,
});

const sendBody = (v: Owned, extra: Row = {}) => ({
  accountId: v.accountId,
  to: ['carl@example.org'],
  subject: 's',
  body: 'b',
  ...extra,
});

function sieveCases(reqs: Record<string, Case['req']>): Record<string, Case> {
  const noControl = 'the owner would connect to the fixture host over ManageSieve';
  return Object.fromEntries(
    Object.entries(reqs).map(([id, req]) => [id, { error: 'Not found', noControl, req } satisfies Case]),
  );
}

const CASES: Record<string, Case> = {
  // Bots: the sender is the admin of another organisation (and holds a bot of it); every id is of the victim's.
  'chat.updateBot': { req: (v) => patch(`/api/chat/bots/${v.botId}`, { enabled: false }) },
  'chat.renewBotToken': { req: (v) => post(`/api/chat/bots/${v.botId}/token`) },
  'chat.deleteBot': { req: (v) => del(`/api/chat/bots/${v.botId}`) },
  // Link previews: the message is in a conversation of the victim's organisation. The owner's own requests get 200,
  // and 502 for the picture (its address is refused), never the 404.
  'chat.removePreview': {
    error: 'Not found',
    req: (v) =>
      del(`/api/chat/conversations/${v.teamId}/messages/${v.teamMessageId}/previews/${v.previewId}`),
  },
  'chat.previewImage': {
    error: 'Not found',
    req: (v) =>
      get(`/api/chat/conversations/${v.teamId}/messages/${v.teamMessageId}/previews/${v.previewId}/image`),
  },
  // A bot edits only its own messages: another organisation's bot message is not found.
  'botApi.editMessage': {
    req: (v) => asBot(patch(`/api/bot/messages/${v.botMessageId}`, { text: 'hijacked' })),
  },
  // A command of another organisation: not found in the bot channel of the sender's bot.
  'botApi.joinVoice': {
    req: (v) => asBot(post('/api/bot/voice/join', { messageId: v.commandMessageId })),
  },
  // Auth
  'auth.revokeDevice': {
    error: 'Device not found',
    req: (v) => del(`/api/auth/devices/${v.deviceId}`),
  },
  'auth.qrPairStatus': {
    error: 'Pairing not found',
    req: (v) => get(`/api/auth/qr/pairings/${v.qrPairingId}`),
  },
  'auth.qrPairApprove': {
    error: 'Pairing not found',
    req: (v) => post(`/api/auth/qr/pairings/${v.qrPairingId}/approve`),
  },
  'auth.qrPairDeny': {
    error: 'Pairing not found',
    req: (v) => post(`/api/auth/qr/pairings/${v.qrPairingId}/deny`),
  },
  'auth.qrLoginPoll': {
    status: 403,
    error: 'Wrong verifier',
    noControl: 'no session owns it: the verifier does (authQr.test.ts), so the owner gets the same answer',
    req: (v) => post(`/api/auth/qr/logins/${v.qrLoginId}/poll`, { codeVerifier: QR_OTHER_VERIFIER }),
  },
  'auth.qrLoginScan': {
    error: 'Sign-in request not found',
    req: (v) => post(`/api/auth/qr/logins/${v.qrLoginId}/scan`),
  },
  'auth.qrLoginApprove': {
    error: 'Sign-in request not found',
    req: (v) => post(`/api/auth/qr/logins/${v.qrLoginId}/approve`),
  },
  'auth.qrLoginDeny': {
    error: 'Sign-in request not found',
    req: (v) => post(`/api/auth/qr/logins/${v.qrLoginId}/deny`),
  },
  'auth.revokeSession': {
    error: 'Session not found',
    req: (v) => del(`/api/auth/sessions/${v.sessionHandle}`),
  },
  // Accounts
  'accounts.reorder': {
    status: 409,
    noControl: 'the owner sends only their ids',
    req: (v) => patch('/api/accounts/order', { ids: [v.accountId] }),
  },
  'accounts.update': { error: ACCOUNT, req: (v) => put(`/api/accounts/${v.accountId}`, { name: 'x' }) },
  'accounts.updateNotificationFolders': {
    error: ACCOUNT,
    req: (v) => put(`/api/accounts/${v.accountId}/notification-folders`, { folders: ['INBOX'] }),
  },
  'accounts.delete': { error: ACCOUNT, req: (v) => del(`/api/accounts/${v.accountId}`) },
  'accounts.reconnect': { error: ACCOUNT, req: (v) => post(`/api/accounts/${v.accountId}/reconnect`) },
  'accounts.reindex': { error: ACCOUNT, req: (v) => post(`/api/accounts/${v.accountId}/reindex`) },
  'accounts.test': { error: ACCOUNT, req: (v) => post('/api/accounts/test', { accountId: v.accountId }) },
  'accounts.setSyncedFolders': {
    error: ACCOUNT,
    req: (v) => put(`/api/accounts/${v.accountId}/synced-folders`, { paths: ['INBOX'] }),
  },
  'accounts.sendVerification': {
    error: ACCOUNT,
    req: (v) => post(`/api/accounts/${v.accountId}/verification`),
  },
  'accounts.confirmVerification': {
    error: ACCOUNT,
    req: (v) => post(`/api/accounts/${v.accountId}/verification/confirm`, { code: '12345678' }),
  },
  'accounts.listAliases': { error: ACCOUNT, req: (v) => get(`/api/accounts/${v.accountId}/aliases`) },
  'accounts.createAlias': {
    error: ACCOUNT,
    req: (v) => post(`/api/accounts/${v.accountId}/aliases`, { name: 'x', email: 'x@example.org' }),
  },
  'accounts.updateAlias': {
    error: 'Alias not found',
    req: (v) =>
      put(`/api/accounts/${v.accountId}/aliases/${v.aliasId}`, { name: 'y', email: 'y@example.org' }),
  },
  'accounts.deleteAlias': {
    error: 'Alias not found',
    req: (v) => del(`/api/accounts/${v.accountId}/aliases/${v.aliasId}`),
  },
  'mail.listFolders': { error: ACCOUNT, req: (v) => get(`/api/accounts/${v.accountId}/folders`) },

  // Mail reads
  'mail.categoryCounts': {
    status: 200,
    // a foreign accountId falls back to the user's unified scope: the user's own INBOX message only
    check: (b) => expect(b).toEqual({ counts: { primary: 1 }, totals: { primary: 1 } }),
    noControl: 'the owner gets the same counts of the same one INBOX message, for their own account',
    req: (v) => get(`/api/mail/category-counts?accountId=${v.accountId}`),
  },
  'mail.listMessages': {
    status: 200,
    check: (b, v) => expect(JSON.stringify(b)).not.toContain(v.messageId),
    req: (v) => get(`/api/mail/messages?accountId=${v.accountId}`),
  },
  'mail.getThreadByPath': {
    status: 200,
    check: (b) => expect(b).toEqual({ messages: [] }),
    req: (v) => get(`/api/mail/thread/${v.threadKey}`),
  },
  'mail.getMessage': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}`) },
  'mail.messageByMessageId': {
    error: MESSAGE,
    // The bare Message-ID: `messageIdForms` accepts it with or without brackets, and the coverage check
    // compares the sent value with the owner's `messageRef` as is.
    req: (v) => get(`/api/mail/messages/by-message-id?messageId=${encodeURIComponent(v.messageRef)}`),
  },
  'mail.resolveMessage': {
    error: MESSAGE,
    req: (v) =>
      get(`/api/mail/resolve-message?ref=${encodeURIComponent(v.messageRef)}&accountId=${v.accountId}`),
  },
  'mail.getBody': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/body`) },
  'mail.renderBody': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/render`) },
  'mail.getHeaders': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/headers`) },
  'mail.getBcc': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/bcc`) },
  'mail.getReactions': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/reactions`) },
  'mail.getImage': {
    status: 404,
    noControl: 'the image would be fetched from a third party',
    req: (v) =>
      get(`/api/mail/messages/${v.messageId}/image?u=${encodeURIComponent('https://example.org/i.png')}`),
  },
  'mail.getInlineImage': {
    status: 404,
    noControl: 'names an image, not a row: mail/inlineImageUrls.test.ts asks for the one of another user',
    req: () => get(`/api/mail/inline/${'a'.repeat(64)}?s=x`),
  },
  'mail.getAttachment': {
    error: MESSAGE,
    req: (v) => get(`/api/mail/messages/${v.messageId}/attachments/2`),
  },
  'mail.getAttachmentThumbnail': {
    error: MESSAGE,
    req: (v) => get(`/api/mail/messages/${v.messageId}/attachments/2/thumbnail`),
  },
  'mail.getAttachmentScan': {
    error: MESSAGE,
    req: (v) => get(`/api/mail/messages/${v.messageId}/attachment-scan`),
  },
  'mail.getAttachmentsZip': {
    error: MESSAGE,
    req: (v) => get(`/api/mail/messages/${v.messageId}/attachments.zip`),
  },
  'mail.getRawMessage': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/raw.eml`) },
  'search.messages': {
    status: 200,
    check: (b, v) => expect(JSON.stringify(b)).not.toContain(v.messageId),
    req: (v) => get(`/api/search?q=hi&accountId=${v.accountId}`),
  },

  // Mail actions
  'mail.setRead': {
    error: MESSAGE,
    req: (v) => patch(`/api/mail/messages/${v.messageId}/read`, { read: true }),
  },
  'mail.setStar': {
    error: MESSAGE,
    req: (v) => patch(`/api/mail/messages/${v.messageId}/star`, { starred: true }),
  },
  'mail.bulkRead': {
    ...bulk((b) => expect(b).toEqual({ ok: true, updated: [] })),
    req: (v) => post('/api/mail/messages/bulk-read', { ids: [v.messageId], read: true }),
  },
  'mail.bulkStar': {
    ...bulk((b) => expect(b).toEqual({ ok: true, updated: [] })),
    req: (v) => post('/api/mail/messages/bulk-star', { ids: [v.messageId], starred: true }),
  },
  'mail.markAllRead': {
    error: ACCOUNT,
    req: (v) => post('/api/mail/mark-all-read', { accountId: v.accountId, folder: 'INBOX' }),
  },
  'mail.deleteMessage': { error: MESSAGE, req: (v) => del(`/api/mail/messages/${v.messageId}`) },
  'mail.bulkDelete': {
    ...bulk((b, v) =>
      expect(b).toMatchObject({ deleted: [], failed: [{ id: v.messageId, reason: 'not_found' }] }),
    ),
    req: (v) => post('/api/mail/messages/bulk-delete', { ids: [v.messageId] }),
  },
  'mail.bulkMove': {
    ...bulk((b) => expect(b).toEqual({ ok: true, moved: [] })),
    req: (v) => post('/api/mail/messages/bulk-move', { ids: [v.messageId], folder: 'Projects' }),
  },
  // A foreign message to one's own account is `not_found` per id (mail/moveToAccount.test.ts).
  'mail.bulkMoveToAccount': {
    error: ACCOUNT,
    req: (v) =>
      post('/api/mail/messages/bulk-move-to-account', {
        ids: [v.messageId],
        accountId: v.accountId,
        folder: 'INBOX',
      }),
  },
  'mail.bulkArchive': {
    ...bulk((b) => expect(b).toMatchObject({ archived: [] })),
    req: (v) => post('/api/mail/messages/bulk-archive', { ids: [v.messageId] }),
  },
  // Another user's thread resolves to no message: 200, nothing found, nothing moved.
  'mail.archiveThreads': {
    ...bulk((b) => expect(b).toMatchObject({ threads: [{ ids: [], moved: [] }], noArchiveFolder: [] })),
    req: (v) =>
      post('/api/mail/threads/archive', {
        threads: [{ threadId: v.threadKey, folder: 'INBOX', accountId: v.accountId }],
      }),
  },
  'mail.trashThreads': {
    ...bulk((b) => expect(b).toMatchObject({ threads: [{ ids: [], moved: [] }] })),
    req: (v) =>
      post('/api/mail/threads/trash', {
        threads: [{ threadId: v.threadKey, folder: 'INBOX', accountId: v.accountId }],
      }),
  },
  'mail.moveThreads': {
    ...bulk((b) => expect(b).toMatchObject({ threads: [{ ids: [], moved: [] }] })),
    req: (v) =>
      post('/api/mail/threads/move', {
        threads: [{ threadId: v.threadKey, folder: 'INBOX', accountId: v.accountId }],
        folder: 'Projects',
      }),
  },
  'mail.copyMessage': {
    error: MESSAGE,
    req: (v) => post(`/api/mail/messages/${v.messageId}/copy`, { folder: 'Projects' }),
  },
  'mail.markSpam': { error: MESSAGE, req: (v) => post(`/api/mail/messages/${v.messageId}/spam`) },
  'mail.markHam': {
    error: MESSAGE,
    noControl: 'the message is not in Junk',
    req: (v) => post(`/api/mail/messages/${v.messageId}/ham`),
  },
  'mail.snooze': {
    error: MESSAGE,
    req: (v) =>
      post(`/api/mail/messages/${v.messageId}/snooze`, {
        until: new Date(Date.now() + 3_600_000).toISOString(),
      }),
  },
  'mail.changeSnooze': {
    error: MESSAGE,
    noControl: 'the message is not snoozed',
    req: (v) =>
      patch(`/api/mail/messages/${v.messageId}/snooze`, {
        until: new Date(Date.now() + 3_600_000).toISOString(),
      }),
  },
  'mail.unsnooze': {
    error: MESSAGE,
    noControl: 'the message is not snoozed',
    req: (v) => post(`/api/mail/messages/${v.messageId}/unsnooze`),
  },
  'mail.createFolder': {
    error: ACCOUNT,
    req: (v) => post('/api/mail/folders', { accountId: v.accountId, name: 'New' }),
  },
  'mail.deleteFolder': {
    error: ACCOUNT,
    req: (v) => post('/api/mail/folders/delete', { accountId: v.accountId, path: 'Projects' }),
  },
  'mail.renameFolder': {
    error: ACCOUNT,
    req: (v) =>
      post('/api/mail/folders/rename', { accountId: v.accountId, oldPath: 'Projects', newName: 'P2' }),
  },
  'mail.moveFolder': {
    error: ACCOUNT,
    req: (v) =>
      post('/api/mail/folders/move', { accountId: v.accountId, path: 'Projects/2026', parentPath: null }),
  },
  'mail.emptyFolder': {
    error: ACCOUNT,
    req: (v) => post('/api/mail/folders/empty', { accountId: v.accountId, path: 'Trash' }),
  },
  'mail.setCategory': {
    error: MESSAGE,
    req: (v) => patch(`/api/mail/messages/${v.messageId}/category`, { category: 'social' }),
  },
  'mail.pinMessage': {
    error: MESSAGE,
    req: (v) => patch(`/api/mail/messages/${v.messageId}/pin`, { pinned: true }),
  },
  'mail.muteThread': {
    error: 'Thread not found',
    req: (v) => patch(`/api/mail/threads/${v.threadKey}/mute`, { muted: true }),
  },
  'mail.unsubscribe': {
    error: MESSAGE,
    noControl: 'the owner would reach a third party',
    req: (v) => post(`/api/mail/messages/${v.messageId}/unsubscribe`),
  },
  'mail.unsubscribeDone': {
    error: MESSAGE,
    req: (v) => post(`/api/mail/messages/${v.messageId}/unsubscribe/done`),
  },
  'mail.newsletterMessages': {
    error: ACCOUNT,
    req: (v) =>
      get(`/api/mail/newsletters/messages?accountId=${v.accountId}&address=a%40example.org&to=trash`),
  },
  'mail.syncNow': { error: ACCOUNT, req: (v) => post('/api/mail/sync', { accountId: v.accountId }) },
  'sync.now': {
    error: ACCOUNT,
    req: (v) => post('/api/sync/now', { kind: 'mail', accountId: v.accountId }),
  },
  'mail.syncFolders': {
    error: ACCOUNT,
    req: (v) => post('/api/mail/sync-folders', { accountId: v.accountId }),
  },
  'mail.syncFolder': {
    error: ACCOUNT,
    req: (v) => post('/api/mail/sync-folder', { accountId: v.accountId, folder: 'INBOX' }),
  },

  // Sending, drafts, receipts
  'mailSend.send': {
    error: ACCOUNT,
    req: (v) => post('/api/mail/send', sendBody(v)),
  },
  'mailSend.sendReaction': {
    error: MESSAGE,
    req: (v) => post('/api/mail/send/reaction', { messageId: v.messageId, emoji: '👍' }),
  },
  'mailSend.getReadReceipt': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/receipt`) },
  'mailSend.answerReadReceipt': {
    error: MESSAGE,
    req: (v) => post(`/api/mail/messages/${v.messageId}/receipt`, { action: 'ignore' }),
  },
  'mailSend.replyDraftIndicators': {
    status: 200,
    check: (b) => expect(b).toEqual({ indicators: {} }),
    req: (v) => post('/api/mail/reply-drafts/indicators', { ids: [v.messageId] }),
  },
  'mailSend.getQuote': {
    error: MESSAGE,
    req: (v) => get(`/api/mail/messages/${v.messageId}/quote`),
  },
  'mailSend.getReplyDraft': {
    error: MESSAGE,
    req: (v) => get(`/api/mail/messages/${v.messageId}/reply-draft?open=true`),
  },
  'mailSend.saveDraft': { error: ACCOUNT, req: (v) => post('/api/mail/draft', sendBody(v)) },
  'mailSend.deleteDraft': {
    error: ACCOUNT,
    req: (v) => del(`/api/mail/draft/${v.draftUid}?accountId=${v.accountId}&folder=Drafts`),
  },
  'mailSend.createScheduled': {
    error: ACCOUNT,
    req: (v) =>
      post(
        '/api/mail/scheduled',
        sendBody(v, { clientKey: randomUUID(), sendAt: new Date(Date.now() + 86_400_000).toISOString() }),
      ),
  },
  'mailSend.countScheduled': {
    error: ACCOUNT,
    req: (v) => get(`/api/mail/scheduled/count?accountId=${v.accountId}`),
  },
  'mailSend.getScheduled': { error: SCHEDULED, req: (v) => get(`/api/mail/scheduled/${v.scheduledId}`) },
  // Mail transfer: another user's account is not found, before any folder, message or byte is read
  'mailTransfer.export': {
    error: ACCOUNT,
    req: (v) => get(`/api/mail-transfer/export?accountId=${v.accountId}&folder=INBOX`),
  },
  'mailTransfer.check': {
    error: ACCOUNT,
    req: (v) =>
      post('/api/mail-transfer/check', {
        accountId: v.accountId,
        folder: 'INBOX',
        messageIds: [v.messageRef],
      }),
  },
  'mailTransfer.import': {
    error: ACCOUNT,
    req: (v) =>
      post('/api/mail-transfer/import', {
        accountId: v.accountId,
        folder: 'INBOX',
        messages: [
          { raw: Buffer.from('Subject: x\r\nMessage-ID: <t@x>\r\n\r\nbody\r\n').toString('base64') },
        ],
      }),
  },
  'mailSend.getScheduledAttachment': {
    status: 404,
    noControl: 'the scheduled message has no attachment',
    req: (v) => get(`/api/mail/scheduled/${v.scheduledId}/attachments/0`),
  },
  'mailSend.holdScheduled': {
    error: SCHEDULED,
    req: (v) => post(`/api/mail/scheduled/${v.scheduledId}/hold`),
  },
  'mailSend.releaseScheduled': {
    error: SCHEDULED,
    noControl: 'needs the edit token of a hold',
    req: (v) => post(`/api/mail/scheduled/${v.scheduledId}/release`, { editToken: randomUUID() }),
  },
  'mailSend.updateScheduled': {
    error: SCHEDULED,
    noControl: 'needs the edit token of a hold',
    req: (v) =>
      put(`/api/mail/scheduled/${v.scheduledId}`, sendBody(v, { editToken: randomUUID(), version: 1 })),
  },
  'mailSend.rescheduleScheduled': {
    error: SCHEDULED,
    req: (v) =>
      patch(`/api/mail/scheduled/${v.scheduledId}`, {
        sendAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      }),
  },
  'mailSend.sendScheduledNow': {
    error: SCHEDULED,
    req: (v) => post(`/api/mail/scheduled/${v.scheduledId}/send-now`),
  },
  'mailSend.undoScheduledSendNow': {
    error: SCHEDULED,
    noControl: 'needs a send-now first',
    req: (v) => post(`/api/mail/scheduled/${v.scheduledId}/send-now/undo`, { undoToken: randomUUID() }),
  },
  'mailSend.resumeScheduled': {
    error: SCHEDULED,
    noControl: 'the scheduled message is not paused',
    req: (v) => post(`/api/mail/scheduled/${v.scheduledId}/resume`),
  },
  'mailSend.sendScheduledAnyway': {
    error: SCHEDULED,
    noControl: 'the scheduled message is not waiting for a decision',
    req: (v) => post(`/api/mail/scheduled/${v.scheduledId}/send-anyway`),
  },
  'mailSend.markScheduledSent': {
    error: SCHEDULED,
    noControl: 'the scheduled message is not waiting for a decision',
    req: (v) => post(`/api/mail/scheduled/${v.scheduledId}/mark-sent`),
  },
  'mailSend.cancelScheduled': {
    error: SCHEDULED,
    req: (v) => post(`/api/mail/scheduled/${v.scheduledId}/cancel`),
  },
  'mailSend.restoreScheduled': {
    error: SCHEDULED,
    noControl: 'the scheduled message is not cancelled',
    req: (v) => post(`/api/mail/scheduled/${v.scheduledId}/restore`),
  },
  'mailSend.deleteScheduled': { error: SCHEDULED, req: (v) => del(`/api/mail/scheduled/${v.scheduledId}`) },
  'mailSend.getSignatureImage': {
    status: 404,
    req: (v) => get(`/api/signature-images/${v.signatureImageId}`),
  },

  // DAV discovery and the address book created from a mail account
  'dav.discover': {
    error: 'Not found',
    noControl: 'the owner would reach the DAV servers of their address',
    req: (v) => post('/api/dav-discovery', { accountId: v.accountId }),
  },
  'addressBooks.addAccount': {
    error: 'Not found',
    noControl: 'the owner would reach a CardDAV server',
    req: (v) =>
      post('/api/address-books/accounts', {
        serverUrl: 'https://imap.example.org/dav/',
        mailAccountId: v.accountId,
      }),
  },
  'addressBooks.testAccount': {
    error: 'Not found',
    req: (v) => post(`/api/address-books/accounts/${v.carddavAccountId}/test`),
  },

  // Calendar
  'calendar.addAccountFromMail': {
    error: 'Not found',
    noControl: 'the owner would reach the CalDAV discovery of their address',
    req: (v) => post('/api/calendar/accounts/from-mail', { accountId: v.accountId }),
  },
  'calendar.addAccount': {
    error: 'Not found',
    noControl: 'the owner would reach a CalDAV server',
    req: (v) =>
      post('/api/calendar/accounts', {
        name: 'x',
        serverUrl: 'https://imap.example.org/dav/',
        username: 'x',
        mailAccountId: v.accountId,
      }),
  },
  'calendar.updateAccount': {
    error: 'Not found',
    req: (v) => patch(`/api/calendar/accounts/${v.caldavAccountId}`, { name: 'y' }),
  },
  'calendar.syncAccount': {
    error: 'Not found',
    req: (v) => post(`/api/calendar/accounts/${v.caldavAccountId}/sync`),
  },
  'calendar.testAccount': {
    error: 'Not found',
    req: (v) => post(`/api/calendar/accounts/${v.caldavAccountId}/test`),
  },
  'calendar.removeAccount': {
    error: 'Not found',
    req: (v) => del(`/api/calendar/accounts/${v.caldavAccountId}`),
  },
  'calendar.updateCalendar': {
    error: 'Not found',
    req: (v) => patch(`/api/calendar/calendars/${v.calendarId}`, { color: '#112233' }),
  },
  'calendar.createCalendar': {
    error: 'Not found',
    noControl: 'the owner would reach a CalDAV server',
    req: (v) => post('/api/calendar/calendars', { accountId: v.caldavAccountId, name: 'x' }),
  },
  'calendar.deleteCalendar': {
    error: 'Not found',
    noControl: 'the owner would reach a CalDAV server',
    req: (v) => del(`/api/calendar/calendars/${v.calendarId}`),
  },
  'calendar.listShares': {
    error: 'Not found',
    req: (v) => get(`/api/calendar/calendars/${v.calendarId}/shares`),
  },
  'calendar.addShare': {
    error: 'Not found',
    req: (v) =>
      post(`/api/calendar/calendars/${v.calendarId}/shares`, {
        email: 'dave@example.org',
        permission: 'read',
      }),
  },
  'calendar.updateShare': {
    error: 'Not found',
    req: (v) => patch(`/api/calendar/calendars/${v.calendarId}/shares/${v.shareId}`, { permission: 'read' }),
  },
  'calendar.removeShare': {
    error: 'Not found',
    req: (v) => del(`/api/calendar/calendars/${v.calendarId}/shares/${v.shareId}`),
  },
  'calendar.createPublicLink': {
    error: 'Not found',
    req: (v) => put(`/api/calendar/calendars/${v.calendarId}/public-link`),
  },
  'calendar.revokePublicLink': {
    error: 'Not found',
    req: (v) => del(`/api/calendar/calendars/${v.calendarId}/public-link`),
  },
  // The share is addressed to a third person, so for the owner too it is not "theirs": no control.
  'calendar.answerShare': {
    error: 'Not found',
    noControl: 'the recipient is a third user: accepted and refused in calendarShares.test.ts',
    req: (v) => post(`/api/calendar/shared-with-me/${v.shareId}`, { accept: true }),
  },
  'calendar.leaveShare': {
    error: 'Not found',
    noControl: 'the recipient is a third user: left in calendarShares.test.ts',
    req: (v) => del(`/api/calendar/shared-with-me/${v.shareId}`),
  },
  'calendar.getEventRecurrence': {
    error: 'Event not found',
    req: (v) => get(`/api/calendar/events/${v.eventId}/recurrence`),
  },
  'calendar.setEventRecurrence': {
    error: 'Event not found',
    req: (v) => put(`/api/calendar/events/${v.eventId}/recurrence`, { rule: null }),
  },
  'mailSend.deleteAttachment': {
    error: 'Attachment not found',
    req: (v) => del(`/api/mail/attachments/${v.uploadId}`),
  },
  'calendar.createEvent': {
    error: 'Calendar not found',
    req: (v) =>
      post('/api/calendar/events', {
        calendarId: v.calendarId,
        title: 't',
        start: '2099-03-01T09:00:00Z',
        end: '2099-03-01T10:00:00Z',
      }),
  },
  'calendar.updateEvent': {
    error: EVENT,
    req: (v) => patch(`/api/calendar/events/${v.eventId}`, { title: 'u' }),
  },
  'calendar.deleteEvent': { error: EVENT, req: (v) => del(`/api/calendar/events/${v.eventId}`) },
  'calendar.getEventReminders': {
    error: EVENT,
    req: (v) => get(`/api/calendar/events/${v.eventId}/reminders`),
  },
  'calendar.setEventReminders': {
    error: EVENT,
    req: (v) => put(`/api/calendar/events/${v.eventId}/reminders`, { reminders: [] }),
  },
  'calendar.importIcs': {
    error: 'Calendar not found',
    req: (v) =>
      post(`/api/calendar/calendars/${v.calendarId}/import`, { ics: ics({ uid: 'imp-1' }), dryRun: true }),
  },
  'calendar.exportIcs': {
    error: 'Calendar not found',
    req: (v) => get(`/api/calendar/calendars/${v.calendarId}/export`),
  },
  'calendar.setReminderDefaults': {
    error: 'Calendar not found',
    req: (v) => put(`/api/calendar/calendars/${v.calendarId}/reminder-defaults`, { reminders: [] }),
  },
  'calendar.replyEvent': {
    error: EVENT,
    req: (v) => post(`/api/calendar/events/${v.eventId}/reply`, { status: 'ACCEPTED' }),
  },
  'calendar.getMessageInvitation': {
    error: 'Not found',
    req: (v) => get(`/api/calendar/invitations/by-message/${v.messageId}`),
  },
  'calendar.addInvitation': {
    status: 404,
    noControl: 'an open invitation needs the mail side',
    req: (v) => post('/api/calendar/invitations/add', { uid: v.eventUid, calendarId: v.calendarId }),
  },
  'calendar.replyInvitation': {
    status: 404,
    noControl: 'an open invitation needs the mail side',
    req: (v) => post('/api/calendar/invitations/reply', { uid: v.eventUid, status: 'ACCEPTED' }),
  },

  // Contacts, rules, signatures
  'contacts.get': { error: 'Contact not found', req: (v) => get(`/api/contacts/${v.contactId}`) },
  'contacts.update': {
    error: 'Contact not found',
    req: (v) => patch(`/api/contacts/${v.contactId}`, { name: 'D' }),
  },
  'contacts.delete': { error: 'Contact not found', req: (v) => del(`/api/contacts/${v.contactId}`) },
  'contactGroups.get': { error: GROUP, req: (v) => get(`/api/contact-groups/${v.contactGroupId}`) },
  'contactGroups.rename': {
    error: GROUP,
    req: (v) => patch(`/api/contact-groups/${v.contactGroupId}`, { name: 'Mine now' }),
  },
  'contactGroups.delete': { error: GROUP, req: (v) => del(`/api/contact-groups/${v.contactGroupId}`) },
  'contactGroups.addMembers': {
    error: GROUP,
    req: (v) => post(`/api/contact-groups/${v.contactGroupId}/members`, { contactIds: [v.contactId] }),
  },
  'contactGroups.removeMember': {
    error: GROUP,
    req: (v) => del(`/api/contact-groups/${v.contactGroupId}/members/${v.contactId}`),
  },
  'rules.create': {
    status: 403,
    error: ACCOUNT,
    req: (v) =>
      post('/api/rules', {
        name: 'r',
        accountId: v.accountId,
        conditions: [{ field: 'from', operator: 'contains', value: 'x' }],
        actions: [{ type: 'mark_read' }],
      }),
  },
  'rules.update': {
    error: 'Rule not found',
    req: (v) =>
      put(`/api/rules/${v.ruleId}`, {
        name: 'r2',
        conditions: [{ field: 'from', operator: 'contains', value: 'x' }],
        actions: [{ type: 'mark_read' }],
      }),
  },
  'rules.delete': { error: 'Rule not found', req: (v) => del(`/api/rules/${v.ruleId}`) },
  'rules.reorder': {
    status: 403,
    noControl: 'the owner sends only their ids',
    req: (v) => patch('/api/rules/reorder', { ids: [v.ruleId] }),
  },
  'rules.run': { error: ACCOUNT, req: (v) => post('/api/rules/run', { accountId: v.accountId }) },
  'rules.test': { error: MESSAGE, req: (v) => post('/api/rules/test', { messageId: v.messageId }) },
  'blockList.remove': { error: 'Entry not found', req: (v) => del(`/api/block-list/${v.blockedId}`) },
  'signatures.assign': {
    error: ACCOUNT,
    req: (v) => put('/api/signatures/assignment', { accountId: v.accountId, signatureId: null }),
  },
  'signatures.update': {
    error: 'Signature not found',
    req: (v) => put(`/api/signatures/${v.signatureId}`, { name: 's2', content: '<p>t</p>' }),
  },
  'signatures.delete': { error: 'Signature not found', req: (v) => del(`/api/signatures/${v.signatureId}`) },
  'labels.update': {
    error: 'Label not found',
    req: (v) => patch(`/api/labels/${v.labelId}`, { color: '#000000' }),
  },
  'labels.delete': { error: 'Label not found', req: (v) => del(`/api/labels/${v.labelId}`) },
  'labels.apply': {
    error: 'Label not found',
    req: (v) => post('/api/labels/apply', { ids: [v.messageId], add: [v.labelId], remove: [v.otherLabelId] }),
  },

  // OpenPGP keys and keyring: another user's key, account or fingerprint is simply not found
  'pgp.addKey': {
    error: ACCOUNT,
    req: (v) => post('/api/pgp/keys', { armoredPrivate: v.pgpPrivate, accountId: v.accountId }),
  },
  'pgp.setProtection': {
    error: 'Key not found',
    req: (v) =>
      put('/api/pgp/keys/protection', {
        keys: [{ id: v.pgpKeyId, armoredPrivate: v.pgpPrivate, protection: 'passphrase' }],
      }),
  },
  'pgp.patchKey': {
    error: 'Not found',
    req: (v) => patch(`/api/pgp/keys/${v.pgpKeyId}`, { accountId: v.accountId }),
  },
  'pgp.removeKey': { error: 'Not found', req: (v) => del(`/api/pgp/keys/${v.pgpKeyId}`) },
  'pgp.setVerified': {
    error: 'Not found',
    req: (v) => patch(`/api/pgp/keyring/${v.pgpFingerprint}`, { verified: true }),
  },
  'pgp.removeFromKeyring': { error: 'Not found', req: (v) => del(`/api/pgp/keyring/${v.pgpFingerprint}`) },

  // Categories
  'categories.toggleSource': {
    error: 'Source not found',
    req: (v) => patch(`/api/categories/sources/${v.categorySourceId}`, { enabled: false }),
  },
  'categories.deleteSource': {
    error: 'Source not found',
    req: (v) => del(`/api/categories/sources/${v.categorySourceId}`),
  },
  'categories.refreshSource': {
    error: 'Source not found',
    req: (v) => post(`/api/categories/sources/${v.categorySourceId}/refresh`),
  },
  'categories.recategorize': {
    error: 'Account not found or categorization not enabled',
    req: (v) => post(`/api/categories/recategorize/${v.accountId}`),
  },

  'promotions.setMode': {
    error: ACCOUNT,
    req: (v) => put(`/api/promotions/accounts/${v.accountId}`, { mode: 'off' }),
  },
  'promotions.recent': {
    error: ACCOUNT,
    req: (v) => ({ method: 'GET', path: `/api/promotions/accounts/${v.accountId}/recent` }),
  },
  'promotions.fileRecent': {
    error: ACCOUNT,
    req: (v) => post(`/api/promotions/accounts/${v.accountId}/recent`),
  },
  'promotions.trial': {
    error: ACCOUNT,
    req: (v) => ({ method: 'GET', path: `/api/promotions/accounts/${v.accountId}/trial` }),
  },
  'promotions.putBack': {
    error: ACCOUNT,
    req: (v) => post(`/api/promotions/accounts/${v.accountId}/put-back`),
  },
  'promotions.notPromotion': {
    error: MESSAGE,
    req: (v) => post(`/api/promotions/messages/${v.messageId}/not-promotion`),
  },
  'promotions.undoNotPromotion': {
    error: MESSAGE,
    req: (v) => post(`/api/promotions/messages/${v.messageId}/not-promotion/undo`, { refile: false }),
  },

  // AI assistant: the text of the message and its thread is read only through the user's accounts
  'ai.run': {
    error: MESSAGE,
    req: (v) => post('/api/ai/run', { action: 'summarize', messageId: v.messageId }),
  },
  'ai.chat': {
    error: MESSAGE,
    req: (v) =>
      post('/api/ai/chat', {
        messages: [{ role: 'user', content: 'Shorter?' }],
        context: { draft: { subject: 's', text: 'b', to: [] }, replyTo: { messageId: v.messageId } },
      }),
  },

  'ai.deleteFile': { error: 'File not found', req: (v) => del(`/api/ai/files/${v.uploadId}`) },

  // Out-of-office reply: reading and saving a reply that is off never connect to the mail server
  // (specs/api/autoreply.md).
  'autoreply.get': { error: 'Not found', req: (v) => get(`/api/autoreply/${v.accountId}`) },
  'autoreply.update': {
    error: 'Not found',
    req: (v) =>
      put(`/api/autoreply/${v.accountId}`, {
        enabled: false,
        startDate: null,
        endDate: null,
        timeZone: 'UTC',
        subjectMode: 'custom',
        subject: '',
        bodyText: '',
        intervalDays: 7,
      }),
  },

  // Server filters (Sieve): the owner's own request would open a ManageSieve connection to the fixture's
  // host, so there is no control; the bodies are valid, so the 404 is the account check (specs/api/sieve.md).
  ...sieveCases({
    'sieve.status': (v) => get(`/api/sieve/${v.accountId}`),
    'sieve.getScript': (v) => get(`/api/sieve/${v.accountId}/scripts/plimail`),
    'sieve.check': (v) => post(`/api/sieve/${v.accountId}/check`, { content: 'keep;' }),
    'sieve.saveRules': (v) => put(`/api/sieve/${v.accountId}/rules`, { rules: [] }),
    'sieve.saveVacation': (v) => put(`/api/sieve/${v.accountId}/vacation`, { vacation: {} }),
    'sieve.saveScript': (v) => put(`/api/sieve/${v.accountId}/scripts/plimail`, { content: 'keep;' }),
    'sieve.setActive': (v) => post(`/api/sieve/${v.accountId}/active`, { name: 'plimail' }),
  }),
};

/** More requests of a route already in CASES, under a label of their own (the route id, then what differs). */
const VARIANTS: Record<string, Case> = {
  // A message of a discussion channel of another organisation is no command either.
  'botApi.joinVoice?team': {
    noControl:
      'a message of a discussion channel is no command for its own organisation either: the same 404 (chatBots.test.ts)',
    req: (v) => asBot(post('/api/bot/voice/join', { messageId: v.teamMessageId })),
  },
  // What else the assistant may be given: an event goes without a mail, so each has a request of its own.
  'ai.chat?event': {
    error: EVENT,
    req: (v) =>
      post('/api/ai/chat', {
        messages: [{ role: 'user', content: 'Who comes?' }],
        context: { draft: null, replyTo: null, event: { eventId: v.eventId, recurrenceId: null } },
      }),
  },
  'ai.chat?files': {
    error: 'File not found',
    req: (v) =>
      post('/api/ai/chat', {
        messages: [{ role: 'user', content: 'Summary?' }],
        context: { draft: null, replyTo: null, files: [v.uploadId] },
      }),
  },
  // The preview's type checks come after ownership: another user's PDF or image is not found, not 415.
  'mail.getAttachment?inline=1': {
    error: MESSAGE,
    req: (v) => get(`/api/mail/messages/${v.messageId}/attachments/2?inline=1`),
  },
};

/** The routes by which the administrator of the instance sets up someone's accounts (routes/adminAccounts.ts). */
const ADMIN_ACCOUNTS =
  'administrator of the instance only (adminAccounts.test.ts, "nobody but the administrator of the instance: not a member, not an organization admin, not signed out")';
const ADMIN_ACCOUNT_ID = `${ADMIN_ACCOUNTS}; an account that is not of the person in the path is not found ("an account of someone else is not found under this person")`;

/** Routes that take an id but are not about something a user owns, or are guarded another way. */
const EXEMPT: Record<string, string> = {
  'adminAccounts.getUser': ADMIN_ACCOUNTS,
  'adminAccounts.setMfa': ADMIN_ACCOUNTS,
  'adminAccounts.listMail': ADMIN_ACCOUNTS,
  'adminAccounts.createMail': ADMIN_ACCOUNTS,
  'adminAccounts.autodiscover': ADMIN_ACCOUNTS,
  'adminAccounts.mailForCaldav': ADMIN_ACCOUNTS,
  'adminAccounts.listCaldav': ADMIN_ACCOUNTS,
  'adminAccounts.listCarddav': ADMIN_ACCOUNTS,
  'adminAccounts.testMail': ADMIN_ACCOUNT_ID,
  'adminAccounts.updateMail': ADMIN_ACCOUNT_ID,
  'adminAccounts.removeMail': ADMIN_ACCOUNT_ID,
  'adminAccounts.reconnectMail': ADMIN_ACCOUNT_ID,
  'adminAccounts.verifyMail': ADMIN_ACCOUNT_ID,
  'adminAccounts.discoverDav': ADMIN_ACCOUNT_ID,
  'adminAccounts.addCaldavFromMail': ADMIN_ACCOUNT_ID,
  'adminAccounts.addCaldav': ADMIN_ACCOUNT_ID,
  'adminAccounts.updateCaldav': ADMIN_ACCOUNT_ID,
  'adminAccounts.testCaldav': ADMIN_ACCOUNT_ID,
  'adminAccounts.syncCaldav': ADMIN_ACCOUNT_ID,
  'adminAccounts.removeCaldav': ADMIN_ACCOUNT_ID,
  'adminAccounts.addCarddav': ADMIN_ACCOUNT_ID,
  'adminAccounts.updateCarddav': ADMIN_ACCOUNT_ID,
  'adminAccounts.testCarddav': ADMIN_ACCOUNT_ID,
  'adminAccounts.syncCarddav': ADMIN_ACCOUNT_ID,
  'adminAccounts.removeCarddav': ADMIN_ACCOUNT_ID,
  'ai.getConversation':
    'scoped by user_id in SQL; another user’s conversation answers 404 (aiConversations.test.ts, "one user never sees the conversations of another")',
  'ai.createConversation':
    'the `found[]` ids of a message are stored as sent and given back to the same user only: nothing reads, resolves or fetches them, and the engine, SMTP and CalDAV are never reached; the write is scoped to the session user (aiConversations.test.ts)',
  'ai.updateConversation':
    'scoped by user_id in SQL; another user’s conversation answers 404 and is left unchanged (aiConversations.test.ts)',
  'ai.deleteConversation':
    'scoped by user_id in SQL; another user’s conversation answers 404 and is kept (aiConversations.test.ts)',
  'oauth.googleStart':
    'a browser navigation answering 302: another user’s accountId redirects with oauth_error=account_not_found and stores no flow (routes/oauth.test.ts, "refuses to repair an account that is not the user’s"); no engine, SMTP or CalDAV',
  'oauth.microsoftStart':
    'a browser navigation answering 302: another user’s accountId redirects with oauth_error=account_not_found and stores no flow (routes/oauth.test.ts, "refuses to repair an account that is not the user’s"); no engine, SMTP or CalDAV',
  'integrations.saveMicrosoft':
    'administrator only; the ids are those of an application at Microsoft, not of anything a user owns (routes/oauthSettings.test.ts)',
  'oauth.deviceStart':
    'another user’s accountId answers 404 account_not_found and Microsoft is not asked (routes/oauthDevice.test.ts, "refuses the account of someone else"); no engine, SMTP or CalDAV',
  'oauth.deviceCheck':
    'sign-in ids are random and kept per user and session in memory; another user reads 404 (routes/oauthDevice.test.ts, "answers only the session that started it")',
  'oauth.deviceCancel':
    'sign-in ids are random and kept per user and session in memory; another user reads 404 (routes/oauthDevice.test.ts, "answers only the session that started it")',
  'apiTokens.revoke':
    'the delete is scoped to the session user in SQL; another user’s token answers 404 and stays usable (apiTokens.test.ts, "deletes the own token only"); no engine, SMTP or CalDAV',
  'mailSend.sendStatus':
    'held send ids are kept per user in memory; another user reads `unknown` (held.test.ts)',
  'mailSend.cancelSend':
    'held send ids are kept per user in memory; another user reads `unknown` (held.test.ts)',
  'mailSend.sendHeldNow':
    'held send ids are kept per user in memory; another user reads `unknown` (held.test.ts)',
  'exports.get':
    'job ids are random and kept per user in memory; another user reads 404 as for an unknown id (exports.test.ts, "keeps an export to its owner")',
  'exports.download':
    'job ids are random and kept per user in memory; another user reads 404 as for an unknown id (exports.test.ts, "keeps an export to its owner")',
  'calendar.publicFeed':
    'no session: the token in the path is the credential (calendarShares.test.ts, public link); no engine, SMTP or CalDAV',
  'calendar.listEvents': 'no id: the calendars are the user’s',
  'calendar.dueReminders':
    'no id: reads only the session user’s events, read only, no CalDAV (calendar.test.ts, due reminders)',
  'auth.validateInvite': 'an invitation token, not a resource of a user',
  'promotions.forgetSender': 'an address of the caller’s own list, never an id (routes/promotions.test.ts)',
  'senderFavicons.get': 'a public domain name, not a resource of a user; no engine, SMTP or CalDAV',
  // Team chat: scoped by the caller's org (read from chat_org_members on each request) and by their membership of
  // the conversation; anything else answers 404 chat_not_found and changes nothing. Proved per route in
  // chat.test.ts ("chat: security"). No engine, SMTP or CalDAV.
  'chat.createRoom':
    'a room outside the caller’s org, or hidden from them, answers 404 chat_not_found and changes nothing (chatRooms.test.ts, cross-org)',
  'chat.updateRoom':
    'a room outside the caller’s org, or hidden from them, answers 404 chat_not_found and changes nothing (chatRooms.test.ts, cross-org)',
  'chat.deleteRoom':
    'a room outside the caller’s org, or hidden from them, answers 404 chat_not_found and changes nothing (chatRooms.test.ts, cross-org)',
  'chat.joinRoom':
    'a room outside the caller’s org, or hidden from them, answers 404 chat_not_found and changes nothing (chatRooms.test.ts, cross-org)',
  'chat.roomPresence':
    'a room outside the caller’s org, or hidden from them, answers 404 chat_not_found and changes nothing; the caller may only change their own call (chatRooms.test.ts)',
  'chat.muteRoomParticipant':
    'a room outside the caller’s org, or hidden from them, answers 404 chat_not_found and changes nothing (chatRooms.test.ts, cross-org)',
  'chat.removeRoomParticipant':
    'a room outside the caller’s org, or hidden from them, answers 404 chat_not_found and changes nothing (chatRooms.test.ts, cross-org)',
  'chat.createTeam': 'member ids outside the caller’s org answer 404 (chat.test.ts, chat: security)',
  'chat.updateTeam':
    'a team or member id outside the caller’s org answers 404 (chat.test.ts, chat: security)',
  'chat.deleteTeam': 'a team outside the caller’s org answers 404 (chat.test.ts, chat: security)',
  'chat.openDirect': 'a user outside the caller’s org answers 404 (chat.test.ts, chat: security)',
  'chat.conversationMembers': 'not a member of the conversation: 404 (chat.test.ts, chat: security)',
  'chat.messages': 'not a member of the conversation: 404 (chat.test.ts, chat: security)',
  'chat.send': 'not a member of the conversation: 404, nothing stored (chat.test.ts, chat: security)',
  'chat.markRead': 'not a member of the conversation: 404 (chat.test.ts, chat: security)',
  'chat.markUnread': 'not a member of the conversation: 404 (chatActions.test.ts)',
  'chat.leaveTeam': 'a team the caller is not in, or of another org: 404 (chatActions.test.ts)',
  'chat.deleteDirect':
    'not a member of the direct message: 404; the other person keeps everything (chatActions.test.ts)',
  'chat.setConversationSettings':
    'not a member of the conversation: 404, nothing stored; a member writes their own row only (chatMute.test.ts)',
  'chat.setRoomSettings':
    'a room outside the caller’s org, or hidden from them: 404, nothing stored (chatMute.test.ts)',
  'chat.posts': 'not a member of the conversation: 404 (chatPosts.test.ts)',
  'chat.post': 'not a member, another org, or a post of another conversation: 404 (chatPosts.test.ts)',
  'chat.editMessage':
    'not a member, another org, or a message of another conversation: 404; not the author: 403; nothing changed (chatV21.test.ts)',
  'chat.deleteMessage':
    'not a member, another org, or a message of another conversation: 404; not the author: 403; nothing changed (chatV21.test.ts)',
  'chat.webhooks': 'not a member of the team: 404 (chat.test.ts, chat: security)',
  'chat.createWebhook': 'not a member of the team: 404, nothing stored (chat.test.ts, chat: security)',
  'chat.revokeWebhook': 'not a member of the team: 404, the webhook is kept (chat.test.ts, chat: security)',
  'chat.webhookIngress': 'a secret token, not a resource of a user; no session is read (chat.test.ts)',
  'chat.photo':
    'a user outside the caller’s org, or without a photo, answers 404 (chatProfile.test.ts, visibility)',
  'chat.uploadAttachment':
    'not a member of the conversation: 404, nothing stored (chatV2.test.ts, chat v2: files)',
  'chat.deleteAttachment':
    'not a member, or not the uploader of the unsent file: 404, the file is kept (chatV2.test.ts, chat v2: files)',
  'chat.summarizeVoice':
    'not a member of the conversation, another org, or not a voice note: 404 (chatVoice.test.ts, membership)',
  'chat.getAttachment':
    'not a member, another org, or an unsent file of someone else: 404 (chatV2.test.ts, chat v2: files)',
  'chat.getAttachmentThumbnail':
    'not a member, another org, or an unsent file of someone else: 404 (chatThumbnail.test.ts)',
  'chat.addReaction':
    'not a member, another org, or a message of another conversation: 404, nothing stored (chatV2.test.ts)',
  'chat.removeReaction': 'not a member of the conversation: 404 (chatV2.test.ts, chat v2: reactions)',
  'chat.search':
    'a conversation the caller is not a member of: 404; results only from their own (chatV2.test.ts, chat v2: search)',
  'chatAdmin.updateOrg': 'instance admin only (is_admin re-read per request)',
  'chatAdmin.deleteOrg': 'instance admin only (is_admin re-read per request)',
  'chatAdmin.listMembers': 'instance admin only (is_admin re-read per request)',
  'chatAdmin.setMember': 'instance admin only (is_admin re-read per request)',
  'chatAdmin.removeMember': 'instance admin only (is_admin re-read per request)',
  'notifications.markRead':
    'scoped by user_id in SQL; another user’s id is not marked (notifications.test.ts); no engine, SMTP or CalDAV',
  'oidc.unlinkIdentity': 'the session user’s own identities (oidc tests); no engine, SMTP or CalDAV',
  'push.unregisterDevice':
    'scoped by user_id in SQL; another user’s install answers 404 (routes/push.test.ts); no engine, SMTP or CalDAV',
  'passkeys.rename': 'the session user’s own passkeys (passkeys tests); no engine, SMTP or CalDAV',
  'passkeys.remove': 'the session user’s own passkeys (passkeys tests); no engine, SMTP or CalDAV',
  'addressBooks.updateAccount':
    'checked with a remote CardDAV double in routes/addressBooks.test.ts ("INV-24: every id of another user answers 404 and reaches no server")',
  'addressBooks.syncAccount':
    'checked with a remote CardDAV double in routes/addressBooks.test.ts ("INV-24: every id of another user answers 404 and reaches no server")',
  'addressBooks.removeAccount':
    'checked with a remote CardDAV double in routes/addressBooks.test.ts ("INV-24: every id of another user answers 404 and reaches no server")',
  'addressBooks.listContacts':
    'checked with a remote CardDAV double in routes/addressBooks.test.ts ("INV-24: every id of another user answers 404 and reaches no server")',
  'addressBooks.getContact':
    'checked with a remote CardDAV double in routes/addressBooks.test.ts ("INV-24: every id of another user answers 404 and reaches no server")',
  'addressBooks.createContact':
    'checked with a remote CardDAV double in routes/addressBooks.test.ts ("INV-24: every id of another user answers 404 and reaches no server")',
  'addressBooks.updateContact':
    'checked with a remote CardDAV double in routes/addressBooks.test.ts ("INV-24: every id of another user answers 404 and reaches no server")',
  'addressBooks.deleteContact':
    'checked with a remote CardDAV double in routes/addressBooks.test.ts ("INV-24: every id of another user answers 404 and reaches no server")',
  'addressBooks.exportContacts':
    'checked with a remote CardDAV double in routes/addressBooks.test.ts ("INV-24: export and import of a book of another user answer 404 and reach no server")',
  'addressBooks.importContacts':
    'checked with a remote CardDAV double in routes/addressBooks.test.ts ("INV-24: export and import of a book of another user answer 404 and reach no server")',
  'tasks.createList':
    'checked with a remote CalDAV double in routes/tasks.test.ts ("creating a list: the account is the user\'s, or the only one, else 400 or 404")',
  'tasks.renameList':
    'checked with a remote CalDAV double in routes/tasks.test.ts ("INV-24: an id of another user, or an address off the account server, answers 404")',
  'tasks.deleteList':
    'checked with a remote CalDAV double in routes/tasks.test.ts ("INV-24: an id of another user, or an address off the account server, answers 404")',
  'tasks.listTasks':
    'checked with a remote CalDAV double in routes/tasks.test.ts ("INV-24: an id of another user, or an address off the account server, answers 404")',
  'tasks.createTask':
    'checked with a remote CalDAV double in routes/tasks.test.ts ("INV-24: an id of another user, or an address off the account server, answers 404")',
  'tasks.updateTask':
    'checked with a remote CalDAV double in routes/tasks.test.ts ("INV-24: an id of another user, or an address off the account server, answers 404")',
  'tasks.completeTask':
    'checked with a remote CalDAV double in routes/tasks.test.ts ("INV-24: an id of another user, or an address off the account server, answers 404")',
  'tasks.deleteTask':
    'checked with a remote CalDAV double in routes/tasks.test.ts ("INV-24: an id of another user, or an address off the account server, answers 404")',
};

type StringKey = { [K in keyof Owned]: Owned[K] extends string ? K : never }[keyof Owned];
/** The id to send at a path of the request: the other user's for the one path under test, else the sender's. */
type IdAt = (path: string, key: StringKey) => string;

/** An id field that CASES does not reach (nested, optional or secondary): tried one field at a time. */
type NestedCase = {
  /** What the other user's id gets. Default: any 4xx. */
  status?: number;
  /**
   * Paths whose foreign id the route drops, going on with the sender's own data: no status or control then
   * (the answer is the sender's own), only `check`, `verify` and the reach check of the other user's ids.
   */
  ignored?: readonly string[];
  /** After the request: the other user's rows are untouched. */
  verify?: (w: World) => Promise<void>;
  error?: string;
  check?: (body: Row) => void;
  /** Rows to read from the world before the request, e.g. the edit token of a hold. */
  prepare?: (w: World) => Promise<Row>;
  req: (id: IdAt, mine: Owned, extra: Row) => Req;
};

/** The id fields (`body.draft.accountId`) a nested case sends, with the Owned key each one takes. */
function declaredPaths(c: NestedCase): Record<string, StringKey> {
  const found: Record<string, StringKey> = {};
  c.req(
    (path, key) => {
      found[path] = key;
      return '';
    },
    {} as Owned,
    {},
  );
  return found;
}

const FUTURE = () => new Date(Date.now() + 86_400_000).toISOString();
const holdOf = async (w: World): Promise<Row> =>
  (await json(
    await call(w.app, w.ann.cookie, 'POST', `/api/mail/scheduled/${w.ann.scheduledId}/hold`, {}),
  )) as Row;

const forwarding = (id: IdAt, mine: Owned): Row => ({
  accountId: mine.accountId,
  to: ['carl@example.org'],
  subject: 's',
  body: 'b',
  aliasId: id('body.aliasId', 'aliasId'),
  forwardedAttachments: [{ messageId: id('body.forwardedAttachments[].messageId', 'messageId'), part: '2' }],
  forwardedMessages: [id('body.forwardedMessages[]', 'messageId')],
  uploadedAttachments: [id('body.uploadedAttachments[]', 'uploadId')],
  // Another user's message is not marked; the send goes on.
  handled: { messageId: id('body.handled.messageId', 'messageId'), kind: 'reply' },
});

/** An open invitation in a mail of the sender's own; `w.ann.messageId` is that mail. */
async function mailedInvitation(w: World): Promise<Row> {
  const uid = `inv-${randomUUID()}`;
  const ref = `${uid}@example.org`;
  const msgUid = Math.floor(Math.random() * 1e6);
  const mid = await insert('messages', {
    account_id: w.ann.accountId,
    folder: 'INBOX',
    uid: msgUid,
    message_id: `<${ref}>`,
    date: new Date(),
  });
  await q('INSERT INTO mail_invites (message_id, account_id, parts) VALUES ($1, $2, $3)', [
    mid,
    w.ann.accountId,
    JSON.stringify([
      { part: '1.2', type: 'text/calendar', encoding: '7bit', charset: 'utf-8', method: 'REQUEST' },
    ]),
  ]);
  w.deps.calendar.partBytes.set(
    `${w.ann.accountId}/INBOX/${msgUid}/1.2`,
    enc(
      ics({
        method: 'REQUEST',
        uid,
        summary: 'Board',
        organizer: 'boss@example.org',
        attendees: [{ email: w.ann.email }],
      }),
    ),
  );
  await call(w.app, w.ann.cookie, 'GET', '/api/calendar/invitations');
  w.ann.messageId = mid;
  return { uid };
}

/** Id fields that CASES does not send: nested, optional or secondary (INV-24 on every id of a request). */
const NESTED: Record<string, NestedCase> = {
  // The Assistant of Courrier: the message open, read by the server without a draft.
  'ai.chat': {
    error: MESSAGE,
    req: (id) => ({
      method: 'POST',
      path: '/api/ai/chat',
      body: {
        messages: [{ role: 'user', content: 'Summary?' }],
        context: {
          draft: null,
          replyTo: null,
          message: { messageId: id('body.context.message.messageId', 'messageId') },
        },
      },
    }),
  },
  // Another user's message among the ids, with the sender's own label: answered per id, never labelled.
  'labels.apply': {
    status: 200,
    check: (b) => expect(b).toMatchObject({ updated: [], failed: [{ reason: 'not_found' }] }),
    req: (id, mine) => ({
      method: 'POST',
      path: '/api/labels/apply',
      body: { ids: [id('body.ids[]', 'messageId')], add: [mine.labelId] },
    }),
  },
  'mailSend.send': {
    ignored: ['body.aliasId', 'body.draft.accountId', 'body.handled.messageId'],
    req: (id, mine) => ({
      method: 'POST',
      path: '/api/mail/send',
      body: {
        ...forwarding(id, mine),
        draft: { accountId: id('body.draft.accountId', 'accountId'), folder: 'Drafts', uid: mine.draftUid },
      },
    }),
  },
  'mailSend.createScheduled': {
    ignored: ['body.aliasId', 'body.draft.accountId', 'body.handled.messageId'],
    req: (id, mine) => ({
      method: 'POST',
      path: '/api/mail/scheduled',
      body: {
        ...forwarding(id, mine),
        clientKey: randomUUID(),
        sendAt: FUTURE(),
        draft: { accountId: id('body.draft.accountId', 'accountId'), folder: 'Drafts', uid: mine.draftUid },
      },
    }),
  },
  'mailSend.updateScheduled': {
    ignored: ['body.handled.messageId'],
    prepare: holdOf,
    req: (id, mine, extra) => ({
      method: 'PUT',
      path: `/api/mail/scheduled/${mine.scheduledId}`,
      body: {
        ...forwarding(id, mine),
        sendAt: FUTURE(),
        editToken: extra.editToken,
        version: extra.version ?? 1,
      },
    }),
  },
  'mailSend.saveDraft': {
    ignored: ['body.aliasId', 'body.existingAccountId', 'body.fromScheduled.id'],
    prepare: holdOf,
    // The other user's scheduled message is not removed by a request that names it.
    verify: async (w) => {
      const rows = await q('SELECT id FROM scheduled_messages WHERE id = $1', [w.bob.scheduledId]);
      expect(rows).toHaveLength(1);
    },
    req: (id, mine, extra) => ({
      method: 'POST',
      path: '/api/mail/draft',
      body: {
        accountId: mine.accountId,
        to: ['carl@example.org'],
        subject: 's',
        body: 'b',
        aliasId: id('body.aliasId', 'aliasId'),
        existingAccountId: id('body.existingAccountId', 'accountId'),
        existingFolder: 'Drafts',
        existingUid: mine.draftUid,
        uploadedAttachments: [id('body.uploadedAttachments[]', 'uploadId')],
        inlineUploads: [id('body.inlineUploads[]', 'uploadId')],
        forwardedAttachments: [
          { messageId: id('body.forwardedAttachments[].messageId', 'messageId'), part: '2' },
        ],
        fromScheduled: { id: id('body.fromScheduled.id', 'scheduledId'), editToken: extra.editToken },
      },
    }),
  },
  'mailSend.replyDraftIndicators': {
    status: 200,
    check: (b) => expect(b).toEqual({ indicators: {} }),
    req: (id, mine) => ({
      method: 'POST',
      path: '/api/mail/reply-drafts/indicators',
      body: { ids: [mine.messageId], accountId: id('body.accountId', 'accountId') },
    }),
  },
  'mailSend.getReplyDraft': {
    req: (id, mine) => ({
      method: 'GET',
      path: `/api/mail/messages/${mine.messageId}/reply-draft?open=true&accountId=${id('query.accountId', 'accountId')}`,
    }),
  },
  'mail.getThread': {
    status: 200,
    check: (b) => expect(b).toEqual({ messages: [] }),
    req: (id) => ({ method: 'GET', path: `/api/mail/thread?id=${id('query.id', 'threadKey')}` }),
  },
  'calendar.updateEvent': {
    error: 'Calendar not found',
    req: (id, mine) => ({
      method: 'PATCH',
      path: `/api/calendar/events/${mine.eventId}`,
      body: { title: 'u', calendarId: id('body.calendarId', 'calendarId') },
    }),
  },
  // Another user's mail named as the one answered from: the invitation, the sender's own, is not answered.
  'calendar.addInvitation': {
    ignored: ['body.calendarId'],
    prepare: mailedInvitation,
    check: (b) => expect(b).toMatchObject({ code: expect.stringMatching(/^(gone|no_calendar)$/) }),
    req: (id, _mine, extra) => ({
      method: 'POST',
      path: '/api/calendar/invitations/add',
      body: {
        uid: extra.uid,
        messageId: id('body.messageId', 'messageId'),
        calendarId: id('body.calendarId', 'calendarId'),
      },
    }),
  },
  'calendar.replyInvitation': {
    ignored: ['body.calendarId'],
    // The invitation is the sender's own, from mail; the other user's calendar is not written to.
    prepare: mailedInvitation,
    check: (b) => expect(b).toMatchObject('code' in b ? { code: 'gone' } : { noCalendar: true }),
    req: (id, _mine, extra) => ({
      method: 'POST',
      path: '/api/calendar/invitations/reply',
      body: {
        uid: extra.uid,
        status: 'ACCEPTED',
        messageId: id('body.messageId', 'messageId'),
        calendarId: id('body.calendarId', 'calendarId'),
      },
    }),
  },
  'rules.update': {
    req: (id, mine) => ({
      method: 'PUT',
      path: `/api/rules/${mine.ruleId}`,
      body: {
        name: 'r2',
        accountId: id('body.accountId', 'accountId'),
        conditions: [{ field: 'from', operator: 'contains', value: 'x' }],
        actions: [{ type: 'mark_read' }],
      },
    }),
  },
  'rules.test': {
    req: (id, mine) => ({
      method: 'POST',
      path: '/api/rules/test',
      body: { messageId: mine.messageId, ruleId: id('body.ruleId', 'ruleId') },
    }),
  },
  'signatures.assign': {
    req: (id, mine) => ({
      method: 'PUT',
      path: '/api/signatures/assignment',
      body: {
        accountId: mine.accountId,
        aliasId: id('body.aliasId', 'aliasId'),
        signatureId: id('body.signatureId', 'signatureId'),
      },
    }),
  },
};

/** Admin routes act on any user by design, behind the admin guard (users.is_admin read again). */
const isAdminOnly = (id: string) => id.startsWith('admin.');

// ── The tests ──

function snapshot(w: World) {
  return {
    engine: w.deps.engine.calls.length,
    smtp: w.deps.smtp.sent.length,
    dav: w.deps.calendar.seen.length,
    itip: w.deps.calendar.sent.length,
    rules: w.runner.calls.length,
    ai: aiProvider.requests.length,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 15));

describe('ids of another user never reach the engine (INV-24)', () => {
  for (const [id, c] of [...Object.entries(CASES), ...Object.entries(VARIANTS)]) {
    it(id, async () => {
      const w = await world();
      const r = c.req(w.bob);
      const before = snapshot(w);
      const res = await callAs(w.app, w.ann, r);
      const body = (await json(res)) as Row;
      await flush();
      expect({ status: res.status, body }).toMatchObject({ status: c.status ?? 404 });
      if (c.error !== undefined) expect(body).toMatchObject({ error: c.error });
      c.check?.(body, w.bob);
      expect(snapshot(w)).toEqual(before);
      const reached = JSON.stringify([w.deps.engine.calls, w.deps.smtp.sent, w.runner.calls]);
      expect(reached).not.toContain(w.bob.accountId);

      if (c.noControl) return;
      const own = await callAs(w.app, w.bob, r);
      const ownBody = await json(own);
      await flush();
      // The owner's own request must not get the answer the other user got.
      expect({ status: own.status, body: ownBody }, `${id}: control`).not.toEqual({
        status: res.status,
        body,
      });
    });
  }
});

const ID_NAME = /^(id|ids|ref|refs)$|(Id|Ids|Ref|Refs)$/;
/**
 * Named like an id, or shaped like one, but not a resource of a user: an occurrence date, a token, a client key,
 * the Content-ID a quoted inline image is sent under (its message is the `messageId` beside it).
 */
const NOT_A_RESOURCE = new Set(['recurrenceId', 'editToken', 'undoToken', 'clientKey', 'contentId']);

/**
 * The id fields of a request schema, as paths (`accountId`, `ids[]`, `forwardedAttachments[].messageId`):
 * every leaf under a key named `id`, `...Id`, `...Ids`, `ref` or `...Refs`, and every uuid string. The walk
 * goes through objects, arrays, unions, optional and pipe wrappers, so nested ids are found too.
 */
function idPaths(schema: unknown, prefix = '', idLike = false): string[] {
  const s = schema as
    | { shape?: Record<string, unknown>; _zod?: { def?: Record<string, unknown> } }
    | undefined;
  const def = s?._zod?.def;
  if (!def) return [];
  const type = def.type as string;
  if (type === 'object') {
    return Object.entries(s?.shape ?? {})
      .filter(([k]) => !NOT_A_RESOURCE.has(k))
      .flatMap(([k, v]) => idPaths(v, prefix ? `${prefix}.${k}` : k, ID_NAME.test(k)));
  }
  if (type === 'array') return idPaths(def.element, `${prefix}[]`, idLike);
  if (type === 'union')
    return [...new Set((def.options as unknown[]).flatMap((o) => idPaths(o, prefix, idLike)))];
  if (type === 'intersection')
    return [...idPaths(def.left, prefix, idLike), ...idPaths(def.right, prefix, idLike)];
  if (type === 'pipe') return idPaths(def.in, prefix, idLike);
  if (['optional', 'nullable', 'default', 'readonly', 'catch', 'nonoptional'].includes(type)) {
    return idPaths(def.innerType, prefix, idLike);
  }
  if (['record', 'lazy', 'custom'].includes(type)) return [];
  const checks = (def.checks ?? []) as { _zod?: { def?: { pattern?: RegExp } } }[];
  const uuidShaped =
    def.format === 'uuid' || checks.some((c) => c._zod?.def?.pattern?.source.includes('[0-9a-f]{8}-'));
  return idLike || uuidShaped ? [prefix] : [];
}

/** The values found at a path of `idPaths` in a JSON value. */
function valuesAt(value: unknown, path: string): unknown[] {
  let level: unknown[] = [value];
  for (const seg of path.split('.')) {
    const many = seg.endsWith('[]');
    const key = many ? seg.slice(0, -2) : seg;
    level = level.flatMap((v) => {
      const got = v && typeof v === 'object' ? (v as Row)[key] : undefined;
      return many ? (Array.isArray(got) ? got : []) : [got];
    });
  }
  return level.filter((v) => v !== undefined);
}

type Schemas = { body?: unknown; query?: unknown; params: boolean; admin: boolean };

/** Every registered route that is not V1.1-empty, with the schemas of its request. */
function registeredRoutes(): Map<string, Schemas> {
  const v11 = new Set<string>(v11EmptyRoutes.map((r) => r.id));
  const out = new Map<string, Schemas>();
  const api = createApi(new Hono() as never, createTestDeps());
  const spy = {
    deps: api.deps,
    route(c: RouteContract, h: never, o?: { guard?: string }) {
      const admin = o?.guard === 'admin';
      if (!v11.has(c.id)) out.set(c.id, { body: c.body, query: c.query, params: /:\w+/.test(c.path), admin });
      api.route(c, h, o as never);
    },
  };
  for (const register of routeModules) register(spy as never);
  return out;
}

/** The id fields of a route's body and query, as `body.<path>` and `query.<path>`. */
const requestIdPaths = (r: Schemas): string[] => [
  ...idPaths(r.body).map((p) => `body.${p}`),
  ...idPaths(r.query).map((p) => `query.${p}`),
];

/** Every registered route that takes an id: a path parameter, or an id field (nested ones too). */
function routesTakingAnId(): string[] {
  return [...registeredRoutes()]
    .filter(([, r]) => r.params || requestIdPaths(r).length > 0)
    .map(([id]) => id);
}

describe('coverage of INV-24', () => {
  it('has a case or a stated exemption for every route that takes an id', () => {
    const missing = routesTakingAnId().filter(
      (id) => !(id in CASES) && !(id in NESTED) && !(id in EXEMPT) && !isAdminOnly(id),
    );
    expect(missing, 'add these routes to CASES (or EXEMPT, with the reason) in ownership.test.ts').toEqual(
      [],
    );
  });

  it('has no case for a route that does not exist', () => {
    const known = new Set(routesTakingAnId());
    expect(Object.keys({ ...CASES, ...NESTED }).filter((id) => !known.has(id))).toEqual([]);
  });

  it('takes a route for an administrator’s only when it is registered behind the admin guard', () => {
    const open = [...registeredRoutes()].filter(
      ([id, r]) => (isAdminOnly(id) || EXEMPT[id]?.startsWith(ADMIN_ACCOUNTS)) && !r.admin,
    );
    expect(open.map(([id]) => id)).toEqual([]);
  });

  it('has variants only of routes that have a case', () => {
    expect(Object.keys(VARIANTS).filter((label) => !((label.split('?')[0] as string) in CASES))).toEqual([]);
  });
});

/** The strings of what a user owns: any of them in a request that reaches the engine is a leak. */
const ownedStrings = (o: Owned) => Object.values(o).filter((v): v is string => typeof v === 'string');

/** The request of a case as the id fields see it: body and query. */
function requestValues(r: Req) {
  const query = Object.fromEntries(new URL(r.path, 'http://x').searchParams);
  return { body: r.body, query };
}

describe('every id field of a request is exercised with another user’s id (INV-24)', () => {
  it('has a case for each id field of each route, nested ones included', async () => {
    const w = await world();
    const bob = new Set(ownedStrings(w.bob));
    const missing: string[] = [];
    for (const [id, r] of registeredRoutes()) {
      if (id in EXEMPT || isAdminOnly(id)) continue;
      const paths = requestIdPaths(r);
      if (paths.length === 0) continue;
      const sent = [
        ...(CASES[id] ? [CASES[id]] : []),
        ...Object.entries(VARIANTS).flatMap(([label, c]) => (label.split('?')[0] === id ? [c] : [])),
      ].map((c) => requestValues(c.req(w.bob)));
      const nested = NESTED[id] ? new Set(Object.keys(declaredPaths(NESTED[id]))) : new Set<string>();
      for (const p of paths) {
        const [kind, ...rest] = p.split('.');
        const path = rest.join('.');
        const hit = sent.some((s) =>
          valuesAt(s[kind as 'body' | 'query'], path).some((v) => bob.has(v as string)),
        );
        if (!hit && !nested.has(p)) missing.push(`${id} ${p}`);
      }
    }
    expect(
      missing,
      'send these id fields another user’s id: add them to CASES (as the request) or NESTED (one field at a time)',
    ).toEqual([]);
  });

  it('declares only id fields that exist in the contract', () => {
    const routes = registeredRoutes();
    const unknown = Object.entries(NESTED).flatMap(([id, c]) => {
      const known = new Set(requestIdPaths(routes.get(id) ?? { params: false, admin: false }));
      return Object.keys(declaredPaths(c))
        .filter((p) => !known.has(p))
        .map((p) => `${id} ${p}`);
    });
    expect(unknown).toEqual([]);
  });

  for (const [id, c] of Object.entries(NESTED)) {
    for (const path of Object.keys(declaredPaths(c))) {
      it(`${id} ${path}`, async () => {
        const w = await world();
        const key = declaredPaths(c)[path] as keyof Owned;
        const extra = (await c.prepare?.(w)) ?? {};
        const swapped = c.req(
          (p, k) => (p === path ? (w.bob[k] as string) : (w.ann[k] as string)),
          w.ann,
          extra,
        );
        const before = snapshot(w);
        const res = await callAs(w.app, w.ann, swapped);
        const body = (await json(res)) as Row;
        await flush();
        const dropped = c.ignored?.includes(path) ?? false;
        if (!dropped && c.status === undefined)
          expect(res.status, JSON.stringify(body)).toBeGreaterThanOrEqual(400);
        else if (!dropped) expect(res.status, JSON.stringify(body)).toBe(c.status);
        if (c.error !== undefined && !dropped) expect(body).toMatchObject({ error: c.error });
        c.check?.(body);
        // The sender's own ids in the same request may reach the engine; the other user's never do (below).
        const { engine: _e, ...after } = snapshot(w);
        const { engine: _b, ...was } = before;
        if (!dropped) expect(after, `${id} ${path}: reached SMTP, CalDAV or rules`).toEqual(was);
        const reached = JSON.stringify([w.deps.engine.calls, w.deps.smtp.sent, w.runner.calls]);
        for (const owned of ownedStrings(w.bob))
          expect(reached, `${id} ${path}: ${owned}`).not.toContain(owned);
        expect(key in w.bob).toBe(true);
        await c.verify?.(w);
        if (dropped) return;

        // Control: the same request with the sender's own id at that path is not that answer.
        const own = c.req((_p, k) => w.ann[k] as string, w.ann, extra);
        const ownRes = await callAs(w.app, w.ann, own);
        const ownBody = await json(ownRes);
        await flush();
        expect({ status: ownRes.status, body: ownBody }, `${id} ${path}: control`).not.toEqual({
          status: res.status,
          body,
        });
      });
    }
  }
});

describe('a disabled account of the user is never synced', () => {
  it('answers 200 like the old backend (its ownership check ignores `enabled`) and reaches no engine', async () => {
    const w = await world();
    await q('UPDATE email_accounts SET enabled = false WHERE id = $1', [w.ann.accountId]);
    w.deps.engine.calls.length = 0;
    const events: unknown[] = [];
    w.deps.hub.send = ((_u: string, e: unknown) => events.push(e)) as never;
    for (const [path, body] of [
      ['/api/mail/sync-folder', { accountId: w.ann.accountId, folder: 'INBOX' }],
      ['/api/mail/sync', { accountId: w.ann.accountId }],
      ['/api/mail/sync-folders', { accountId: w.ann.accountId }],
    ] as const) {
      const res = await call(w.app, w.ann.cookie, 'POST', path, body);
      expect([path, res.status, await json(res)]).toEqual([path, 200, { ok: true }]);
    }
    await flush();
    expect(w.deps.engine.calls).toEqual([]);
    expect(events).toEqual([expect.objectContaining({ type: 'sync_complete', accountId: w.ann.accountId })]);
  });
});
