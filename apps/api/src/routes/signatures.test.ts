import { signaturesRoutes } from '@plimail/contract';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { registerSignatureRoutes } from './signatures.ts';

const JSON_HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'Plimail' };
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const ALIAS = '22222222-2222-4222-8222-222222222222';
const OTHER_ACCOUNT = '33333333-3333-4333-8333-333333333333';
const MISSING = '44444444-4444-4444-8444-444444444444';

let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let cookie: string;

function call(method: string, path: string, body?: unknown, who = cookie) {
  return app.request(path, {
    method,
    headers: { ...JSON_HEADERS, cookie: who },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(async () => {
  deps = createTestDeps();
  deps.users.add('u1');
  deps.users.add('u2');
  deps.signatures.addAccount('u1', ACCOUNT, [ALIAS]);
  deps.signatures.addAccount('u2', OTHER_ACCOUNT);
  ({ app } = createTestApp(deps, { routes: [registerSignatureRoutes] }));
  cookie = await loginCookie(deps, { userId: 'u1' });
});

describe('contract', () => {
  it('registers every route of the contract', () => {
    expect(signaturesRoutes).toHaveLength(5);
  });
});

describe('signatures.list and create', () => {
  it('needs a session', async () => {
    const res = await app.request('/api/signatures');
    expect(res.status).toBe(401);
  });

  it('lists nothing for a new user', async () => {
    const res = await call('GET', '/api/signatures');
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual([]);
  });

  it('creates a sanitized, trimmed entry and lists by lowercased name', async () => {
    const a = await call('POST', '/api/signatures', { name: ' beta ', html: '<b>x</b><script>y</script>' });
    expect(a.status).toBe(201);
    const entry = await jsonOf(a);
    expect(entry.name).toBe('beta');
    expect(entry.html).toBe('<b>x</b>');
    await call('POST', '/api/signatures', { name: 'Alpha' });
    const list = await jsonOf(await call('GET', '/api/signatures'));
    expect(list.map((e: { name: string }) => e.name)).toEqual(['Alpha', 'beta']);
    expect(list[0].html).toBe('');
  });

  it('does not show one user the entries of another', async () => {
    await call('POST', '/api/signatures', { name: 'mine' });
    const other = await loginCookie(deps, { userId: 'u2' });
    expect(await jsonOf(await call('GET', '/api/signatures', undefined, other))).toEqual([]);
  });

  it('refuses a missing, blank or too long name and a non-string html', async () => {
    const cases: Array<[unknown, string]> = [
      [{}, 'A signature needs a name'],
      [{ name: 5 }, 'A signature needs a name'],
      [{ name: '   ' }, 'A signature needs a name'],
      [{ name: 'x'.repeat(201) }, 'A signature name may be at most 200 characters'],
      [{ name: 'ok', html: 5 }, 'html must be a string'],
    ];
    for (const [body, error] of cases) {
      const res = await call('POST', '/api/signatures', body);
      expect(res.status).toBe(400);
      expect(await jsonOf(res)).toEqual({ error });
    }
  });

  it('accepts null html as empty and caps the library at 100 entries', async () => {
    for (let i = 0; i < 100; i++) {
      expect((await call('POST', '/api/signatures', { name: `s${i}`, html: null })).status).toBe(201);
    }
    const res = await call('POST', '/api/signatures', { name: 'one more' });
    expect(res.status).toBe(409);
    expect(await jsonOf(res)).toEqual({ error: 'You can keep at most 100 signatures' });
  });
});

describe('signatures.update', () => {
  async function make(html = '<b>one</b>') {
    return (await jsonOf(await call('POST', '/api/signatures', { name: 'sig', html }))) as { id: string };
  }

  it('renames and edits, and an edit reaches the copies, a rename does not', async () => {
    const { id } = await make();
    await call('PUT', '/api/signatures/assignment', { accountId: ACCOUNT, signatureId: id });
    await call('PUT', '/api/signatures/assignment', { accountId: ACCOUNT, aliasId: ALIAS, signatureId: id });
    const renamed = await call('PUT', `/api/signatures/${id}`, { name: 'new' });
    expect(renamed.status).toBe(200);
    expect(deps.signatures.accounts.get(ACCOUNT)?.signature).toBe('<b>one</b>');
    const edited = await call('PUT', `/api/signatures/${id}`, { html: '<i>two</i><script>x</script>' });
    expect((await jsonOf(edited)).html).toBe('<i>two</i>');
    expect(deps.signatures.accounts.get(ACCOUNT)?.signature).toBe('<i>two</i>');
    expect(deps.signatures.aliases.get(ALIAS)?.signature).toBe('<i>two</i>');
  });

  it('stores a NULL copy for an emptied entry', async () => {
    const { id } = await make();
    await call('PUT', '/api/signatures/assignment', { accountId: ACCOUNT, signatureId: id });
    await call('PUT', `/api/signatures/${id}`, { html: null });
    expect(deps.signatures.accounts.get(ACCOUNT)?.signature).toBeNull();
  });

  it('answers the documented 400s and 404s', async () => {
    const { id } = await make();
    const bad: Array<[unknown, string]> = [
      [{}, 'Nothing to update'],
      [{ name: ' ' }, 'A signature needs a name'],
      [{ name: 'x'.repeat(201) }, 'A signature name may be at most 200 characters'],
      [{ html: 3 }, 'html must be a string'],
    ];
    for (const [body, error] of bad) {
      const res = await call('PUT', `/api/signatures/${id}`, body);
      expect(res.status).toBe(400);
      expect(await jsonOf(res)).toEqual({ error });
    }
    for (const missing of [MISSING, 'not-a-uuid']) {
      const res = await call('PUT', `/api/signatures/${missing}`, { name: 'x' });
      expect(res.status).toBe(404);
      expect(await jsonOf(res)).toEqual({ error: 'Signature not found' });
    }
    // A non-UUID id is 404 before any body check.
    for (const body of [{}, { html: 3 }, { name: ' ' }]) {
      const res = await call('PUT', '/api/signatures/not-a-uuid', body);
      expect(res.status).toBe(404);
      expect(await jsonOf(res)).toEqual({ error: 'Signature not found' });
    }
  });

  it('does not let another user edit it', async () => {
    const { id } = await make();
    const other = await loginCookie(deps, { userId: 'u2' });
    expect((await call('PUT', `/api/signatures/${id}`, { name: 'x' }, other)).status).toBe(404);
  });
});

describe('signatures.assign', () => {
  async function make() {
    return (await jsonOf(await call('POST', '/api/signatures', { name: 'sig', html: '<b>hi</b>' }))) as {
      id: string;
    };
  }

  it('assigns to an account and to an alias and reports the copy', async () => {
    const { id } = await make();
    const res = await call('PUT', '/api/signatures/assignment', { accountId: ACCOUNT, signatureId: id });
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({
      accountId: ACCOUNT,
      aliasId: null,
      signatureId: id,
      signature: '<b>hi</b>',
    });
    const alias = await call('PUT', '/api/signatures/assignment', {
      accountId: ACCOUNT,
      aliasId: ALIAS,
      signatureId: id,
    });
    expect((await jsonOf(alias)).aliasId).toBe(ALIAS);
    expect(deps.signatures.aliases.get(ALIAS)?.signatureId).toBe(id);
  });

  it('assigns none with a null or absent signatureId', async () => {
    const { id } = await make();
    await call('PUT', '/api/signatures/assignment', { accountId: ACCOUNT, signatureId: id });
    const res = await call('PUT', '/api/signatures/assignment', { accountId: ACCOUNT });
    expect(await jsonOf(res)).toEqual({
      accountId: ACCOUNT,
      aliasId: null,
      signatureId: null,
      signature: null,
    });
    expect(deps.signatures.accounts.get(ACCOUNT)?.signatureId).toBeNull();
  });

  it('answers 404 in the order account, alias, signature, also for non-UUIDs', async () => {
    const { id } = await make();
    const cases: Array<[unknown, string]> = [
      [{}, 'Account not found'],
      [{ accountId: 'nope', aliasId: 'nope', signatureId: 'nope' }, 'Account not found'],
      [{ accountId: OTHER_ACCOUNT, signatureId: id }, 'Account not found'],
      [{ accountId: ACCOUNT, aliasId: 'nope', signatureId: 'nope' }, 'Alias not found'],
      [{ accountId: ACCOUNT, aliasId: MISSING }, 'Alias not found'],
      [{ accountId: ACCOUNT, signatureId: 'nope' }, 'Signature not found'],
      [{ accountId: ACCOUNT, signatureId: MISSING }, 'Signature not found'],
    ];
    for (const [body, error] of cases) {
      const res = await call('PUT', '/api/signatures/assignment', body);
      expect(res.status, JSON.stringify(body)).toBe(404);
      expect(await jsonOf(res)).toEqual({ error });
    }
  });

  it('names the entry before the alias before the account when several are missing', async () => {
    const { id } = await make();
    const cases: Array<[unknown, string]> = [
      [{ accountId: OTHER_ACCOUNT, signatureId: MISSING }, 'Signature not found'],
      [{ accountId: MISSING, signatureId: MISSING }, 'Signature not found'],
      [{ accountId: MISSING, aliasId: ALIAS, signatureId: id }, 'Alias not found'],
      [{ accountId: OTHER_ACCOUNT, aliasId: ALIAS }, 'Alias not found'],
    ];
    for (const [body, error] of cases) {
      const res = await call('PUT', '/api/signatures/assignment', body);
      expect(res.status, JSON.stringify(body)).toBe(404);
      expect(await jsonOf(res)).toEqual({ error });
    }
  });

  it('reports a bad name before a non-string html, as the old library did', async () => {
    const { id } = await make();
    const long = 'x'.repeat(201);
    for (const [method, path] of [
      ['POST', '/api/signatures'],
      ['PUT', `/api/signatures/${id}`],
    ] as const) {
      const res = await call(method, path, { name: long, html: 3 });
      expect(res.status).toBe(400);
      expect(await jsonOf(res)).toEqual({ error: 'A signature name may be at most 200 characters' });
    }
    const blank = await call('PUT', `/api/signatures/${id}`, { name: ' ', html: 3 });
    expect(await jsonOf(blank)).toEqual({ error: 'A signature needs a name' });
  });

  it('is not read as an id by PUT /:id', async () => {
    const res = await call('PUT', '/api/signatures/assignment', { accountId: ACCOUNT });
    expect(res.status).toBe(200);
  });
});

describe('signatures.delete', () => {
  it('deletes and unassigns everywhere', async () => {
    const { id } = (await (
      await call('POST', '/api/signatures', { name: 's', html: '<b>x</b>' })
    ).json()) as { id: string };
    await call('PUT', '/api/signatures/assignment', { accountId: ACCOUNT, signatureId: id });
    await call('PUT', '/api/signatures/assignment', { accountId: ACCOUNT, aliasId: ALIAS, signatureId: id });
    const res = await call('DELETE', `/api/signatures/${id}`);
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toEqual({ ok: true });
    expect(deps.signatures.accounts.get(ACCOUNT)).toMatchObject({ signatureId: null, signature: null });
    expect(deps.signatures.aliases.get(ALIAS)).toMatchObject({ signatureId: null, signature: null });
    expect(await jsonOf(await call('GET', '/api/signatures'))).toEqual([]);
  });

  it('answers 404 for a missing, foreign or non-UUID id', async () => {
    const { id } = (await jsonOf(await call('POST', '/api/signatures', { name: 's' }))) as { id: string };
    const other = await loginCookie(deps, { userId: 'u2' });
    for (const [target, who] of [
      [MISSING, cookie],
      ['nope', cookie],
      [id, other],
    ] as const) {
      const res = await call('DELETE', `/api/signatures/${target}`, undefined, who);
      expect(res.status).toBe(404);
      expect(await jsonOf(res)).toEqual({ error: 'Signature not found' });
    }
  });
});

describe('ids the old backend accepted', () => {
  it('assigns to an account whose id is a UUID shape without a version nibble', async () => {
    const odd = '11111111-1111-1111-1111-111111111111';
    deps.signatures.addAccount('u1', odd);
    const made = await jsonOf(await call('POST', '/api/signatures', { name: 'Work', html: '<b>x</b>' }));
    const res = await call('PUT', '/api/signatures/assignment', { accountId: odd, signatureId: made.id });
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toMatchObject({ accountId: odd, signatureId: made.id });
  });
});
