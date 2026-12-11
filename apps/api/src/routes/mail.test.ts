// Route checks that need no data: auth, input validation with the old messages, and the answers of a
// user with no account. The behaviour on real rows is tested against Postgres in test/mail.pg.test.ts.
import { mailActionsRoutes, mailReadRoutes } from '@plimail/contract';
import { describe, expect, it } from 'vitest';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';
import { bodyFetchRefusal, mailRoutes } from './mail.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
const ID = '6f1c1a54-8c7e-4c55-9d43-1b1f0b6a7f10';

async function setup() {
  const deps = createTestDeps();
  const { app } = createTestApp(deps, { routes: [mailRoutes()] });
  deps.users.add('u1');
  return { app, deps, cookie: await loginCookie(deps, { userId: 'u1' }) };
}

const concrete = (path: string) => path.replace(':id', ID).replace(':part', '2').replace(':threadId', 't');

describe('mail routes without data', () => {
  it('limits sync and unsubscribe requests per user and per route, with Retry-After', async () => {
    const { app, cookie, deps } = await setup();
    deps.users.add('u2');
    const other = await loginCookie(deps, { userId: 'u2' });
    const post = (path: string, body: unknown, as = cookie) =>
      app.request(path, {
        method: 'POST',
        headers: { cookie: as, ...XRW, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const cases: Array<[string, unknown, number, number, string]> = [
      ['/api/mail/sync', {}, 20, 200, 'Too many sync requests, try again in a minute'],
      ['/api/mail/sync-folders', {}, 10, 200, 'Too many sync requests, try again in a minute'],
      [
        '/api/mail/sync-folder',
        { accountId: ID, folder: 'INBOX' },
        60,
        404,
        'Too many sync requests, try again in a minute',
      ],
      [
        `/api/mail/messages/${ID}/unsubscribe`,
        {},
        20,
        404,
        'Too many unsubscribe requests, try again in a minute',
      ],
    ];
    for (const [path, body, max, status, error] of cases) {
      for (let i = 0; i < max; i++) expect([path, (await post(path, body)).status]).toEqual([path, status]);
      const over = await post(path, body);
      expect([path, over.status, await over.json()]).toEqual([path, 429, { error }]);
      expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
      expect((await post(path, body, other)).status).toBe(status);
    }
  });

  it('answers 401 on every route without a session', async () => {
    const { app } = await setup();
    for (const r of [...mailReadRoutes, ...mailActionsRoutes]) {
      const res = await app.request(concrete(r.path), { method: r.method, headers: XRW });
      expect([r.id, res.status]).toEqual([r.id, 401]);
    }
  });

  it("image proxy: 400 without a body for a bad id or reference, 404 for a message that is not the user's", async () => {
    const { app, cookie } = await setup();
    const get = (path: string) => app.request(path, { headers: { cookie } });
    for (const path of [
      `/api/mail/messages/${ID}/image`,
      `/api/mail/messages/${ID}/image?u=`,
      `/api/mail/messages/${ID}/image?u=${'a'.repeat(8193)}`,
      '/api/mail/messages/not-a-uuid/image?u=https%3A%2F%2Fx.example%2Fa.png',
    ]) {
      const res = await get(path);
      expect([path.slice(0, 60), res.status, await res.text()]).toEqual([path.slice(0, 60), 400, '']);
    }
    const res = await get(`/api/mail/messages/${ID}/image?u=https%3A%2F%2Fx.example%2Fa.png`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('');
  });

  it('answers a user with no account with empty lists and counts', async () => {
    const { app, cookie } = await setup();
    const get = async (path: string) => {
      const res = await app.request(path, { headers: { cookie } });
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await get('/api/mail/messages')).toEqual({ messages: [], total: 0, nextCursor: null });
    expect(await get('/api/mail/messages?sort=from')).toEqual({ messages: [], total: 0 });
    const cursor = Buffer.from(JSON.stringify({ t: 0, a: 0, f: 0, d: null, k: ID })).toString('base64url');
    expect(await get(`/api/mail/messages?cursor=${cursor}`)).toEqual({
      messages: [],
      total: 0,
      nextCursor: null,
    });
    expect(await get('/api/mail/messages?threaded=true&folder=Snoozed')).toEqual({ messages: [], total: 0 });
    expect(await get('/api/mail/unread-counts')).toEqual({
      total: 0,
      byAccount: {},
      snapshots: {},
      complete: true,
      snoozed: 0,
      scheduled: { pending: 0, attention: 0 },
    });
    // As the old backend: no `totals` when no account is in scope.
    expect(await get('/api/mail/category-counts')).toEqual({ counts: {} });
    expect(await get('/api/mail/thread?id=abc')).toEqual({ messages: [] });
    expect(await get('/api/search?q=')).toEqual({ messages: [] });
    expect(await get('/api/search?q=hello')).toEqual({ messages: [] });
    expect(await get('/api/search/contacts?q=a')).toEqual({ contacts: [] });
  });

  it('answers 404 for messages and accounts that are not the user', async () => {
    const { app, cookie } = await setup();
    const res = (path: string, method = 'GET', body?: unknown) =>
      app.request(path, {
        method,
        headers: { cookie, ...XRW, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    for (const path of [
      '',
      '/body',
      '/headers',
      '/bcc',
      '/reactions',
      '/attachments/2',
      '/attachments.zip',
      '/raw.eml',
    ]) {
      const r = await res(`/api/mail/messages/${ID}${path}`);
      expect([path, r.status, await r.json()]).toEqual([path, 404, { error: 'Message not found' }]);
    }
    expect((await res(`/api/accounts/${ID}/folders`)).status).toBe(404);
    expect((await res(`/api/mail/messages/${ID}`, 'DELETE')).status).toBe(404);
    expect((await res(`/api/mail/messages/${ID}/read`, 'PATCH', { read: true })).status).toBe(404);
    expect((await res('/api/mail/mark-all-read', 'POST', { accountId: ID })).status).toBe(404);
    expect((await res('/api/mail/folders/empty', 'POST', { accountId: ID, path: 'Trash' })).status).toBe(404);
    expect((await res('/api/mail/sync', 'POST', { accountId: ID })).status).toBe(404);
    expect(await (await res('/api/mail/messages/bulk-delete', 'POST', { ids: [ID, ID] })).json()).toEqual({
      ok: true,
      deleted: [],
      failed: [{ id: ID, reason: 'not_found' }],
    });
    expect(
      await (await res('/api/mail/messages/bulk-read', 'POST', { ids: [ID], read: true })).json(),
    ).toEqual({
      ok: true,
      updated: [],
    });
  });

  it('looks up an id of any version nibble like the old routes, instead of refusing it with a 400', async () => {
    const { app, cookie } = await setup();
    // 8-4-4-4-12 hex: valid for the old UUID_RE, refused by a strict RFC 4122 check (version 1, variant 1).
    const loose = '11111111-1111-1111-1111-111111111111';
    const get = (path: string) => app.request(path, { headers: { cookie } });
    for (const path of [
      '',
      '/body',
      '/headers',
      '/bcc',
      '/reactions',
      '/attachments/2',
      '/attachments.zip',
      '/raw.eml',
    ]) {
      const r = await get(`/api/mail/messages/${loose}${path}`);
      expect([path, r.status, await r.json()]).toEqual([path, 404, { error: 'Message not found' }]);
    }
    expect((await get(`/api/mail/messages/${loose}/image?u=https%3A%2F%2Fx.example%2Fa.png`)).status).toBe(
      404,
    );
    expect((await get(`/api/mail/messages/${loose}/render`)).status).toBe(404);
    const resolved = await get(`/api/mail/resolve-message?ref=x&accountId=${loose}`);
    expect([resolved.status, await resolved.json()]).toEqual([404, { error: 'Message not found' }]);
    const counts = await get(`/api/mail/category-counts?accountId=${loose}`);
    // No account in scope (the id is nobody's): the old backend's `{ counts: {} }`, without `totals`.
    expect([counts.status, await counts.json()]).toEqual([200, { counts: {} }]);
    // Still a 400 for what is not an id at all.
    expect((await get('/api/mail/messages/not-a-uuid')).status).toBe(400);
    expect((await get('/api/mail/resolve-message?ref=x&accountId=nope')).status).toBe(400);
  });

  it('routes by-message-id before :id and answers 404 when nothing is synced', async () => {
    const { app, cookie } = await setup();
    const r = await app.request(
      `/api/mail/messages/by-message-id?messageId=${encodeURIComponent('<a@b.org>')}`,
      {
        headers: { cookie, ...XRW },
      },
    );
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'Message not found' });
  });

  it('answers bad input with the old error messages', async () => {
    const { app, cookie } = await setup();
    const send = async (method: string, path: string, body?: unknown) => {
      const r = await app.request(path, {
        method,
        headers: { cookie, ...XRW, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect(r.status).toBe(400);
      return ((await r.json()) as { error: string }).error;
    };
    expect(await send('GET', '/api/mail/messages?sort=size')).toBe('Invalid sort');
    expect(await send('GET', '/api/mail/messages?dir=up')).toBe('Invalid sort direction');
    expect(await send('GET', '/api/mail/messages?folder=a%01b')).toBe('Invalid folder name');
    const flat = Buffer.from(JSON.stringify({ t: 0, a: 0, f: 0, d: null, k: ID })).toString('base64url');
    for (const q of [
      'cursor=',
      'cursor=%%%',
      `cursor=${'x'.repeat(4097)}`,
      `cursor=${flat}&threaded=true`,
      `cursor=${flat}&dir=asc`,
      `cursor=${flat}&starredFirst=true`,
      `cursor=${flat}&sort=subject`,
      `cursor=${flat}&folder=Snoozed`,
      `cursor=${Buffer.from(JSON.stringify({ t: 0, a: 0, f: 0, d: null, k: 'not-a-uuid' })).toString('base64url')}`,
    ]) {
      expect([q, await send('GET', `/api/mail/messages?${q}`)]).toEqual([q, 'Invalid cursor']);
    }

    expect(await send('GET', '/api/mail/messages/nope')).toBe('Invalid message ID');
    expect(await send('GET', '/api/mail/messages/nope/body')).toBe('Invalid message id');
    expect(await send('GET', `/api/mail/messages/${ID}/attachments/2?inline=yes`)).toBe(
      'Invalid inline flag',
    );
    expect(await send('GET', '/api/mail/thread')).toBe('threadId required');
    expect(await send('GET', '/api/mail/messages/by-message-id')).toBe('messageId required');
    expect(await send('GET', '/api/mail/messages/by-message-id?messageId=')).toBe('messageId required');
    expect(await send('GET', '/api/mail/messages/by-message-id?messageId=%3C%3E')).toBe('Invalid messageId');
    expect(await send('GET', `/api/mail/messages/by-message-id?messageId=${'x'.repeat(1001)}`)).toBe(
      'Invalid messageId',
    );
    expect(await send('GET', '/api/mail/resolve-message')).toBe('Missing ref');
    expect(await send('GET', '/api/mail/resolve-message?ref=x&accountId=1')).toBe('Invalid accountId');
    expect(await send('GET', '/api/mail/category-counts?accountId=1')).toBe('Invalid account id');
    expect(await send('GET', `/api/search?q=${'x'.repeat(501)}`)).toBe('Search query too long');
    expect(await send('GET', `/api/search/contacts?q=${'x'.repeat(101)}`)).toBe('Query too long');
    expect(await send('POST', '/api/mail/messages/bulk-read', {})).toBe('ids array required');
    expect(await send('POST', '/api/mail/messages/bulk-read', { ids: Array(501).fill(ID), read: true })).toBe(
      'Too many ids — maximum 500 per request',
    );
    expect(await send('POST', '/api/mail/messages/bulk-read', { ids: ['x'], read: true })).toBe(
      'Invalid message IDs',
    );
    expect(await send('POST', '/api/mail/messages/bulk-read', { ids: [ID], read: 'yes' })).toBe(
      'read must be a boolean',
    );
    expect(await send('POST', '/api/mail/messages/bulk-delete', { ids: ['x'] })).toBe(
      'Invalid message id format',
    );
    expect(await send('POST', '/api/mail/messages/bulk-move', { ids: [ID] })).toBe(
      'ids array and folder required',
    );
    expect(await send('POST', '/api/mail/messages/bulk-move', { ids: [ID], folder: '' })).toBe(
      'Invalid destination folder',
    );
    const across = '/api/mail/messages/bulk-move-to-account';
    expect(await send('POST', across, { ids: [ID], folder: 'X' })).toBe('ids, accountId and folder required');
    expect(await send('POST', across, { ids: Array(51).fill(ID), accountId: ID, folder: 'X' })).toBe(
      'Too many ids — maximum 50 per request',
    );
    expect(await send('POST', across, { ids: ['x'], accountId: ID, folder: 'X' })).toBe(
      'Invalid message id format',
    );
    expect(await send('POST', across, { ids: [ID], accountId: 'x', folder: 'X' })).toBe('Invalid account id');
    expect(await send('POST', across, { ids: [ID], accountId: ID, folder: '' })).toBe(
      'Invalid destination folder',
    );
    expect(await send('POST', `/api/mail/messages/${ID}/snooze`, {})).toBe('until is required');
    expect(await send('POST', `/api/mail/messages/${ID}/snooze`, { until: '2000-01-01T00:00:00Z' })).toBe(
      'until must be in the future',
    );
    expect(await send('PATCH', `/api/mail/messages/${ID}/category`, { category: 'spam' })).toBe(
      'Invalid category',
    );
    expect(await send('POST', '/api/mail/folders/rename', { accountId: ID, oldPath: 'A' })).toBe(
      'Missing required fields',
    );
    expect(await send('POST', '/api/mail/folders/delete', { accountId: ID, path: 'a\u0001' })).toBe(
      'Invalid folder path',
    );
    expect(await send('POST', '/api/mail/sync-folder', {})).toBe('accountId and folder required');
  });

  it('limits searches to 60 a minute, with Retry-After', async () => {
    const { app, cookie } = await setup();
    for (let i = 0; i < 60; i++) await app.request('/api/search?q=x', { headers: { cookie } });
    const res = await app.request('/api/search/contacts?q=ab', { headers: { cookie } });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('bodyFetchRefusal', () => {
  const coded = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});

  it('answers 503 unreachable for a greeting timeout and the other network failures', () => {
    const errs = [
      coded('Failed to receive greeting from server in required time', 'ETIMEOUT'),
      coded('Failed to receive greeting from server in required time'),
      coded('read ECONNRESET', 'ECONNRESET'),
      coded('connect ETIMEDOUT 10.0.0.1:993', 'ETIMEDOUT'),
      coded('connect ECONNREFUSED 10.0.0.1:993', 'ECONNREFUSED'),
      coded('socket hang up'),
      coded('getaddrinfo ENOTFOUND imap.example.test', 'ENOTFOUND'),
      coded('No connection', 'NoConnection'),
      coded('write EPIPE', 'EPIPE'),
      coded('error:0A000438:SSL routines::tlsv1 alert internal error', 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR'),
      coded('self-signed certificate', 'DEPTH_ZERO_SELF_SIGNED_CERT'),
      Object.assign(new Error('IMAP command timed out: nothing received for 60s'), { name: 'StallError' }),
      new Error('wrapped', { cause: coded('read ECONNRESET', 'ECONNRESET') }),
      new AggregateError([coded('connect ETIMEDOUT', 'ETIMEDOUT')], 'all failed'),
    ];
    for (const err of errs) {
      const r = bodyFetchRefusal(err);
      expect(r?.status, String(err)).toBe(503);
      expect(r?.flag).toEqual({ unreachable: true });
      expect(r?.error).not.toMatch(/timed out/i);
    }
  });

  it('keeps the existing answers first and a plain 500 for anything else', () => {
    expect(bodyFetchRefusal(new Error('THROTTLED'))?.flag).toEqual({ throttled: true });
    expect(bodyFetchRefusal(Object.assign(new Error('x'), { poolExhausted: true }))?.flag).toEqual({
      busy: true,
    });
    expect(bodyFetchRefusal(new Error('Cannot read properties of undefined'))).toBeNull();
    expect(bodyFetchRefusal(new Error('Command failed'))).toBeNull();
  });
});
