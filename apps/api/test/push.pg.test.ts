// PushStore and the notifier of @plimail/push against a real PostgreSQL holding the production schema: the
// dump plus our migrations (createTestDb), so the tables they add (account_notification_folders) are there.
// Skipped unless PLIMAIL_TEST_DATABASE_URL is set; the Lab workflow sets it. See test/README.md.
import { randomUUID } from 'node:crypto';
import { createLogger } from '@plimail/core';
import { createNewMailNotifier, MAX_PUSH_SUBSCRIPTIONS, PushStore } from '@plimail/push';
import { afterAll, describe, expect, it } from 'vitest';
import { PgSessionStore } from '../src/pgSessionStore.ts';
import { SESSION_IDLE_MS } from '../src/session.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';

const url = testDatabaseUrl();
// Top-level await: the database is needed while the suite is being declared. Skipped without a server.
const testDb: TestDb = url ? await createTestDb() : ({} as TestDb);

describe.skipIf(!url)('push store (postgres)', () => {
  const log = createLogger({ logLevel: 'silent' });
  const { db } = testDb;
  const store = new PushStore(db);
  const userId = randomUUID();
  const accountId = randomUUID();
  const stamp = userId.slice(0, 8);

  const signIns = new Map<string, { sessionId: string }>();
  /** One session per user, still there: the subscriptions belong to it. */
  const signIn = async (user: string) => {
    let s = signIns.get(user);
    if (!s) {
      s = { sessionId: `push-${user}` };
      signIns.set(user, s);
      await new PgSessionStore(db).create(
        s.sessionId,
        { userId: user },
        new Date(Date.now() + SESSION_IDLE_MS),
      );
    }
    return s;
  };

  afterAll(async () => {
    await testDb.close();
  });

  it('upserts, lists, refreshes keys and removes subscriptions', async () => {
    await db
      .insertInto('users')
      .values({ id: userId, username: `push-${stamp}` })
      .execute();
    await store.upsert(userId, 'https://push.test/a', 'k1', 'a1', await signIn(userId));
    await store.upsert(userId, 'https://push.test/b', 'k2', 'a2', await signIn(userId));
    await store.upsert(userId, 'https://push.test/a', 'k1b', 'a1b', await signIn(userId));
    const subs = await store.list(userId);
    expect(subs.map((s) => [s.endpoint, s.p256dh, s.auth])).toEqual([
      ['https://push.test/a', 'k1b', 'a1b'],
      ['https://push.test/b', 'k2', 'a2'],
    ]);
    await store.remove(userId, 'https://push.test/b');
    expect((await store.list(userId)).map((s) => s.endpoint)).toEqual(['https://push.test/a']);
  });

  it('keeps at most MAX_PUSH_SUBSCRIPTIONS per user, dropping the oldest', async () => {
    const other = randomUUID();
    await db
      .insertInto('users')
      .values({ id: other, username: `push-cap-${stamp}` })
      .execute();
    try {
      // The cap runs on another user, so this user's subscription is untouched for the next tests.
      for (let i = 0; i < MAX_PUSH_SUBSCRIPTIONS + 3; i++) {
        await store.upsert(other, `https://push.test/cap-${i}`, 'k', 'a', await signIn(other));
      }
      const subs = (await store.list(other)).map((s) => s.endpoint);
      expect(subs).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
      expect(subs).not.toContain('https://push.test/cap-2');
      expect(subs).toContain('https://push.test/cap-3');
      expect(subs.at(-1)).toBe(`https://push.test/cap-${MAX_PUSH_SUBSCRIPTIONS + 2}`);
      // Refreshing an existing one adds no row and drops nothing.
      await store.upsert(other, 'https://push.test/cap-3', 'k2', 'a2', await signIn(other));
      expect(await store.list(other)).toHaveLength(MAX_PUSH_SUBSCRIPTIONS);
      expect((await store.list(userId)).map((s) => s.endpoint)).toEqual(['https://push.test/a']);
    } finally {
      await db.deleteFrom('users').where('id', '=', other).execute();
    }
  });

  it('counts unread INBOX mail of enabled accounts and reads the mute fresh', async () => {
    await db
      .insertInto('email_accounts')
      .values({
        id: accountId,
        user_id: userId,
        name: 'Push',
        email_address: `push-${stamp}@example.org`,
      } as never)
      .execute();
    for (const [i, row] of [
      { folder: 'INBOX', is_read: false },
      { folder: 'INBOX', is_read: false },
      { folder: 'INBOX', is_read: true },
      { folder: 'Archive', is_read: false },
    ].entries()) {
      await db
        .insertInto('messages')
        .values({ account_id: accountId, uid: i + 1, message_id: `<${stamp}-${i}@x>`, ...row } as never)
        .execute();
    }
    expect(await store.unreadCount(userId)).toBe(2);
    expect(await store.accountState(accountId)).toEqual({
      userId,
      muted: false,
      enabled: true,
      folders: ['INBOX'],
      places: 'all',
    });
    await db
      .updateTable('email_accounts')
      .set({ notifications_muted: true })
      .where('id', '=', accountId)
      .execute();
    expect((await store.accountState(accountId))?.muted).toBe(true);
    expect(await store.accountState(randomUUID())).toBeNull();
  });

  it('reads the notification rules from the preferences and the thread ids of messages', async () => {
    expect((await store.notifyRules(userId)).vips.size).toBe(0);
    await db
      .updateTable('users')
      .set({
        preferences: JSON.stringify({
          notifyVips: ['boss@example.org'],
          mutedThreads: [{ id: `<${stamp}-0@x>`, subject: 's' }],
          quietHours: { enabled: true, start: '22:00', end: '07:00', days: [5], timezone: 'Europe/Zurich' },
        }),
      } as never)
      .where('id', '=', userId)
      .execute();
    const rules = await store.notifyRules(userId);
    expect([...rules.vips]).toEqual(['boss@example.org']);
    expect([...rules.mutedThreads]).toEqual([`<${stamp}-0@x>`]);
    expect(rules.quietHours?.timezone).toBe('Europe/Zurich');
    const row = await db
      .selectFrom('messages')
      .select('id')
      .where('message_id', '=', `<${stamp}-0@x>`)
      .executeTakeFirstOrThrow();
    const ids = await store.threadIds([row.id, randomUUID(), 'not-a-uuid']);
    expect([...ids.keys()]).toEqual([row.id]);
    expect(ids.get(row.id)?.messageId).toBe(`<${stamp}-0@x>`);
    expect(ids.get(row.id)?.threadKey).toBeTruthy();
    await db
      .updateTable('users')
      .set({ preferences: '{}' } as never)
      .where('id', '=', userId)
      .execute();
  });

  it('reads the special use of a folder, null when it has none or is unknown', async () => {
    await db
      .insertInto('folders')
      .values([
        { account_id: accountId, name: 'Junk', path: 'Junk', special_use: '\\Junk' },
        { account_id: accountId, name: 'Work', path: 'Work' },
      ])
      .execute();
    expect(await store.folderSpecialUse(accountId, 'Junk')).toBe('\\Junk');
    expect(await store.folderSpecialUse(accountId, 'Work')).toBeNull();
    expect(await store.folderSpecialUse(accountId, 'Nowhere')).toBeNull();
  });

  it('prunes an expired subscription after a 410 and sends nothing while muted', async () => {
    await store.upsert(userId, 'https://push.test/gone', 'k', 'a', await signIn(userId));
    const sent: string[] = [];
    const notifier = createNewMailNotifier({
      store,
      log,
      send: async (t) => {
        if (t.endpoint.endsWith('/gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
        sent.push(t.endpoint);
      },
    });
    const m = { id: randomUUID(), subject: 's', fromName: 'n', fromEmail: 'e@x' };
    await notifier.notifyNewMail(userId, accountId, [m]); // muted from the previous test
    expect(sent).toEqual([]);
    await db
      .updateTable('email_accounts')
      .set({ notifications_muted: false })
      .where('id', '=', accountId)
      .execute();
    await notifier.notifyNewMail(userId, accountId, [{ ...m, id: randomUUID() }]);
    expect(sent).toEqual(['https://push.test/a']);
    expect((await store.list(userId)).map((s) => s.endpoint)).toEqual(['https://push.test/a']);
  });
});
