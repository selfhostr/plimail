import { bindCredentials, CarddavClient, CarddavConflictError, type SyncState } from '@plimail/carddav';
import { davRoutes } from '@plimail/contract';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { MemoryRateLimiter } from '../auth/limits.ts';
import { addUser } from '../calendar/testDb.ts';
import { deleteContact } from '../contacts/store.ts';
import { createKit, type Kit } from '../contacts/testkit.ts';
import { registerAuthRoutes } from '../routes/auth.ts';
import { createTestApp } from '../testing.ts';
import { multigetHrefs, sentSyncToken } from './index.ts';

let kit: Kit;
let clock = 1_000_000;
let bookId: string;
beforeAll(async () => {
  kit = await createKit(() => clock);
  kit.deps.auth.limiter = new MemoryRateLimiter(() => clock);
  await kit.pg.db
    .updateTable('users')
    .set({ password_hash: await bcrypt.hash('s3cret', 4) })
    .where('id', '=', kit.userId)
    .execute();
});
afterAll(() => kit.pg.close());
beforeEach(async () => {
  await kit.pg.db.deleteFrom('contacts').execute();
  await kit.pg.db.deleteFrom('system_settings').execute();
  await kit.pg.db.updateTable('users').set({ totp_enabled: false }).execute();
  clock += 24 * 3600_000;
  const book = await kit.pg.db
    .insertInto('address_books')
    .values({ user_id: kit.userId, name: 'Personal' })
    .onConflict((oc) => oc.columns(['user_id', 'name']).doNothing())
    .returning('id')
    .executeTakeFirst();
  bookId =
    book?.id ??
    (
      await kit.pg.db
        .selectFrom('address_books')
        .select('id')
        .where('user_id', '=', kit.userId)
        .executeTakeFirstOrThrow()
    ).id;
});

const basic = (user = 'ann', pass = 's3cret') => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
const dav = (
  method: string,
  path: string,
  init: { headers?: Record<string, string>; body?: string; auth?: string | null } = {},
) =>
  kit.app.request(path, {
    method,
    body: init.body,
    headers: {
      ...(init.auth === null ? {} : { authorization: init.auth ?? basic() }),
      ...init.headers,
    },
  });
const cardPath = (uid: string, book = bookId) => `/carddav/${kit.userId}/${book}/${uid}.vcf`;
const card = (uid: string, email: string, extra = '') =>
  `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${uid}\r\nEMAIL;TYPE=WORK:${email}\r\n${extra}END:VCARD\r\n`;
const contract = (id: string) => {
  const r = davRoutes.find((x) => x.id === id);
  if (!r) throw new Error(id);
  return r as { responseHeaders?: Record<number, { safeParse(v: unknown): { success: boolean } }> };
};
const token = async () =>
  (
    await kit.pg.db
      .selectFrom('address_books')
      .select('sync_token')
      .where('id', '=', bookId)
      .executeTakeFirstOrThrow()
  ).sync_token;

