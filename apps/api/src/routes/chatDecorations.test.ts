// chat.wearDecoration, chat.decorationDirectory, chat.decorationImage and the address of a member
// (specs/api/chat-decorations.md): a free choice among the images the server has, told to the organisation, the
// directory of who wears what and which address is whom, and the images read from the server's folder.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAT_DECORATIONS, type WsServerEvent } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setDecorationsDir } from '../chat/decorationFiles.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

// The images are the server's files, not the code's: a folder of small stand-ins.
let dir: string;
const put = (name: string) => writeFileSync(join(dir, name), Buffer.from(`RIFF-${name}`));
beforeAll(async () => {
  t = await createTestDb();
  dir = mkdtempSync(join(tmpdir(), 'decorations-'));
  for (const id of CHAT_DECORATIONS) {
    put(`${id}.webp`);
    put(`${id}-small.webp`);
  }
  setDecorationsDir(dir);
});
afterAll(async () => {
  setDecorationsDir(undefined);
  rmSync(dir, { recursive: true, force: true });
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function user(name = 'u'): Promise<string> {
  const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
    `${name}${++n}`,
  ]);
  return r?.id as string;
}

async function world() {
  const deps: TestDeps = createTestDeps();
  deps.db = t.db;
  const { app } = createTestApp(deps);
  const sent: Array<[string, WsServerEvent]> = [];
  deps.hub.send = (userId: string, event: WsServerEvent) => {
    sent.push([userId, event]);
  };
  const root = await user('root');
  deps.users.add(root, true);
  const cookies = new Map<string, string>();
  const call = async (
    who: string,
    method: string,
    path: string,
    body?: unknown,
    extra: Record<string, string> = {},
  ) => {
    let cookie = cookies.get(who);
    if (!cookie) {
      deps.users.add(who, who === root);
      cookie = await loginCookie(deps, { userId: who });
      cookies.set(who, cookie);
    }
    return app.request(path, {
      method,
      headers: {
        cookie,
        'X-Requested-With': 'Plimail',
        ...extra,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const ok = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await call(who, method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return jsonOf(res);
  };
  const org = async (name: string, people: number) => {
    const { org: o } = await ok(root, 'POST', '/api/admin/chat/orgs', { name });
    const ids: string[] = [];
    for (let i = 0; i < people; i++) {
      const id = await user(`${name}-m`);
      await ok(root, 'PUT', `/api/admin/chat/orgs/${o.id}/members/${id}`, { role: 'member' });
      ids.push(id);
    }
    return ids;
  };
  return { app, deps, root, call, ok, org, sent };
}

const orgOfUser = async (userId: string) =>
  (await q('SELECT org_id FROM chat_org_members WHERE user_id = $1', [userId]))[0]?.org_id as string;

const wearing = (w: Awaited<ReturnType<typeof world>>, who: string, decoration: string | null) =>
  w.call(who, 'PUT', '/api/chat/profile/decoration', { decoration });

describe('decorations: wearing', () => {
  it('wears any of the fifteen at once, Mythique included, shows it to the organisation and tells them', async () => {
    const w = await world();
    const [a, b] = (await w.org('DecoW', 2)) as [string, string];
    w.sent.length = 0;
    for (const id of ['or', 'mythique', 'cosmos']) {
      const res = await wearing(w, a, id);
      expect(res.status, id).toBe(200);
      expect(await jsonOf(res)).toEqual({ decoration: id });
    }
    const members = (await w.ok(b, 'GET', '/api/chat/members')).members as Array<{
      id: string;
      decoration: string | null;
    }>;
    expect(members.find((m) => m.id === a)?.decoration).toBe('cosmos');
    expect(members.find((m) => m.id === b)?.decoration).toBeNull();
    const profiles = (await w.ok(b, 'GET', '/api/chat/profiles')).profiles as Array<{
      userId: string;
      decoration: string | null;
    }>;
    expect(profiles.find((p) => p.userId === a)?.decoration).toBe('cosmos');
    const told = w.sent.filter(([, e]) => e.type === 'chat' && e.kind === 'profile');
    expect(told.filter(([to]) => to === b)).toHaveLength(3);
    expect(told.every(([, e]) => e.type === 'chat' && e.kind === 'profile' && e.userId === a)).toBe(true);
    expect(await jsonOf(await wearing(w, a, null))).toEqual({ decoration: null });
  });

  it('refuses an id that is not one of the fifteen, and a user in no organisation', async () => {
    const w = await world();
    const [a] = (await w.org('DecoR', 1)) as [string];
    expect((await wearing(w, a, 'nope')).status).toBe(400);
    expect((await wearing(w, a, '../or')).status).toBe(400);
    const lone = await user('lone');
    for (const [method, path, body] of [
      ['GET', '/api/chat/decorations/directory', undefined],
      ['PUT', '/api/chat/profile/decoration', { decoration: 'or' }],
    ] as const) {
      expect((await w.call(lone, method, path, body)).status, path).toBe(404);
    }
    expect(await q('SELECT 1 FROM chat_decorations WHERE user_id = $1', [lone])).toHaveLength(0);
  });
});

describe('decorations: the directory and the address of a member', () => {
  const addressOf = (
    w: Awaited<ReturnType<typeof world>>,
    org: string,
    userId: string,
    email: string | null,
  ) => w.call(w.root, 'PUT', `/api/admin/chat/orgs/${org}/members/${userId}`, { role: 'member', email });
  const emails = async (w: Awaited<ReturnType<typeof world>>, org: string) =>
    (
      (await w.ok(w.root, 'GET', `/api/admin/chat/orgs/${org}/members`)).members as Array<{
        userId: string;
        email: string | null;
      }>
    ).reduce<Record<string, string | null>>((m, x) => ({ ...m, [x.userId]: x.email }), {});

  it('lists who wears what with the normalized address, for the members of the organisation only', async () => {
    const w = await world();
    const [a, b, c] = (await w.org('DecoD', 3)) as [string, string, string];
    const [other] = (await w.org('DecoOther', 1)) as [string];
    const orgId = await orgOfUser(a);
    expect((await addressOf(w, orgId, a, '  Ann.Test@Example.TEST ')).status).toBe(200);
    await wearing(w, a, 'foudre');
    await wearing(w, b, 'or');
    await wearing(w, other, 'cyber');
    const { entries } = await w.ok(c, 'GET', '/api/chat/decorations/directory');
    expect(entries).toHaveLength(2);
    expect(entries).toEqual(
      expect.arrayContaining([
        { userId: a, address: 'ann.test@example.test', decoration: 'foudre' },
        { userId: b, address: null, decoration: 'or' },
      ]),
    );
    // A member who wears none is not in it.
    await wearing(w, b, null);
    expect((await w.ok(c, 'GET', '/api/chat/decorations/directory')).entries).toHaveLength(1);
  });

  it('keeps an address to one member per organisation, in one form, and tells the members of a change', async () => {
    const w = await world();
    const [a, b] = (await w.org('DecoA', 2)) as [string, string];
    const orgId = await orgOfUser(a);
    w.sent.length = 0;
    expect((await addressOf(w, orgId, a, 'a@example.test')).status).toBe(200);
    expect(w.sent.some(([to, e]) => to === b && e.type === 'chat' && e.kind === 'profile')).toBe(true);
    const taken = await addressOf(w, orgId, b, 'A@EXAMPLE.test');
    expect(taken.status).toBe(409);
    expect((await jsonOf(taken)).code).toBe('chat_email_taken');
    const bad = await addressOf(w, orgId, b, 'not an address');
    expect(bad.status).toBe(400);
    expect((await jsonOf(bad)).code).toBe('chat_email_invalid');
    // The refused changes left both as they were.
    expect(await emails(w, orgId)).toMatchObject({ [a]: 'a@example.test', [b]: null });
    // A change of role alone tells nobody about a profile: nothing about one changed.
    w.sent.length = 0;
    await w.call(w.root, 'PUT', `/api/admin/chat/orgs/${orgId}/members/${b}`, { role: 'admin' });
    expect(w.sent.some(([, e]) => e.type === 'chat' && e.kind === 'profile')).toBe(false);
    // A change of role leaves the address; an empty one clears it, and frees it.
    await w.call(w.root, 'PUT', `/api/admin/chat/orgs/${orgId}/members/${a}`, { role: 'admin' });
    expect((await emails(w, orgId))[a]).toBe('a@example.test');
    await addressOf(w, orgId, a, '');
    expect((await emails(w, orgId))[a]).toBeNull();
    expect((await addressOf(w, orgId, b, 'a@example.test')).status).toBe(200);
    // Another organisation may give the same address to its own member.
    const [x] = (await w.org('DecoX', 1)) as [string];
    expect((await addressOf(w, await orgOfUser(x), x, 'a@example.test')).status).toBe(200);
  });

  it('is for admins only: a member cannot set an address', async () => {
    const w = await world();
    const [a, b] = (await w.org('DecoP', 2)) as [string, string];
    const orgId = await orgOfUser(a);
    const res = await w.call(a, 'PUT', `/api/admin/chat/orgs/${orgId}/members/${b}`, {
      role: 'member',
      email: 'x@example.test',
    });
    expect(res.status).toBe(403);
    expect(await q('SELECT 1 FROM chat_member_addresses WHERE user_id = $1', [b])).toHaveLength(0);
  });
});

describe("decorations: the images are the server's files", () => {
  const sandbox = (fn: (d: string) => Promise<void>) => async () => {
    const own = mkdtempSync(join(tmpdir(), 'decorations-x-'));
    setDecorationsDir(own);
    try {
      await fn(own);
    } finally {
      setDecorationsDir(dir);
      rmSync(own, { recursive: true, force: true });
    }
  };

  it('serves an image to a member with a long cache and the version in the feature', async () => {
    const w = await world();
    const [a] = (await w.org('DecoI', 1)) as [string];
    const me = await w.ok(a, 'GET', '/api/chat/me');
    expect(me.features.decorations.available).toHaveLength(15);
    const version = me.features.decorations.version as string;
    const res = await w.call(a, 'GET', `/api/chat/decorations/images/or.webp?v=${version}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/webp');
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(await res.text()).toBe('RIFF-or.webp');
    expect(await (await w.call(a, 'GET', '/api/chat/decorations/images/or-small.webp')).text()).toBe(
      'RIFF-or-small.webp',
    );
    const etag = res.headers.get('etag') ?? '';
    const again = await w.call(a, 'GET', '/api/chat/decorations/images/or.webp', undefined, {
      'if-none-match': etag,
    });
    expect(again.status).toBe(304);
  });

  it('takes only a name of the fixed list, and needs a session and an organisation', async () => {
    const w = await world();
    const [a] = (await w.org('DecoN', 1)) as [string];
    for (const bad of [
      '..%2Fsecret.webp',
      'or.png',
      'or-big.webp',
      'or-small-anim.webp',
      'or-anim-big.webp',
      'nope-anim.webp',
      '..%2For-anim.webp',
      'nope.webp',
      '%2e%2e%2f%2e%2e%2fetc%2fpasswd',
      'or.webp%00',
    ]) {
      const res = await w.call(a, 'GET', `/api/chat/decorations/images/${bad}`);
      expect([400, 404], bad).toContain(res.status);
    }
    const lone = await user('lone');
    expect((await w.call(lone, 'GET', '/api/chat/decorations/images/or.webp')).status).toBe(404);
    const anon = await w.app.request('/api/chat/decorations/images/or.webp');
    expect(anon.status).toBe(401);
  });

  it(
    'serves the optional animated images, says which decorations have them, and changes the version with them',
    sandbox(async (own) => {
      const w = await world();
      const [a] = (await w.org('DecoM', 1)) as [string];
      const file = (name: string, content: string | Uint8Array = name) =>
        writeFileSync(join(own, name), content);
      const feature = async () => {
        setDecorationsDir(own);
        return (await w.ok(a, 'GET', '/api/chat/me')).features.decorations;
      };
      const image = (name: string) => w.call(a, 'GET', `/api/chat/decorations/images/${name}`);
      for (const id of ['cuivre', 'or', 'cosmos']) {
        file(`${id}.webp`);
        file(`${id}-small.webp`);
      }
      // None: chat.me says what it always said, to the letter.
      const still = await feature();
      expect(Object.keys(still).sort()).toEqual(['available', 'version']);
      expect((await image('or-anim.webp')).status).toBe(404);

      // One of the two only, or one over 2 MB: not animated, and still available.
      file('cuivre-anim.webp');
      file('cosmos-anim.webp', new Uint8Array(2 * 1024 * 1024 + 1));
      file('cosmos-anim-small.webp');
      expect(await feature()).toEqual(still);
      expect((await image('cuivre-anim.webp')).status).toBe(404);
      expect((await image('cosmos-anim.webp')).status).toBe(404);
      expect((await image('cuivre.webp')).status).toBe(200);

      file('or-anim.webp');
      file('or-anim-small.webp');
      const moving = await feature();
      expect(moving).toMatchObject({ available: ['cuivre', 'or', 'cosmos'], animated: ['or'] });
      expect(moving.version).not.toBe(still.version);
      for (const name of ['or-anim.webp', 'or-anim-small.webp']) {
        const res = await image(name);
        expect(res.status, name).toBe(200);
        expect(await res.text()).toBe(name);
        const plain = await image('or.webp');
        for (const h of [
          'content-type',
          'cache-control',
          'x-content-type-options',
          'content-security-policy',
          'cross-origin-resource-policy',
        ])
          expect(res.headers.get(h), h).toBe(plain.headers.get(h));
        const etag = res.headers.get('etag') ?? '';
        const again = await w.call(a, 'GET', `/api/chat/decorations/images/${name}`, undefined, {
          'if-none-match': etag,
        });
        expect(again.status).toBe(304);
      }
      // Another animated image is another version; the same access rule as the still ones.
      file('or-anim-small.webp', 'another drawing');
      expect((await feature()).version).not.toBe(moving.version);
      const lone = await user('lone');
      expect((await w.call(lone, 'GET', '/api/chat/decorations/images/or-anim.webp')).status).toBe(404);
      expect((await w.app.request('/api/chat/decorations/images/or-anim.webp')).status).toBe(401);
      // The still image goes: the animated one goes with it.
      rmSync(join(own, 'or.webp'));
      expect((await feature()).animated).toBeUndefined();
      expect((await image('or-anim.webp')).status).toBe(404);
    }),
  );

  it(
    'drops a decoration with a missing file everywhere, and the whole feature without the folder',
    sandbox(async (own) => {
      const w = await world();
      const [a] = (await w.org('DecoD', 1)) as [string];
      for (const id of ['cuivre', 'or']) {
        writeFileSync(join(own, `${id}.webp`), 'x');
        writeFileSync(join(own, `${id}-small.webp`), 'x');
      }
      // Argent has only its big image: it does not exist.
      writeFileSync(join(own, 'argent.webp'), 'x');
      setDecorationsDir(own);
      expect((await w.ok(a, 'GET', '/api/chat/me')).features.decorations.available).toEqual(['cuivre', 'or']);
      const refused = await wearing(w, a, 'argent');
      expect(refused.status).toBe(404);
      expect((await jsonOf(refused)).code).toBe('decorations_unavailable');
      expect((await w.call(a, 'GET', '/api/chat/decorations/images/argent.webp')).status).toBe(404);
      await wearing(w, a, 'or');
      // The image goes: the decoration is no longer shown on the photo, and the row keeps it for later.
      rmSync(join(own, 'or-small.webp'));
      setDecorationsDir(own);
      const [m] = (await w.ok(a, 'GET', '/api/chat/members')).members as Array<{ decoration: string | null }>;
      expect(m?.decoration).toBeNull();
      // No folder at all: no feature, the routes answer 404.
      setDecorationsDir(join(own, 'missing'));
      expect((await w.ok(a, 'GET', '/api/chat/me')).features.decorations).toBeNull();
      expect((await w.call(a, 'GET', '/api/chat/decorations/directory')).status).toBe(404);
      expect((await wearing(w, a, 'or')).status).toBe(404);
    }),
  );
});

describe('decorations: unique in an organisation', () => {
  const worn = async (w: Awaited<ReturnType<typeof world>>, who: string) =>
    (
      (await w.ok(who, 'GET', '/api/chat/members')).members as Array<{
        id: string;
        decoration: string | null;
      }>
    ).find((m) => m.id === who)?.decoration ?? null;

  it('gives a decoration to the first who wears it, for all fifteen, and refuses the second with 409', async () => {
    const w = await world();
    const [a, b] = (await w.org('DecoU1', 2)) as [string, string];
    for (const id of CHAT_DECORATIONS) {
      expect((await wearing(w, a, id)).status, id).toBe(200);
      const refused = await wearing(w, b, id);
      expect(refused.status, id).toBe(409);
      expect(await jsonOf(refused)).toEqual({
        error: 'This decoration is worn by someone else',
        code: 'decoration_taken',
        takenBy: { userId: a },
      });
    }
    expect(await worn(w, b)).toBeNull();
  });

  it('keeps the former decoration of the one who is refused, and takes nothing from anybody, an admin included', async () => {
    const w = await world();
    const [a, b] = (await w.org('DecoU2', 2)) as [string, string];
    await w.ok(w.root, 'PUT', `/api/admin/chat/orgs/${await orgOfUser(a)}/members/${b}`, { role: 'admin' });
    await wearing(w, a, 'or');
    await wearing(w, b, 'argent');
    expect((await wearing(w, b, 'or')).status).toBe(409);
    expect(await worn(w, b)).toBe('argent');
    expect(await worn(w, a)).toBe('or');
    // Wearing one's own again is not a conflict.
    expect((await wearing(w, a, 'or')).status).toBe(200);
  });

  it('frees it when the person chooses another, takes it off, leaves the organisation or is deleted', async () => {
    const w = await world();
    const [a, b, c] = (await w.org('DecoU3', 3)) as [string, string, string];
    const orgId = await orgOfUser(a);
    await wearing(w, a, 'or');
    expect((await wearing(w, b, 'or')).status).toBe(409);
    await wearing(w, a, 'argent');
    expect((await wearing(w, b, 'or')).status).toBe(200);
    await wearing(w, b, null);
    expect((await wearing(w, c, 'or')).status).toBe(200);
    await w.ok(w.root, 'DELETE', `/api/admin/chat/orgs/${orgId}/members/${c}`);
    expect((await wearing(w, a, 'or')).status).toBe(200);
    await q('DELETE FROM users WHERE id = $1', [a]);
    expect((await wearing(w, b, 'or')).status).toBe(200);
    expect((await wearing(w, b, 'argent')).status).toBe(200);
  });

  it('is unique per organisation: another organisation has its own', async () => {
    const w = await world();
    const [a] = (await w.org('DecoU4', 1)) as [string];
    const [x] = (await w.org('DecoU5', 1)) as [string];
    expect((await wearing(w, a, 'mythique')).status).toBe(200);
    expect((await wearing(w, x, 'mythique')).status).toBe(200);
  });

  it('lets one of several simultaneous choices through, and the others keep what they had', async () => {
    const w = await world();
    const people = (await w.org('DecoU6', 5)) as string[];
    const had = ['cuivre', 'argent', 'or', 'emeraude', 'amethyste'];
    for (const [i, p] of people.entries()) await wearing(w, p, had[i] as string);
    const results = await Promise.all(people.map((p) => wearing(w, p, 'phenix')));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    const owners = await q("SELECT user_id FROM chat_decorations WHERE worn = 'phenix'");
    expect(owners).toHaveLength(1);
    for (const [i, p] of people.entries()) {
      expect(await worn(w, p), p).toBe(results[i]?.status === 200 ? 'phenix' : had[i]);
    }
    // What the winner wore is free again.
    const winner = results.findIndex((r) => r.status === 200);
    const [other] = (await w.org('DecoU6b', 1)) as [string];
    expect((await wearing(w, people[(winner + 1) % 5] as string, had[winner] as string)).status).toBe(200);
    expect(other).toBeTruthy();
  });

  it('lists what is taken in the organisation, the wearers an external person does not know of included', async () => {
    const w = await world();
    const [a, b] = (await w.org('DecoU7', 2)) as [string, string];
    await wearing(w, a, 'diamant');
    await wearing(w, b, 'ocean');
    const dir = await w.ok(a, 'GET', '/api/chat/decorations/directory');
    expect([...dir.taken].sort()).toEqual(['diamant', 'ocean']);
    expect(dir.entries).toHaveLength(2);
    await wearing(w, b, null);
    expect((await w.ok(a, 'GET', '/api/chat/decorations/directory')).taken).toEqual(['diamant']);
  });

  it('is a unique index of the database: a second writer cannot have the same decoration', async () => {
    const w = await world();
    const [a, b] = (await w.org('DecoU8', 2)) as [string, string];
    await q("INSERT INTO chat_decorations (user_id, worn) VALUES ($1, 'or')", [a]);
    await expect(q("INSERT INTO chat_decorations (user_id, worn) VALUES ($1, 'or')", [b])).rejects.toThrow();
    await q("INSERT INTO chat_decorations (user_id, worn) VALUES ($1, 'argent')", [b]);
    await expect(q("UPDATE chat_decorations SET worn = 'or' WHERE user_id = $1", [b])).rejects.toThrow();
  });
});
