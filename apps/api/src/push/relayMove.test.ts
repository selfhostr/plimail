// The relay changes its name (specs/api/push.md, « Changing the relay's name »): no phone is lost, none is there twice.
import { randomUUID } from 'node:crypto';
import { PushDeviceStore } from '@plimail/push';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';

type Row = Record<string, unknown>;
const OLD = 'https://old-push.example.org';
const NEW = 'https://new-push.example.org';
const FORWARD = { origin: NEW, previousOrigins: [OLD] };
const BACK = { origin: OLD, previousOrigins: [NEW] };
const path = (name: string) => `/push/${name.padEnd(32, 'x')}`;
const P256DH = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url');
const AUTH = Buffer.alloc(16, 3).toString('base64url');

let t: TestDb;
let store: PushDeviceStore;
beforeAll(async () => {
  t = await createTestDb();
  store = new PushDeviceStore(t.db);
});
afterAll(async () => {
  await t?.close();
});
beforeEach(async () => {
  await t.pool.query('DELETE FROM push_devices');
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];
const user = async () =>
  (
    await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
      `move-${randomUUID().slice(0, 8)}`,
    ])
  )[0]?.id as string;
/** A row registered `days` ago. */
const phone = async (userId: string, endpoint: string, days = 1) =>
  (
    await q(
      `INSERT INTO push_devices (user_id, platform, endpoint, p256dh, auth, app_version, locale, updated_at)
       VALUES ($1, 'android', $2, 'k', 'a', '1', 'en', NOW() - make_interval(days => $3::int)) RETURNING id`,
      [userId, endpoint, days],
    )
  )[0]?.id as string;
const all = () => q('SELECT id, endpoint FROM push_devices ORDER BY endpoint');

describe('moveToRelay', () => {
  it('puts every phone under the new name with its id, path and features, and leaves the rest alone', async () => {
    const ann = await user();
    const a = await phone(ann, OLD + path('a'));
    const b = await phone(await user(), OLD + path('b'));
    const c = await phone(ann, NEW + path('c'));
    const other = await phone(ann, `https://other.example.org${path('d')}`);
    const like = await phone(ann, `${OLD}.evil.test${path('e')}`);
    await q("INSERT INTO push_device_features (device_id, feature) VALUES ($1, 'chat')", [a]);
    const before = await q('SELECT updated_at FROM push_devices WHERE id = $1', [a]);

    expect(await store.moveToRelay(FORWARD)).toEqual({ moved: 2, replaced: 0 });
    const after = [
      { id: a, endpoint: NEW + path('a') },
      { id: b, endpoint: NEW + path('b') },
      { id: c, endpoint: NEW + path('c') },
      { id: like, endpoint: `${OLD}.evil.test${path('e')}` },
      { id: other, endpoint: `https://other.example.org${path('d')}` },
    ];
    expect(await all()).toEqual(after);
    expect(await q('SELECT feature FROM push_device_features WHERE device_id = $1', [a])).toHaveLength(1);
    expect(await q('SELECT updated_at FROM push_devices WHERE id = $1', [a])).toEqual(before);

    // Every start runs it.
    expect(await store.moveToRelay(FORWARD)).toEqual({ moved: 0, replaced: 0 });
    expect(await all()).toEqual(after);
  });

  it('keeps the row registered last when a phone has one under each name, whoever owns them', async () => {
    const ann = await user();
    const bob = await user();
    const oldIsNewer = await phone(ann, OLD + path('a'), 1);
    await phone(ann, NEW + path('a'), 5);
    await phone(ann, OLD + path('b'), 5);
    const newIsNewer = await phone(bob, NEW + path('b'), 1);
    // Two former names of the same phone.
    await phone(ann, `https://older-push.example.org${path('c')}`, 9);
    const last = await phone(ann, OLD + path('c'), 3);

    expect(
      await store.moveToRelay({ origin: NEW, previousOrigins: [OLD, 'https://older-push.example.org'] }),
    ).toEqual({ moved: 2, replaced: 3 });
    expect(await all()).toEqual([
      { id: oldIsNewer, endpoint: NEW + path('a') },
      { id: newIsNewer, endpoint: NEW + path('b') },
      { id: last, endpoint: NEW + path('c') },
    ]);
  });

  it('goes back with the two names the other way round', async () => {
    const id = await phone(await user(), OLD + path('a'));
    await store.moveToRelay(FORWARD);
    expect(await store.moveToRelay(BACK)).toEqual({ moved: 1, replaced: 0 });
    expect(await all()).toEqual([{ id, endpoint: OLD + path('a') }]);
  });

  it('touches nothing without a former name', async () => {
    await phone(await user(), OLD + path('a'));
    expect(await store.moveToRelay({ origin: NEW })).toEqual({ moved: 0, replaced: 0 });
    expect(await all()).toMatchObject([{ endpoint: OLD + path('a') }]);
  });

  it('moves thousands of phones at once', async () => {
    const ann = await user();
    await q(
      `INSERT INTO push_devices (user_id, platform, endpoint, p256dh, auth, app_version, locale)
       SELECT $1, 'ios', $2 || lpad(i::text, 32, '0'), 'k', 'a', '1', 'en' FROM generate_series(1, 5000) i`,
      [ann, `${OLD}/push/`],
    );
    expect(await store.moveToRelay(FORWARD)).toEqual({ moved: 5000, replaced: 0 });
  });
});