describe('discovery', () => {
  test('well-known redirects every method, without credentials', async () => {
    const want = contract('dav.wellKnownGet').responseHeaders?.[308];
    for (const m of ['GET', 'PROPFIND', 'POST']) {
      const res = await dav(m, '/.well-known/carddav', { auth: null });
      expect(res.status).toBe(308);
      expect(res.headers.get('location')).toBe('/carddav/');
      expect(want?.safeParse({ location: res.headers.get('location') }).success).toBe(true);
    }
  });

  test('OPTIONS announces the verbs after auth', async () => {
    const res = await dav('OPTIONS', '/carddav/');
    expect(res.status).toBe(200);
    const headers = contract('dav.options').responseHeaders?.[200];
    expect(headers?.safeParse({ allow: res.headers.get('allow'), dav: res.headers.get('dav') }).success).toBe(
      true,
    );
    expect((await dav('OPTIONS', '/carddav/', { auth: null })).status).toBe(401);
  });

  test('PROPFIND root, principal and book (depth 0 and 1)', async () => {
    const root = await dav('PROPFIND', '/carddav/');
    expect(root.status).toBe(207);
    expect(await root.text()).toContain(`<D:current-user-principal><D:href>/carddav/${kit.userId}/</D:href>`);

    const principal = await (await dav('PROPFIND', `/carddav/${kit.userId}/`)).text();
    expect(principal).toContain(`<C:addressbook-home-set><D:href>/carddav/${kit.userId}/${bookId}/</D:href>`);

    await dav('PUT', cardPath('c1'), { body: card('c1', 'one@example.org') });
    const shallow = await dav('PROPFIND', `/carddav/${kit.userId}/${bookId}/`);
    expect(shallow.status).toBe(207);
    const shallowXml = await shallow.text();
    expect(shallowXml).toContain('<C:addressbook/>');
    expect(shallowXml).toContain(`<CS:getctag>${await token()}</CS:getctag>`);
    expect(shallowXml).not.toContain('c1.vcf');
    const deep = await (
      await dav('PROPFIND', `/carddav/${kit.userId}/${bookId}/`, { headers: { depth: '1' } })
    ).text();
    expect(deep).toMatch(/c1\.vcf<\/D:href>/);
    expect(deep).toMatch(/<D:getetag>"[0-9a-f]{32}"<\/D:getetag>/);
    expect(deep).toContain('text/vcard;charset=utf-8');
  });

  test('collection paths answer without their trailing slash too (Express routing was not strict)', async () => {
    expect((await dav('PROPFIND', '/carddav')).status).toBe(207);
    expect((await dav('PROPFIND', `/carddav/${kit.userId}`)).status).toBe(207);
    expect((await dav('PROPFIND', `/carddav/${kit.userId}/${bookId}`)).status).toBe(207);
    expect((await dav('REPORT', `/carddav/${kit.userId}/${bookId}`, { body: '<x/>' })).status).toBe(207);
    expect((await dav('PROPFIND', '/carddav', { auth: null })).status).toBe(401);
  });

  test('another user id is 403, an unknown or malformed book is 404', async () => {
    expect((await dav('PROPFIND', '/carddav/other-user/')).status).toBe(403);
    expect((await dav('PROPFIND', `/carddav/other/${bookId}/`)).status).toBe(403);
    expect(
      (await dav('PROPFIND', `/carddav/${kit.userId}/00000000-0000-4000-8000-000000000000/`)).status,
    ).toBe(404);
    expect((await dav('PROPFIND', `/carddav/${kit.userId}/nope/`)).status).toBe(404);
    const other = await addUser(kit.pg.db, `other-${Math.random()}`);
    const foreign = await kit.pg.db
      .insertInto('address_books')
      .values({ user_id: other })
      .returning('id')
      .executeTakeFirstOrThrow();
    expect((await dav('PROPFIND', `/carddav/${kit.userId}/${foreign.id}/`)).status).toBe(404);
    expect((await dav('PUT', cardPath('x', foreign.id), { body: card('x', 'x@example.org') })).status).toBe(
      404,
    );
  });
});

