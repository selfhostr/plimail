// Images of a body as the native apps load them (feedback 83): with a device token only (`Authorization:
// Bearer plmd_...`, no cookie), and through a client generated from openapi.json, which sends only the query
// parameters the contract declares. Every image URL the server writes must load that way: the signed proxy
// URL of a remote image, and the signature images of the user.
import { readFileSync } from 'node:fs';
import { createLogger } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDevice } from '../auth/deviceTokens.ts';
import { MailRuntime } from '../mail/context.ts';
import { fakeOutbound, PNG } from '../mail/fakeOutbound.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, type TestDeps } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';
import { mailRoutes } from './mail.ts';
import { registerMailSendRoutes } from './mail-send.ts';

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** The document the apps' clients are generated from (CI checks it matches the contract). */
const contractDoc = JSON.parse(
  readFileSync(new URL('../../../../packages/contract/openapi.json', import.meta.url), 'utf8'),
);

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let net: ReturnType<typeof fakeOutbound>;
let token = '';
let messageId = '';

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

beforeEach(async () => {
  await sql`TRUNCATE users, device_tokens CASCADE`.execute(t.db);
  net = fakeOutbound();
  net.dns.set('cdn.example', ['93.184.216.34']);
  net.replies.set('https://cdn.example/logo.png', {
    status: 200,
    headers: { 'content-type': 'image/png' },
    body: PNG,
  });
  deps = createTestDeps({}, t.db);
  (deps as { users: unknown }).users = new PgUserDirectory(t.db, createLogger({ logLevel: 'silent' }));
  ({ app } = createTestApp(deps, {
    routes: [mailRoutes(new MailRuntime(), net.outbound), registerMailSendRoutes],
  }));
  const user = await t.db
    .insertInto('users')
    .values({
      username: 'ann',
      password_hash: 'x',
      preferences: JSON.stringify({ blockRemoteImages: false }),
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const account = await t.pool.query(
    `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Work', 'ann@example.org') RETURNING id`,
    [user.id],
  );
  const message = await t.pool.query(
    `INSERT INTO messages (account_id, folder, uid, message_id, subject, from_email, date, body_html, body_text)
     VALUES ($1, 'INBOX', 1, '<m1@example.org>', 'News', 'news@sender.example', NOW(), $2, 'News')
     RETURNING id`,
    [account.rows[0].id, '<p>News</p><img src="https://cdn.example/logo.png" width="120">'],
  );
  messageId = message.rows[0].id;
  const device = await createDevice(t.db, {
    userId: user.id,
    name: 'iPhone',
    platform: 'ios',
    epoch: 0,
    ip: null,
    now: Date.now(),
    isAdmin: false,
  });
  token = device?.token ?? '';
  expect(token).toMatch(/^plmd_/);
});

const get = (path: string, init: RequestInit = {}) =>
  app.request(path, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });

/** The proxy URLs the body route wrote into the HTML, as the app finds them there. */
async function proxyUrls(): Promise<URL[]> {
  const res = await get(`/api/mail/messages/${messageId}/body`);
  expect(res.status).toBe(200);
  const { html } = await jsonOf(res);
  const found = [...String(html).matchAll(/src="([^"]+\/image\?[^"]+)"/g)].map(
    (m) => new URL((m[1] ?? '').replaceAll('&amp;', '&'), 'http://plimail.invalid'),
  );
  expect(found).toHaveLength(1);
  return found;
}

/** The query parameters openapi.json declares for an operation: all a generated client can send. */
function declaredQuery(path: string): string[] {
  const op = contractDoc.paths[path].get;
  return (op.parameters as { name: string; in: string }[]).filter((p) => p.in === 'query').map((p) => p.name);
}

describe('body images with a device token', () => {
  it('loads a remote image through the signed proxy URL the body wrote', async () => {
    const [url] = await proxyUrls();
    expect(url?.searchParams.get('s')).toMatch(/^[\w-]{32}$/);
    const res = await get(`${url?.pathname}${url?.search}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
  });

  it('loads it through a client generated from openapi.json, which sends only the declared parameters', async () => {
    const [url] = await proxyUrls();
    const declared = declaredQuery('/api/mail/messages/{id}/image');
    const query = new URLSearchParams();
    for (const [key, value] of url?.searchParams ?? []) if (declared.includes(key)) query.set(key, value);
    const res = await get(`${url?.pathname}?${query}`);
    expect(res.status).toBe(200);
  });

  it('refuses the reference without its signature, or with another one, and fetches nothing', async () => {
    const [url] = await proxyUrls();
    const unsigned = new URLSearchParams(url?.search);
    unsigned.delete('s');
    expect((await get(`${url?.pathname}?${unsigned}`)).status).toBe(404);
    unsigned.set('s', 'A'.repeat(32));
    expect((await get(`${url?.pathname}?${unsigned}`)).status).toBe(404);
    expect(net.requests).toHaveLength(0);
  });

  it('serves the signature images of the user to the device', async () => {
    const up = await get('/api/signature-images', {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: PNG_1x1,
    });
    expect(up.status).toBe(201);
    const { url } = await jsonOf(up);
    const res = await get(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
  });
});
