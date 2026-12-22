// Which sessions may hold a voice call, on Postgres: the real session store and the real device tokens.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDevice, deviceSessionId } from '../auth/deviceTokens.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { activeSessionIds } from './roomSessions.ts';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const user = async (name: string): Promise<string> =>
  (await t.pool.query("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [name]))
    .rows[0]?.id;

it('lists the open, unlocked sessions and the live devices of each user, and only of those asked', async () => {
  const store = new PgSessionStore(t.db);
  const [a, b, c, none] = [await user('a'), await user('b'), await user('c'), await user('none')];
  const later = new Date(Date.now() + 3_600_000);
  await store.create('a-open', { userId: a }, later);
  await store.create('a-locked', { userId: a, locked: true }, later);
  await store.create('a-expired', { userId: a }, new Date(Date.now() - 1000));
  await store.create('b-open', { userId: b }, later);
  await store.create('c-open', { userId: c }, later);
  const device = async (userId: string, name: string): Promise<string> => {
    const made = await createDevice(t.db, {
      userId,
      name,
      platform: 'ios',
      epoch: 0,
      ip: null,
      now: Date.now(),
      isAdmin: false,
    });
    if (!made) throw new Error('no device');
    return made.device.id;
  };
  const live = await device(a, 'phone');
  const revoked = await device(a, 'old phone');
  await t.pool.query('UPDATE device_tokens SET revoked_at = NOW() WHERE id = $1', [revoked]);
  const old = await device(b, 'before the password change');
  const sessions = activeSessionIds(store, () => t.db);
  expect((await sessions([b])).get(b)?.sort()).toEqual(['b-open', deviceSessionId(old)].sort());
  await t.pool.query('INSERT INTO user_session_epochs (user_id, epoch) VALUES ($1, 1)', [b]);

  const open = await sessions([a, b, none]);
  expect(open.get(a)?.sort()).toEqual(['a-open', deviceSessionId(live)].sort());
  expect(open.get(b)).toEqual(['b-open']);
  expect(open.get(none)).toBeUndefined();
  expect(open.has(c)).toBe(false);
  expect(await sessions([])).toEqual(new Map());
});