describe('cards', () => {
  test('PUT creates (201), updates (204), GET and REPORT see it, the token moves', async () => {
    const t0 = await token();
    const body = card('c1', 'One@Example.org', 'NOTE:hello\r\n');
    const created = await dav('PUT', cardPath('c1'), { body });
    expect(created.status).toBe(201);
    const etag = created.headers.get('etag');
    expect(etag).toMatch(/^"[0-9a-f]{32}"$/);
    expect(await token()).not.toBe(t0);
    const row = await kit.pg.db
      .selectFrom('contacts')
      .selectAll()
      .where('uid', '=', 'c1')
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      primary_email: 'one@example.org',
      notes: 'hello',
      is_auto: false,
      vcard: body,
    });

    const got = await dav('GET', cardPath('c1'));
    expect(got.status).toBe(200);
    expect(got.headers.get('content-type')).toBe('text/vcard;charset=utf-8');
    expect(got.headers.get('etag')).toBe(etag);
    expect(await got.text()).toBe(body);
    expect((await dav('GET', cardPath('missing'))).status).toBe(404);

    const t1 = await token();
    const changed = card('c1', 'one@example.org', 'NOTE:changed\r\n');
    const updated = await dav('PUT', cardPath('c1'), { body: changed, headers: { 'if-match': etag ?? '' } });
    expect(updated.status).toBe(204);
    expect(updated.headers.get('etag')).not.toBe(etag);
    expect(await token()).not.toBe(t1);

    const report = await dav('REPORT', `/carddav/${kit.userId}/${bookId}/`, {
      body: '<C:addressbook-query xmlns:C="urn:ietf:params:xml:ns:carddav"/>',
    });
    const text = await report.text();
    expect(report.status).toBe(207);
    expect(text).toContain('NOTE:changed');
    expect(text).toContain('xmlns:CS=');
    expect(text).not.toContain('<D:sync-token>');
    const sync = await (
      await dav('REPORT', `/carddav/${kit.userId}/${bookId}/`, {
        body: '<D:sync-collection xmlns:D="DAV:"/>',
      })
    ).text();
    expect(sync).not.toContain('xmlns:CS=');
    expect(sync).toMatch(new RegExp(`<D:sync-token>${await token()}</D:sync-token></D:multistatus>$`));
  });

  test('If-Match: stale etag 412, star passes; duplicate email 409; empty or non-vCard body 400', async () => {
    await dav('PUT', cardPath('a'), { body: card('a', 'a@example.org') });
    expect(
      (
        await dav('PUT', cardPath('a'), {
          body: card('a', 'a@example.org', 'NOTE:x\r\n'),
          headers: { 'if-match': '"stale"' },
        })
      ).status,
    ).toBe(412);
    expect(
      (
        await dav('PUT', cardPath('a'), {
          body: card('a', 'a@example.org', 'NOTE:x\r\n'),
          headers: { 'if-match': '*' },
        })
      ).status,
    ).toBe(204);
    expect((await dav('PUT', cardPath('b'), { body: card('b', 'A@example.org') })).status).toBe(409);
    expect((await dav('PUT', cardPath('b'), { body: '  ' })).status).toBe(400);
    expect((await dav('PUT', cardPath('b'), { body: 'hello' })).status).toBe(400);
    expect(await kit.pg.db.selectFrom('contacts').select('uid').execute()).toEqual([{ uid: 'a' }]);
  });

  test('a body over 50 MiB is 413', async () => {
    const res = await dav('PUT', cardPath('big'), {
      body: card('big', 'big@example.org'),
      headers: { 'content-length': String(50 * 1024 * 1024 + 1) },
    });
    expect(res.status).toBe(413);
  });

  test('KIND:group is accepted and never creates a contact or fails', async () => {
    const group =
      'BEGIN:VCARD\r\nVERSION:4.0\r\nKIND:group\r\nUID:g1\r\nFN:Team\r\nMEMBER:urn:uuid:abc\r\nEND:VCARD\r\n';
    const res = await dav('PUT', cardPath('g1'), { body: group });
    expect([201, 204]).toContain(res.status);
    expect(await kit.pg.db.selectFrom('contacts').select('id').execute()).toEqual([]);
  });

  test('DELETE removes the card, 404 when absent; a stale If-Match is 412 and keeps it', async () => {
    const etag = (await dav('PUT', cardPath('d1'), { body: card('d1', 'd@example.org') })).headers.get(
      'etag',
    );
    const t = await token();
    expect((await dav('DELETE', cardPath('d1'), { headers: { 'if-match': '"stale"' } })).status).toBe(412);
    expect(await token()).toBe(t);
    expect((await dav('DELETE', cardPath('d1'), { headers: { 'if-match': etag ?? '' } })).status).toBe(204);
    expect(await token()).not.toBe(t);
    expect((await dav('DELETE', cardPath('d1'))).status).toBe(404);
    expect((await dav('DELETE', cardPath('d1'), { headers: { 'if-match': etag ?? '' } })).status).toBe(404);
    await dav('PUT', cardPath('d2'), { body: card('d2', 'd2@example.org') });
    expect((await dav('DELETE', cardPath('d2'))).status).toBe(204);
  });

  test('If-None-Match: * creates only; If-Match on a missing card is 412 and never brings it back', async () => {
    const create = { body: card('n1', 'n@example.org'), headers: { 'if-none-match': '*' } };
    const first = await dav('PUT', cardPath('n1'), create);
    expect(first.status).toBe(201);
    expect((await dav('PUT', cardPath('n1'), create)).status).toBe(412);
    const etag = first.headers.get('etag') ?? '';
    expect((await dav('DELETE', cardPath('n1'))).status).toBe(204);
    const t = await token();
    for (const ifMatch of [etag, '*']) {
      const res = await dav('PUT', cardPath('n1'), {
        body: card('n1', 'n@example.org'),
        headers: { 'if-match': ifMatch },
      });
      expect(res.status).toBe(412);
    }
    expect(await token()).toBe(t);
    expect(await kit.pg.db.selectFrom('contacts').select('uid').execute()).toEqual([]);
  });

  test('two updates from the same etag: the second is 412 (no lost update)', async () => {
    const etag =
      (await dav('PUT', cardPath('r1'), { body: card('r1', 'r@example.org') })).headers.get('etag') ?? '';
    const [a, b] = await Promise.all(
      ['NOTE:a\r\n', 'NOTE:b\r\n'].map((note) =>
        dav('PUT', cardPath('r1'), {
          body: card('r1', 'r@example.org', note),
          headers: { 'if-match': etag },
        }),
      ),
    );
    expect([a?.status, b?.status].sort()).toEqual([204, 412]);
  });

  test('a stored card with a photo reaches photo_data', async () => {
    await dav('PUT', cardPath('p1'), {
      body: card('p1', 'p@example.org', 'PHOTO;ENCODING=b;TYPE=PNG:AAAA\r\n'),
    });
    const row = await kit.pg.db
      .selectFrom('contacts')
      .select('photo_data')
      .where('uid', '=', 'p1')
      .executeTakeFirstOrThrow();
    expect(row.photo_data).toBe('data:image/png;base64,AAAA');
  });
});

