import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createKit, type Kit } from '../contacts/testkit.ts';

let kit: Kit;
beforeAll(async () => {
  kit = await createKit();
});
afterAll(() => kit.pg.close());
beforeEach(async () => {
  await kit.pg.db.deleteFrom('contacts').execute();
  kit.deps.calendar.publicFetch.seen.length = 0;
  kit.deps.calendar.publicFetch.handler = () => {
    throw new Error('no network in tests');
  };
});

const call = (path: string, init: RequestInit = {}) =>
  kit.app.request(path, {
    ...init,
    headers: {
      cookie: kit.cookie,
      'content-type': 'application/json',
      'x-requested-with': 'test',
      ...init.headers,
    },
  });
const post = (body: unknown) => call('/api/contacts', { method: 'POST', body: JSON.stringify(body) });
const patch = (id: string, body: unknown) =>
  call(`/api/contacts/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
const create = async (body: unknown) => (await (await post(body)).json()) as { id: string; uid: string };
const syncToken = async () =>
  (
    await kit.pg.db
      .selectFrom('address_books')
      .select('sync_token')
      .where('user_id', '=', kit.userId)
      .executeTakeFirstOrThrow()
  ).sync_token;

describe('contacts.create', () => {
  test('stores the row, a vCard 3.0 and its md5 etag, and bumps the token', async () => {
    const before = await create({ displayName: 'Seed', emails: [{ value: 'seed@example.org' }] });
    const token = await syncToken();
    const res = await post({
      displayName: 'Ann Lee',
      firstName: 'Ann',
      lastName: 'Lee',
      organization: 'Acme',
      notes: '',
      emails: [{ value: ' Ann@Example.org ', type: 'work', primary: true, extra: 1 }],
      phones: [{ value: '+41791234567', type: 'mobile' }],
    });
    expect(res.status).toBe(201);
    const row = (await res.json()) as { emails: { extra: number }[]; uid: string; id: string; etag: string };
    expect(row).toMatchObject({
      display_name: 'Ann Lee',
      primary_email: 'ann@example.org',
      notes: null,
      is_auto: false,
      send_count: 0,
    });
    expect(row.emails[0]?.extra).toBe(1);
    expect(row).not.toHaveProperty('vcard');
    expect(row.uid).not.toBe(before.uid);
    const stored = await kit.pg.db
      .selectFrom('contacts')
      .select(['vcard', 'etag'])
      .where('id', '=', row.id)
      .executeTakeFirstOrThrow();
    expect(stored.vcard).toContain('BEGIN:VCARD\r\nVERSION:3.0');
    expect(stored.vcard).toContain('EMAIL;TYPE=WORK:');
    expect(stored.etag).toBe(row.etag);
    expect(await syncToken()).not.toBe(token);
  });

  test('400 for a non-array, for no name and no email; 409 for the same primary email', async () => {
    expect(await (await post({ displayName: 'x', emails: 'a@b.c' })).json()).toEqual({
      error: 'emails must be an array',
    });
    expect(await (await post({ displayName: 'x', phones: {} })).json()).toEqual({
      error: 'phones must be an array',
    });
    const none = await post({ firstName: 'Only' });
    expect(none.status).toBe(400);
    expect(await none.json()).toEqual({ error: 'A name or email address is required' });
    expect((await post({ emails: [{ value: 'dup@example.org' }] })).status).toBe(201);
    const dup = await post({ displayName: 'Other', emails: [{ value: 'DUP@example.org' }] });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ error: 'A contact with that email already exists' });
  });

  test('401 without a session', async () => {
    const res = await kit.app.request('/api/contacts', {
      method: 'POST',
      body: '{}',
      headers: { 'x-requested-with': 'test' },
    });
    expect(res.status).toBe(401);
  });
});

describe('contacts.list', () => {
  test('orders manual first, then send_count, then name; filters and totals', async () => {
    const b = await create({
      displayName: 'Bob',
      emails: [{ value: 'bob@example.org' }],
      phones: [{ value: '555-0100' }],
    });
    await create({ displayName: 'alice', organization: 'Zeta Corp' });
    const auto = await create({ displayName: 'Auto', emails: [{ value: 'auto@example.org' }] });
    await kit.pg.db
      .updateTable('contacts')
      .set({ is_auto: true, send_count: 9 })
      .where('id', '=', auto.id)
      .execute();
    await kit.pg.db
      .updateTable('contacts')
      .set({ send_count: 2, photo_data: 'data:image/png;base64,AA==' })
      .where('id', '=', b.id)
      .execute();

    const all = (await (await call('/api/contacts')).json()) as {
      total: number;
      contacts: { display_name: string; has_contact_photo: boolean }[];
    };
    expect(all.total).toBe(3);
    expect(all.contacts.map((c: { display_name: string }) => c.display_name)).toEqual([
      'Bob',
      'alice',
      'Auto',
    ]);
    expect(all.contacts[0]?.has_contact_photo).toBe(true);
    expect(all.contacts[1]?.has_contact_photo).toBe(false);
    expect(all.contacts[0]).not.toHaveProperty('photo_data');

    const q = async (qs: string) =>
      (await (await call(`/api/contacts?${qs}`)).json()) as {
        contacts: { display_name: string }[];
        total: number;
      };
    expect((await q('q=ZETA')).contacts.map((c) => c.display_name)).toEqual(['alice']);
    expect((await q('q=555-01')).contacts.map((c) => c.display_name)).toEqual(['Bob']);
    expect((await q('q=BOB@')).total).toBe(1);
    expect((await q('q=%25')).total).toBe(0);
    expect((await q('is_auto=true')).total).toBe(1);
    expect((await q('is_auto=false')).total).toBe(2);
    expect((await q('is_auto=')).total).toBe(3);
    const page = await q('limit=1&offset=1');
    expect(page.total).toBe(3);
    expect(page.contacts.map((c) => c.display_name)).toEqual(['alice']);
    expect((await q('limit=abc')).contacts).toHaveLength(3);
  });

  test('another user sees nothing', async () => {
    await create({ displayName: 'Mine' });
    const { addUser } = await import('../calendar/testDb.ts');
    const { loginCookie } = await import('../testing.ts');
    const other = await addUser(kit.pg.db, 'bea');
    kit.deps.users.add(other);
    const cookie = await loginCookie(kit.deps, { userId: other });
    const res = await kit.app.request('/api/contacts', { headers: { cookie } });
    expect(await res.json()).toEqual({ contacts: [], total: 0 });
  });
});

describe('contacts: old backend edge cases', () => {
  test('create: an address made only of spaces is no address', async () => {
    const res = await post({ emails: [{ value: '   ' }] });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'A name or email address is required' });
  });

  test('list: a repeated limit or offset reads as parseInt of its text', async () => {
    for (const name of ['a', 'b', 'c']) await create({ displayName: name });
    const res = await call('/api/contacts?limit=1&limit=2&offset=1&offset=9');
    expect(res.status).toBe(200);
    const page = (await res.json()) as { contacts: { display_name: string }[]; total: number };
    expect(page.total).toBe(3);
    expect(page.contacts.map((c) => c.display_name)).toEqual(['b']);
  });

  test('a body sent as a list reads as an empty object', async () => {
    const res = await post([]);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'A name or email address is required' });
    const c = await create({ displayName: 'Ann' });
    const same = await patch(c.id, []);
    expect(same.status).toBe(200);
    expect(await same.json()).toMatchObject({ id: c.id, display_name: 'Ann' });
  });

  test('photo: an empty email is a 400 with no body', async () => {
    const res = await call('/api/contacts/photo?email=');
    expect(res.status).toBe(400);
    expect(await res.text()).toBe('');
  });

  test('update: CATEGORIES keep only category groups, in case-insensitive order', async () => {
    const c = await create({ displayName: 'Ann', emails: [{ value: 'ann@example.org' }] });
    const book = await kit.pg.db
      .selectFrom('address_books')
      .select('id')
      .where('user_id', '=', kit.userId)
      .executeTakeFirstOrThrow();
    for (const [name, source] of [
      ['zeta', 'category'],
      ['Alpha', 'category'],
      ['Team', 'local'],
    ] as const) {
      const g = await kit.pg.db
        .insertInto('contact_groups')
        .values({ user_id: kit.userId, address_book_id: book.id, name, source, uid: `g-${name}` })
        .returning('id')
        .executeTakeFirstOrThrow();
      await kit.pg.db
        .insertInto('contact_group_members')
        .values({ group_id: g.id, contact_id: c.id })
        .execute();
    }
    expect((await patch(c.id, { notes: 'x' })).status).toBe(200);
    const { vcard } = await kit.pg.db
      .selectFrom('contacts')
      .select('vcard')
      .where('id', '=', c.id)
      .executeTakeFirstOrThrow();
    expect(vcard).toMatch(/CATEGORIES:Alpha,zeta\r\n/);
    expect(vcard).not.toContain('Team');
  });
});

describe('contacts.get, update, delete', () => {
  test('get returns photo_data and vcard; unknown and non-UUID ids are 404', async () => {
    const c = await create({ displayName: 'Ann', emails: [{ value: 'ann@example.org' }] });
    const res = await call(`/api/contacts/${c.id}`);
    const row = (await res.json()) as { vcard: string; photo_data: string | null };
    expect(row.vcard).toContain('FN:Ann');
    expect(row.photo_data).toBeNull();
    for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid', 'photo2']) {
      const r = await call(`/api/contacts/${id}`);
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ error: 'Contact not found' });
    }
    expect((await patch('nope', { notes: 'x' })).status).toBe(404);
    expect((await call('/api/contacts/nope', { method: 'DELETE' })).status).toBe(404);
  });

  test('update is partial, drops PHOTO from the card but keeps photo_data, promotes is_auto', async () => {
    const c = await create({ displayName: 'Ann', emails: [{ value: 'ann@example.org' }], notes: 'keep' });
    await kit.pg.db
      .updateTable('contacts')
      .set({
        is_auto: true,
        photo_data: 'data:image/png;base64,AA==',
        vcard: 'BEGIN:VCARD\r\nPHOTO:x\r\nEND:VCARD\r\n',
      })
      .where('id', '=', c.id)
      .execute();
    const token = await syncToken();
    const res = await patch(c.id, { lastName: 'Lee', organization: '' });
    expect(res.status).toBe(200);
    const row = (await res.json()) as { etag: string };
    expect(row).toMatchObject({
      last_name: 'Lee',
      organization: null,
      notes: 'keep',
      is_auto: false,
      primary_email: 'ann@example.org',
    });
    const stored = await kit.pg.db
      .selectFrom('contacts')
      .select(['vcard', 'photo_data', 'etag'])
      .where('id', '=', c.id)
      .executeTakeFirstOrThrow();
    expect(stored.vcard).not.toContain('PHOTO');
    expect(stored.photo_data).toBe('data:image/png;base64,AA==');
    expect(stored.etag).toBe(row.etag);
    expect(await syncToken()).not.toBe(token);
  });

  test('update: emails [] clears the primary, 400 on a non-array, 409 on a taken email', async () => {
    const a = await create({ displayName: 'A', emails: [{ value: 'a@example.org' }] });
    await create({ displayName: 'B', emails: [{ value: 'b@example.org' }] });
    expect(
      ((await (await patch(a.id, { emails: [] })).json()) as { primary_email: string | null }).primary_email,
    ).toBeNull();
    expect((await patch(a.id, { emails: 'x' })).status).toBe(400);
    const clash = await patch(a.id, { emails: [{ value: 'B@example.org' }] });
    expect(clash.status).toBe(409);
  });

  test('delete removes the row and bumps the token', async () => {
    const c = await create({ displayName: 'Gone' });
    const token = await syncToken();
    const res = await call(`/api/contacts/${c.id}`, { method: 'DELETE' });
    expect(await res.json()).toEqual({ ok: true });
    expect(await syncToken()).not.toBe(token);
    expect((await call(`/api/contacts/${c.id}`)).status).toBe(404);
  });
});

describe('contacts.photo', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const seedPhoto = async (photo: string) => {
    const c = await create({ displayName: 'P', emails: [{ value: 'p@example.org' }] });
    await kit.pg.db.updateTable('contacts').set({ photo_data: photo }).where('id', '=', c.id).execute();
  };

  test('serves the decoded bytes with the safety headers', async () => {
    await seedPhoto(`data:image/png;base64,${png.toString('base64')}`);
    const res = await call('/api/contacts/photo?email=P@Example.org');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('private, max-age=86400');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('etag')).toMatch(/^W\/"/);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(png);
  });

  test('a type outside the allow-list is served as image/jpeg; raw base64 is read as JPEG', async () => {
    await seedPhoto(`data:text/html;base64,${png.toString('base64')}`);
    expect((await call('/api/contacts/photo?email=p@example.org')).headers.get('content-type')).toBe(
      'image/jpeg',
    );
    await kit.pg.db
      .updateTable('contacts')
      .set({ photo_data: png.toString('base64') })
      .execute();
    const raw = await call('/api/contacts/photo?email=p@example.org');
    expect(raw.headers.get('content-type')).toBe('image/jpeg');
  });

  test('empty bodies: 400 without email, 404 for no contact, no photo or a malformed data URI', async () => {
    const noEmail = await call('/api/contacts/photo');
    expect(noEmail.status).toBe(400);
    expect(await noEmail.text()).toBe('');
    const none = await call('/api/contacts/photo?email=nobody@example.org');
    expect(none.status).toBe(404);
    expect(await none.text()).toBe('');
    await create({ displayName: 'NoPhoto', emails: [{ value: 'np@example.org' }] });
    expect((await call('/api/contacts/photo?email=np@example.org')).status).toBe(404);
    await seedPhoto('data:image/png;base64');
    const bad = await call('/api/contacts/photo?email=p@example.org');
    expect(bad.status).toBe(404);
    expect(await bad.text()).toBe('');
  });
});

describe('contacts.gravatar', () => {
  const image =
    (bytes: number[] = [1, 2, 3], type = 'image/jpeg', status = 200) =>
    () =>
      new Response(new Uint8Array(bytes), { status, headers: { 'content-type': type } });
  const hits = () => kit.deps.calendar.publicFetch.seen;

  test('proxies through the injected fetch, then answers from the cache', async () => {
    kit.deps.calendar.publicFetch.handler = image();
    const email = 'cache-hit@example.org';
    const res = await call(`/api/contacts/gravatar?email=${email.toUpperCase()}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/jpeg');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3]);
    expect(hits()).toHaveLength(1);
    expect(hits()[0]).toMatch(/^https:\/\/www\.gravatar\.com\/avatar\/[0-9a-f]{64}\?d=404&s=80&r=g$/);
    await call(`/api/contacts/gravatar?email=${email}`);
    expect(hits()).toHaveLength(1);
  });

  test('404 is cached, 400 for a bad address, 502 for failures', async () => {
    kit.deps.calendar.publicFetch.handler = image([], 'text/plain', 404);
    expect((await call('/api/contacts/gravatar?email=none@example.org')).status).toBe(404);
    expect((await call('/api/contacts/gravatar?email=none@example.org')).status).toBe(404);
    expect(hits()).toHaveLength(1);
    const bad = await call('/api/contacts/gravatar?email=nope');
    expect(bad.status).toBe(400);
    expect(await bad.text()).toBe('');
    expect((await call(`/api/contacts/gravatar?email=${'a'.repeat(250)}@x.org`)).status).toBe(400);

    kit.deps.calendar.publicFetch.handler = image([1], 'text/html');
    expect((await call('/api/contacts/gravatar?email=html@example.org')).status).toBe(502);
    kit.deps.calendar.publicFetch.handler = image([]);
    expect((await call('/api/contacts/gravatar?email=empty@example.org')).status).toBe(502);
    kit.deps.calendar.publicFetch.handler = image(new Array(512 * 1024 + 1).fill(1));
    expect((await call('/api/contacts/gravatar?email=big@example.org')).status).toBe(502);
    kit.deps.calendar.publicFetch.handler = () => {
      throw new Error('upstream down');
    };
    expect((await call('/api/contacts/gravatar?email=down@example.org')).status).toBe(502);
  });

  test('limits the fetches to 120 a minute per user, never the cached answers', async () => {
    kit.deps.calendar.publicFetch.handler = image([], 'text/plain', 404);
    const cached = 'cached-before@example.org';
    expect((await call(`/api/contacts/gravatar?email=${cached}`)).status).toBe(404);
    let limited: Response | null = null;
    for (let i = 0; i < 125 && !limited; i++) {
      const res = await call(`/api/contacts/gravatar?email=rate-${i}@example.org`);
      if (res.status === 429) limited = res;
    }
    expect(limited?.status).toBe(429);
    expect(await limited?.text()).toBe('');
    expect(Number(limited?.headers.get('retry-after'))).toBeGreaterThan(0);
    // The other tests of this file share the user: at most 120 fetches went out in the minute.
    expect(hits().length).toBeLessThanOrEqual(120);
    const before = hits().length;
    expect((await call(`/api/contacts/gravatar?email=${cached}`)).status).toBe(404);
    expect(hits()).toHaveLength(before);
  });
});
