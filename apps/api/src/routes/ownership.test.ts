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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAccountStore } from '../accounts/pgStore.ts';
import { fakeCaldav } from '../calendar/fakeCaldav.ts';
import { upsertEvent } from '../calendar/store.ts';
import { ics } from '../calendar/testKit.ts';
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
import { routeModules } from './index.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
const enc = (s: string) => new TextEncoder().encode(s);

let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

type Row = Record<string, unknown>;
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
  accountId: string;
  messageId: string;
  /** Message-ID header of `messageId`. */
  messageRef: string;
  threadKey: string;
  draftUid: number;
  aliasId: string;
  caldavAccountId: string;
  calendarId: string;
  eventId: string;
  eventUid: string;
  contactId: string;
  ruleId: string;
  blockedId: string;
  scheduledId: string;
  signatureId: string;
  signatureImageId: string;
  categorySourceId: string;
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
  const deps = createTestDeps();
  deps.db = t.db;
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
      return { remaining: [...rowIds] };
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
  const { app } = createTestApp(deps);
  const ann = await owner(deps, app as never, dav, 'ann');
  const bob = await owner(deps, app as never, dav, 'bob');
  return { deps, app: app as never, ann, bob, dav, runner };
}

async function owner(deps: TestDeps, app: Hono, dav: ReturnType<typeof fakeCaldav>, name: string) {
  const tag = `${name}-${++n}-${randomUUID().slice(0, 8)}`;
  const userId = await insert('users', { username: tag, password_hash: 'x' });
  deps.users.add(userId);
  const cookie = await loginCookie(deps, { userId });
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
  const calUrl = dav.addCalendar(`cal-${tag}`);
  const calendarId = await insert('calendars', {
    account_id: caldavAccountId,
    user_id: userId,
    url: calUrl,
    name: 'Work',
    read_only: false,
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
  deps.engine.calls.length = 0;
  return {
    userId,
    cookie,
    accountId,
    messageId,
    messageRef,
    threadKey,
    draftUid,
    aliasId: pick(alias, 'id'),
    caldavAccountId,
    calendarId,
    eventId,
    eventUid,
    contactId: pick(contact, 'id'),
    ruleId: pick(rule, 'id'),
    blockedId: pick(blocked, 'id'),
    scheduledId: pick(scheduled, 'id'),
    signatureId: pick(signature, 'id') || pick((signature as Row).signature, 'id'),
    signatureImageId: pick(image, 'id'),
    categorySourceId: pick(categorySource, 'id'),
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

type Req = { method: string; path: string; body?: unknown };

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

const ACCOUNT = 'Account not found';
const MESSAGE = 'Message not found';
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
  // Accounts
  'accounts.reorder': {
    status: 409,
    noControl: 'the owner sends only their ids',
    req: (v) => patch('/api/accounts/order', { ids: [v.accountId] }),
  },
  'accounts.update': { error: ACCOUNT, req: (v) => put(`/api/accounts/${v.accountId}`, { name: 'x' }) },
  'accounts.delete': { error: ACCOUNT, req: (v) => del(`/api/accounts/${v.accountId}`) },
  'accounts.reconnect': { error: ACCOUNT, req: (v) => post(`/api/accounts/${v.accountId}/reconnect`) },
  'accounts.reindex': { error: ACCOUNT, req: (v) => post(`/api/accounts/${v.accountId}/reindex`) },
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
  'mail.resolveMessage': {
    error: MESSAGE,
    req: (v) =>
      get(`/api/mail/resolve-message?ref=${encodeURIComponent(v.messageRef)}&accountId=${v.accountId}`),
  },
  'mail.getBody': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/body`) },
  'mail.getHeaders': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/headers`) },
  'mail.getBcc': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/bcc`) },
  'mail.getReactions': { error: MESSAGE, req: (v) => get(`/api/mail/messages/${v.messageId}/reactions`) },
  'mail.getImage': {
    status: 404,
    noControl: 'the image would be fetched from a third party',
    req: (v) =>
      get(`/api/mail/messages/${v.messageId}/image?u=${encodeURIComponent('https://example.org/i.png')}`),
  },
  'mail.getAttachment': {
    error: MESSAGE,
    req: (v) => get(`/api/mail/messages/${v.messageId}/attachments/2`),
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
  'mail.bulkArchive': {
    ...bulk((b) => expect(b).toMatchObject({ archived: [] })),
    req: (v) => post('/api/mail/messages/bulk-archive', { ids: [v.messageId] }),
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
  'mail.emptyFolder': {
    error: ACCOUNT,
    req: (v) => post('/api/mail/folders/empty', { accountId: v.accountId, path: 'Trash' }),
  },
  'mail.setCategory': {
    error: MESSAGE,
    req: (v) => patch(`/api/mail/messages/${v.messageId}/category`, { category: 'social' }),
  },
  'mail.unsubscribe': {
    error: MESSAGE,
    noControl: 'the owner would reach a third party',
    req: (v) => post(`/api/mail/messages/${v.messageId}/unsubscribe`),
  },
  'mail.syncNow': { error: ACCOUNT, req: (v) => post('/api/mail/sync', { accountId: v.accountId }) },
  'mail.syncFolders': {
    error: ACCOUNT,
    req: (v) => post('/api/mail/sync-folders', { accountId: v.accountId }),
  },
  'mail.syncFolder': {
    error: ACCOUNT,
    req: (v) => post('/api/mail/sync-folder', { accountId: v.accountId, folder: 'INBOX' }),
  },

  // Sending, drafts, receipts
  'mailSend.send': { error: ACCOUNT, req: (v) => post('/api/mail/send', sendBody(v)) },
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
  'calendar.removeAccount': {
    error: 'Not found',
    req: (v) => del(`/api/calendar/accounts/${v.caldavAccountId}`),
  },
  'calendar.updateCalendar': {
    error: 'Not found',
    req: (v) => patch(`/api/calendar/calendars/${v.calendarId}`, { color: '#112233' }),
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
  'calendar.replyEvent': {
    error: EVENT,
    req: (v) => post(`/api/calendar/events/${v.eventId}/reply`, { status: 'ACCEPTED' }),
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

/** Routes that take an id but are not about something a user owns, or are guarded another way. */
const EXEMPT: Record<string, string> = {
  'mailSend.sendStatus':
    'held send ids are kept per user in memory; another user reads `unknown` (held.test.ts)',
  'mailSend.cancelSend':
    'held send ids are kept per user in memory; another user reads `unknown` (held.test.ts)',
  'mailSend.sendHeldNow':
    'held send ids are kept per user in memory; another user reads `unknown` (held.test.ts)',
  'calendar.listEvents': 'no id: the calendars are the user’s',
  'auth.validateInvite': 'an invitation token, not a resource of a user',
  'oidc.unlinkIdentity': 'the session user’s own identities (oidc tests); no engine, SMTP or CalDAV',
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
  };
}

const flush = () => new Promise((r) => setTimeout(r, 15));

describe('ids of another user never reach the engine (INV-24)', () => {
  for (const [id, c] of Object.entries(CASES)) {
    it(id, async () => {
      const w = await world();
      const r = c.req(w.bob);
      const before = snapshot(w);
      const res = await call(w.app, w.ann.cookie, r.method, r.path, r.body);
      const body = (await json(res)) as Row;
      await flush();
      expect({ status: res.status, body }).toMatchObject({ status: c.status ?? 404 });
      if (c.error !== undefined) expect(body).toMatchObject({ error: c.error });
      c.check?.(body, w.bob);
      expect(snapshot(w)).toEqual(before);
      const reached = JSON.stringify([w.deps.engine.calls, w.deps.smtp.sent, w.runner.calls]);
      expect(reached).not.toContain(w.bob.accountId);

      if (c.noControl) return;
      const own = await call(w.app, w.bob.cookie, r.method, r.path, r.body);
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

/** Top-level keys of a zod object, through optional, pipe and transform wrappers. */
function keysOf(schema: unknown): string[] {
  const s = schema as
    | { shape?: Record<string, unknown>; _zod?: { def?: Record<string, unknown> } }
    | undefined;
  if (s?.shape) return Object.keys(s.shape);
  const def = s?._zod?.def;
  const inner = def?.in ?? def?.innerType ?? def?.schema;
  return inner ? keysOf(inner) : [];
}

/** Every registered route that takes an id: a path parameter, or an `...Id`, `...Ids` or `ids` field. */
function routesTakingAnId(): string[] {
  const v11 = new Set<string>(v11EmptyRoutes.map((r) => r.id));
  const out: string[] = [];
  const api = createApi(new Hono() as never, createTestDeps());
  const spy = {
    deps: api.deps,
    route(c: RouteContract, h: never, o?: never) {
      const params = /:\w+/.test(c.path);
      const fields = [...keysOf(c.query), ...keysOf(c.body)].some((k) => /Ids?$|^ids$/.test(k));
      if ((params || fields) && !v11.has(c.id)) out.push(c.id);
      api.route(c, h, o);
    },
  };
  for (const register of routeModules) register(spy as never);
  return out;
}

describe('coverage of INV-24', () => {
  it('has a case or a stated exemption for every route that takes an id', () => {
    const missing = routesTakingAnId().filter((id) => !(id in CASES) && !(id in EXEMPT) && !isAdminOnly(id));
    expect(missing, 'add these routes to CASES (or EXEMPT, with the reason) in ownership.test.ts').toEqual(
      [],
    );
  });

  it('has no case for a route that does not exist', () => {
    const known = new Set(routesTakingAnId());
    expect(Object.keys(CASES).filter((id) => !known.has(id))).toEqual([]);
  });
});