describe('auth', () => {
  test('401 with the exact challenge for a missing, malformed, unknown or wrong credential', async () => {
    const want = contract('dav.propfindRoot').responseHeaders?.[401];
    for (const auth of [
      null,
      'Bearer x',
      `Basic ${Buffer.from('nocolon').toString('base64')}`,
      basic('nobody', 'x'),
      basic('ann', 'wrong'),
    ]) {
      const res = await dav('PROPFIND', '/carddav/', { auth });
      expect(res.status).toBe(401);
      expect(want?.safeParse({ 'www-authenticate': res.headers.get('www-authenticate') }).success).toBe(true);
    }
  });

  test('403 for TOTP, required MFA and SSO-only sign-in (before the password)', async () => {
    await kit.pg.db.updateTable('users').set({ totp_enabled: true }).execute();
    const totp = await dav('PROPFIND', '/carddav/');
    expect(totp.status).toBe(403);
    expect(await totp.text()).toContain('Two-factor');
    expect((await dav('PROPFIND', '/carddav/', { auth: basic('ann', 'wrong') })).status).toBe(401);
    await kit.pg.db.updateTable('users').set({ totp_enabled: false }).execute();

    await kit.pg.db
      .insertInto('system_settings')
      .values({ key: 'mfa_enforcement', value: 'required' })
      .execute();
    expect((await dav('PROPFIND', '/carddav/')).status).toBe(403);
    // Unless an administrator is preparing their account.
    await kit.pg.pool.query('INSERT INTO user_mfa_exemptions (user_id) SELECT id FROM users');
    expect((await dav('PROPFIND', '/carddav/')).status).toBe(207);
    await kit.pg.pool.query('DELETE FROM user_mfa_exemptions');
    await kit.pg.db.deleteFrom('system_settings').execute();

    await kit.pg.db
      .insertInto('system_settings')
      .values({ key: 'internal_auth_disabled', value: 'true' })
      .execute();
    const sso = await dav('PROPFIND', '/carddav/', { auth: basic('ann', 'wrong') });
    expect(sso.status).toBe(403);
    expect(await sso.text()).toContain('SSO');
  });

  test('429 with Retry-After once wrong passwords spend the login budget; a right one hands the slot back', async () => {
    await kit.pg.db
      .insertInto('system_settings')
      .values([{ key: 'auth_max_attempts', value: '3' }])
      .execute();
    for (let i = 0; i < 20; i++) {
      expect((await dav('PROPFIND', '/carddav/')).status).toBe(207);
    }
    for (let i = 0; i < 3; i++)
      expect((await dav('PROPFIND', '/carddav/', { auth: basic('ann', 'bad') })).status).toBe(401);
    const limited = await dav('PROPFIND', '/carddav/', { auth: basic('ann', 'bad') });
    expect(limited.status).toBe(429);
    const want = contract('dav.propfindRoot').responseHeaders?.[429];
    expect(want?.safeParse({ 'retry-after': limited.headers.get('retry-after') }).success).toBe(true);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  test('the per-IP ceiling is 500 requests per window', async () => {
    clock += 3600_000 * 24;
    let last = 0;
    for (let i = 0; i < 501; i++)
      last = (await dav('OPTIONS', '/carddav/', { auth: null })).status === 429 ? 429 : 0;
    expect(last).toBe(429);
    clock += 16 * 60_000;
    expect((await dav('OPTIONS', '/carddav/', { auth: null })).status).toBe(401);
  });
});

describe('login budget shared with the web sign-in', () => {
  const ADDR = '203.0.113.7';
  const webLogin = (password: string, xff = ADDR) =>
    createTestApp(kit.deps, { routes: [registerAuthRoutes], now: () => clock }).app.request(
      '/api/auth/login',
      {
        method: 'POST',
        headers: {
          'X-Requested-With': 'Plimail',
          'Content-Type': 'application/json',
          'X-Forwarded-For': xff,
        },
        body: JSON.stringify({ username: 'ann', password }),
      },
    );
  const davFrom = (password: string, xff = ADDR) =>
    dav('PROPFIND', '/carddav/', { auth: basic('ann', password), headers: { 'X-Forwarded-For': xff } });
  const budget = async (max: string) => {
    await kit.pg.db.insertInto('system_settings').values({ key: 'auth_max_attempts', value: max }).execute();
  };
  const events = () =>
    kit.pg.db.selectFrom('auth_events').select(['event_type', 'username', 'ip', 'success']).execute();

  test('wrong CardDAV passwords spend the web budget, and the web 429 carries Retry-After', async () => {
    await budget('3');
    for (let i = 0; i < 3; i++) expect((await davFrom('bad')).status).toBe(401);
    const web = await webLogin('s3cret');
    expect(web.status).toBe(429);
    expect(Number(web.headers.get('retry-after'))).toBeGreaterThan(0);
    const limited = await davFrom('s3cret');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  test('wrong web passwords spend the CardDAV budget', async () => {
    await budget('3');
    for (let i = 0; i < 3; i++) expect((await webLogin('bad')).status).toBe(401);
    expect((await davFrom('s3cret')).status).toBe(429);
  });

  test('a forged left X-Forwarded-For entry does not pick the address', async () => {
    await budget('3');
    for (let i = 0; i < 3; i++) expect((await davFrom('bad', `10.0.0.${i}, ${ADDR}`)).status).toBe(401);
    expect((await davFrom('s3cret', `10.9.9.9, ${ADDR}`)).status).toBe(429);
    expect((await davFrom('s3cret', '203.0.113.99')).status).toBe(207);
  });

  test('a failure is written to auth_events as carddav_auth_fail, a success is not', async () => {
    await kit.pg.db.deleteFrom('auth_events').execute();
    expect((await davFrom('s3cret')).status).toBe(207);
    expect((await davFrom('bad')).status).toBe(401);
    // The failure is written after the answer, in the background: wait for it, not for a fixed delay.
    await vi.waitFor(async () => {
      expect(await events()).toEqual([
        { event_type: 'carddav_auth_fail', username: 'ann', ip: ADDR, success: false },
      ]);
    });
  });

  test('the username is matched like the web does: case and spaces ignored', async () => {
    const res = await dav('PROPFIND', '/carddav/', { auth: basic(' Ann ', 's3cret') });
    expect(res.status).toBe(207);
  });
});

describe('sync-collection (RFC 6578) and multiget', () => {
  const bookUrl = () => `/carddav/${kit.userId}/${bookId}/`;
  const syncBody = (t: string, prefix = 'D') =>
    `<?xml version="1.0"?><${prefix}:sync-collection xmlns:${prefix}="DAV:"><${prefix}:sync-token>${t}</${prefix}:sync-token>` +
    `<${prefix}:sync-level>1</${prefix}:sync-level><${prefix}:prop><${prefix}:getetag/></${prefix}:prop></${prefix}:sync-collection>`;
  const sync = (t: string, prefix = 'D') => dav('REPORT', bookUrl(), { body: syncBody(t, prefix) });
  const tokenOf = (xmlText: string) =>
    /<D:sync-token>([^<]*)<\/D:sync-token><\/D:multistatus>$/.exec(xmlText)?.[1] ?? '';
  const hrefsOf = (xmlText: string) =>
    [...xmlText.matchAll(/<D:href>([^<]*)<\/D:href>/g)].map((m) => m[1] ?? '');
  const put = (uid: string, extra = '') =>
    dav('PUT', cardPath(uid), { body: card(uid, `${uid}@example.org`, extra) });

  /** What a DAVx5 or iOS client does: incremental sync, and a full one when the token is refused. */
  async function clientSync(state: { token: string; cards: Set<string> }) {
    let res = await sync(state.token);
    if (res.status === 403) {
      expect(await res.text()).toContain('<D:valid-sync-token/>');
      res = await sync('');
      const text = await res.text();
      state.cards = new Set(hrefsOf(text));
      state.token = tokenOf(text);
      return;
    }
    expect(res.status).toBe(207);
    const text = await res.text();
    for (const href of hrefsOf(text)) state.cards.add(href);
    state.token = tokenOf(text);
  }

  test('an initial sync (empty or self-closing token) lists every card with the current token', async () => {
    await put('s1');
    await put('s2');
    for (const body of [
      syncBody(''),
      '<D:sync-collection xmlns:D="DAV:"><D:sync-token/><D:sync-level>1</D:sync-level></D:sync-collection>',
    ]) {
      const res = await dav('REPORT', bookUrl(), { body });
      const text = await res.text();
      expect(res.status).toBe(207);
      expect(hrefsOf(text).sort()).toEqual([cardPath('s1'), cardPath('s2')]);
      expect(tokenOf(text)).toBe(await token());
    }
  });

  test('the current token answers an empty diff with the same token', async () => {
    await put('s1');
    const t = await token();
    const res = await sync(t);
    const text = await res.text();
    expect(res.status).toBe(207);
    expect(hrefsOf(text)).toEqual([]);
    expect(tokenOf(text)).toBe(t);
  });

  test('an old, unknown or foreign token fails DAV:valid-sync-token (403), whatever the prefix', async () => {
    await put('s1');
    const old = await token();
    await put('s2');
    for (const [t, prefix] of [
      [old, 'D'],
      [old, 'd'],
      ['http://example.org/not-ours', 'D'],
    ] as const) {
      const res = await sync(t, prefix);
      expect(res.status).toBe(403);
      expect(res.headers.get('content-type')).toContain('application/xml');
      expect(await res.text()).toMatch(/<D:error xmlns:D="DAV:"><D:valid-sync-token\/><\/D:error>$/);
    }
  });

  test('add, update and delete, then a sync with the old token: the client ends with the server set', async () => {
    await put('keep');
    await put('change');
    await put('remove');
    const state = { token: '', cards: new Set<string>() };
    await clientSync(state);
    expect([...state.cards].sort()).toEqual([cardPath('change'), cardPath('keep'), cardPath('remove')]);

    await put('added');
    await put('change', 'NOTE:new\r\n');
    expect((await dav('DELETE', cardPath('remove'))).status).toBe(204);
    // A delete through the REST API (the web) reaches DAV clients too.
    const keep = await kit.pg.db
      .selectFrom('contacts')
      .select('id')
      .where('uid', '=', 'keep')
      .executeTakeFirstOrThrow();
    expect(await deleteContact(kit.pg.db, kit.userId, keep.id)).toBe(true);

    await clientSync(state);
    expect([...state.cards].sort()).toEqual([cardPath('added'), cardPath('change')]);
    expect(state.token).toBe(await token());
    // Nothing changed since: the next sync is an empty diff.
    const again = await sync(state.token);
    expect(again.status).toBe(207);
    expect(hrefsOf(await again.text())).toEqual([]);
  });

  test('a token is only handed out with the cards it covers (book read before cards)', async () => {
    await put('s1');
    const res = await sync('');
    const text = await res.text();
    const handed = tokenOf(text);
    await put('s2');
    // The token from before the second write cannot be taken for the newer state.
    expect(handed).not.toBe(await token());
    expect((await sync(handed)).status).toBe(403);
  });

  test('addressbook-multiget returns the asked cards only, and 404 for a gone one', async () => {
    await put('m1');
    await put('m2');
    await put('m3');
    expect((await dav('DELETE', cardPath('m3'))).status).toBe(204);
    const absolute = `https://mail.example.org${cardPath('m2')}`;
    const body =
      '<C:addressbook-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">' +
      `<D:prop><D:getetag/><C:address-data/></D:prop><D:href>${cardPath('m1')}</D:href>` +
      `<D:href>${absolute}</D:href><D:href>${cardPath('m3')}</D:href></C:addressbook-multiget>`;
    const res = await dav('REPORT', bookUrl(), { body });
    const text = await res.text();
    expect(res.status).toBe(207);
    expect(hrefsOf(text)).toEqual([cardPath('m1'), absolute, cardPath('m3')]);
    expect(text).toContain('UID:m1');
    expect(text).toContain('UID:m2');
    expect(text).toContain(
      `<D:response><D:href>${cardPath('m3')}</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>`,
    );
  });
});

describe('multiget limits', () => {
  const bookUrl = () => `/carddav/${kit.userId}/${bookId}/`;
  const multiget = (hrefs: string) =>
    dav('REPORT', bookUrl(), { body: `<C:addressbook-multiget>${hrefs}</C:addressbook-multiget>` });

  test('an href sent many times is answered once', async () => {
    await dav('PUT', cardPath('once'), { body: card('once', 'once@example.org') });
    const text = await (await multiget(`<D:href>${cardPath('once')}</D:href>`.repeat(500))).text();
    expect(text.match(/<D:response>/g)).toHaveLength(1);
  });

  test('many spellings of one large card stop at the total, with a 507 for the rest', async () => {
    const note = `NOTE:${'&'.repeat(4_000_000)}\r\n`;
    expect(
      (await dav('PUT', cardPath('large'), { body: card('large', 'large@example.org', note) })).status,
    ).toBe(201);
    const hrefs = Array.from(
      { length: 30 },
      (_, i) => `<D:href>http://h${i}.test${cardPath('large')}</D:href>`,
    );
    const res = await multiget(hrefs.join(''));
    const text = await res.text();
    expect(res.status).toBe(207);
    expect(text.match(/<D:response>/g)).toHaveLength(30);
    expect(text).toContain('507 Insufficient Storage');
    expect(text.length).toBeLessThan(130_000_000);
  });

  test('a body over 4 MiB is 413, and elements left open are read in one pass', async () => {
    expect((await multiget(' '.repeat(4 * 1024 * 1024))).status).toBe(413);
    for (const open of ['<href>', '<D:href x', '<sync-token>', '<sync-token x']) {
      const since = performance.now();
      const body = open.repeat(300_000);
      expect(multigetHrefs(body)).toEqual([]);
      expect(sentSyncToken(body)).toBe('');
      expect(performance.now() - since).toBeLessThan(3000);
    }
    expect(
      multigetHrefs('<a:href a="1"> /x&amp;y.vcf </a:href\n><href>/z.vcf</href><href>/z.vcf</href>'),
    ).toEqual(['/x&y.vcf', '/z.vcf']);
  });
});

describe('a real CardDAV client (@plimail/carddav, the DAVx5 flow) against this server', () => {
  const ORIGIN = 'http://dav.test';
  const client = new CarddavClient({
    fetch: async (url, init) => kit.app.request(url, init),
    validateHost: async () => null,
  });
  const creds = () => bindCredentials(ORIGIN, { username: 'ann', password: 's3cret', allowPrivate: true });
  const bookUrl = () => `${ORIGIN}/carddav/${kit.userId}/${bookId}/`;
  const url = (uid: string) => `${ORIGIN}${cardPath(uid)}`;
  const names = (urls: string[]) => urls.map((u) => u.replace(/^.*\/([^/]+)\.vcf$/, '$1')).sort();

  test('sync, then add, update and delete on the server: the next sync sees all three', async () => {
    await dav('PUT', cardPath('a'), { body: card('a', 'a@example.org') });
    await dav('PUT', cardPath('b'), { body: card('b', 'b@example.org') });
    await dav('PUT', cardPath('c'), { body: card('c', 'c@example.org') });
    const first = await client.syncAddressBook(bookUrl(), null, creds());
    expect(first.method).toBe('sync-collection');
    expect(names(first.changed.map((x) => x.url))).toEqual(['a', 'b', 'c']);
    expect(first.removed).toEqual([]);

    // Nothing changed: an empty diff.
    const idle = await client.syncAddressBook(bookUrl(), first.state, creds());
    expect(idle.changed).toEqual([]);
    expect(idle.removed).toEqual([]);

    await dav('PUT', cardPath('d'), { body: card('d', 'd@example.org') });
    await dav('PUT', cardPath('b'), { body: card('b', 'b@example.org', 'NOTE:new\r\n') });
    await dav('DELETE', cardPath('c'));
    const next = await client.syncAddressBook(bookUrl(), idle.state, creds());
    expect(next.method).toBe('sync-collection');
    expect(names(next.changed.map((x) => x.url))).toEqual(['b', 'd']);
    expect(names(next.removed)).toEqual(['c']);
    expect(next.changed.find((x) => x.url.endsWith('/b.vcf'))?.vcard).toContain('NOTE:new');
    expect(Object.keys(next.state.cards).length).toBe(3);
  });

  test('client writes are conditional: a stale update or delete is a conflict, a create never replaces', async () => {
    const created = await client.createCard(bookUrl(), card('w1', 'w@example.org'), creds(), { uid: 'w1' });
    const stale = created.etag ?? '';
    await dav('PUT', cardPath('w1'), { body: card('w1', 'w@example.org', 'NOTE:other device\r\n') });
    await expect(
      client.updateCard(url('w1'), card('w1', 'w@example.org', 'NOTE:mine\r\n'), stale, creds()),
    ).rejects.toBeInstanceOf(CarddavConflictError);
    await expect(client.deleteCard(url('w1'), stale, creds())).rejects.toBeInstanceOf(CarddavConflictError);
    await expect(
      client.createCard(bookUrl(), card('w1', 'w@example.org'), creds(), { uid: 'w1' }),
    ).rejects.toThrow();
    const got = await dav('GET', cardPath('w1'));
    expect(await got.text()).toContain('NOTE:other device');
  });

  test('a card deleted on the web leaves the client, and its stale edit cannot bring it back', async () => {
    await dav('PUT', cardPath('x'), { body: card('x', 'x@example.org') });
    await dav('PUT', cardPath('y'), { body: card('y', 'y@example.org') });
    const first = await client.syncAddressBook(bookUrl(), null, creds());
    const state: SyncState = first.state;
    const x = await kit.pg.db
      .selectFrom('contacts')
      .select(['id', 'etag'])
      .where('uid', '=', 'x')
      .executeTakeFirstOrThrow();
    expect(await deleteContact(kit.pg.db, kit.userId, x.id)).toBe(true);
    await expect(
      client.updateCard(url('x'), card('x', 'x@example.org', 'NOTE:late\r\n'), x.etag, creds()),
    ).rejects.toThrow();
    expect(await kit.pg.db.selectFrom('contacts').select('uid').where('uid', '=', 'x').execute()).toEqual([]);
    const next = await client.syncAddressBook(bookUrl(), state, creds());
    expect(names(next.removed)).toEqual(['x']);
    expect(names(Object.keys(next.state.cards))).toEqual(['y']);
  });
});