describe('an app that still knows the relay by its former name', () => {
  async function world(previous: string[] = [OLD]) {
    const deps = createTestDeps({
      vapidPublicKey: 'BPub',
      pushRelayOrigin: NEW,
      pushRelayPreviousOrigins: previous,
    });
    deps.db = t.db;
    deps.sessions = new PgSessionStore(t.db) as never;
    const { app } = createTestApp(deps);
    const id = await user();
    deps.users.add(id);
    const cookie = await loginCookie(deps, { userId: id });
    const call = async (method: string, url: string, body?: unknown) => {
      const res = await app.request(url, {
        method,
        headers: { cookie, 'X-Requested-With': 'Plimail', 'content-type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as Row };
    };
    const register = (endpoint: string) =>
      call('POST', '/api/push/devices', {
        platform: 'android',
        endpoint,
        keys: { p256dh: P256DH, auth: AUTH },
        appVersion: '1',
        locale: 'en',
      });
    return { id, call, register };
  }
  const idOf = (res: { body: Row }) => (res.body.device as Row).id;

  it('is registered under the present name, and keeps its id when it registers again under it', async () => {
    const w = await world();
    const first = await w.register(OLD + path('a'));
    expect(first.status).toBe(200);
    expect(await all()).toEqual([{ id: idOf(first), endpoint: NEW + path('a') }]);
    expect(idOf(await w.register(NEW + path('a')))).toBe(idOf(first));
    expect(idOf(await w.register(OLD + path('a')))).toBe(idOf(first));
    expect(await all()).toHaveLength(1);
    // Found and removed by that id, whatever the name it came under.
    expect((await w.call('GET', '/api/push/devices')).body).toMatchObject({
      devices: [{ id: idOf(first) }],
      relayUrl: NEW,
    });
    expect((await w.call('DELETE', `/api/push/devices/${idOf(first)}`)).status).toBe(200);
    expect(await all()).toEqual([]);
  });

  it('a phone registered before the move keeps its id through the move and the next registration', async () => {
    const w = await world();
    const id = await phone(w.id, OLD + path('a'));
    await store.moveToRelay(FORWARD);
    expect(idOf(await w.register(NEW + path('a')))).toBe(id);
    expect(await all()).toHaveLength(1);
  });

  it('replaces a row the move left under the former name, whoever owns it, and does not count it', async () => {
    const w = await world();
    await phone(await user(), OLD + path('a'));
    expect((await w.register(NEW + path('a'))).status).toBe(200);
    expect(await all()).toMatchObject([{ endpoint: NEW + path('a') }]);

    await phone(w.id, OLD + path('b'));
    for (let i = 0; i < 18; i++) await phone(w.id, NEW + path(`n${i}`));
    expect((await w.register(OLD + path('b'))).status).toBe(200);
    expect((await w.register(OLD + path('c'))).status).toBe(409);
  });

  it('is refused under a name that is not set', async () => {
    const w = await world([]);
    expect((await w.register(OLD + path('a'))).status).toBe(400);
    expect((await (await world()).register(`https://other.example.org${path('a')}`)).status).toBe(400);
    expect(await all()).toEqual([]);
  });
});
