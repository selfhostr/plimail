// A browser push subscription lives as long as the sign-in that made it (specs/api/auth.md#authpushsubscribe), over
// the real routes and the real session store (PGlite, or the lab server): every way a sign-in ends, the ways it goes
// on, and the subscriptions from before the sign-ins were recorded.
import { createHash, randomUUID } from 'node:crypto';
import { createLogger } from '@plimail/core';
import { createNewMailNotifier, PushStore } from '@plimail/push';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDevice } from '../auth/deviceTokens.ts';
import { hashPassword } from '../auth/password.ts';
import { applyMigrations } from '../migrations.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie } from '../testing.ts';
import { PgUserDirectory } from '../users.ts';
import { sessionHandle } from './authSessions.ts';

const PASSWORD = 'Old-password-1!long';
const NEW_PASSWORD = 'New-password-2!long';
const THIEF = 'https://push.example.test/thief';
const OWN = 'https://push.example.test/own';
const log = createLogger({ logLevel: 'silent' });

let t: TestDb;
let passwordHash = '';
beforeAll(async () => {
  t = await createTestDb();
  passwordHash = await hashPassword(PASSWORD);
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

/** A user with two browsers that both turned their notifications on: the one that goes, and their own. */
async function world() {
  const deps = createTestDeps({}, t.db);
  const store = new PgSessionStore(t.db);
  deps.sessions = store as never;
  deps.users = new PgUserDirectory(t.db, log) as never;
  deps.auth.isPublicHost = async () => true;
  const { app } = createTestApp(deps);
  const user = async (admin = false): Promise<string> =>
    (
      await q('INSERT INTO users (username, password_hash, is_admin) VALUES ($1, $2, $3) RETURNING id', [
        `u-${randomUUID().slice(0, 8)}`,
        passwordHash,
        admin,
      ])
    )[0].id;
  const ann = await user();
  const account: string = (
    await q("INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'a', $2) RETURNING id", [
      ann,
      `${ann}@example.org`,
    ])
  )[0].id;
  const thiefId = `thief-${ann}`;
  const signedIn = (userId: string, id: string) =>
    loginCookie(
      deps,
      {
        userId,
        reauthAt: Date.now(),
        // « Confirm it is you », which an administrator's change of a password asks.
        backupConfirmation: { userId, until: Date.now() + 60_000 },
      },
      id,
    );
  const thief = await signedIn(ann, thiefId);
  const own = await signedIn(ann, `own-${ann}`);
  const call = async (auth: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: {
        ...(auth.startsWith('plmd_') ? { Authorization: `Bearer ${auth}` } : { Cookie: auth }),
        'X-Requested-With': 'Plimail',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  const subscribe = (auth: string, endpoint: string, more = {}) =>
    call(auth, 'POST', '/api/auth/push/subscribe', { endpoint, keys: { p256dh: 'p', auth: 'a' }, ...more });
  expect((await subscribe(thief, THIEF)).status).toBe(200);
  expect((await subscribe(own, OWN)).status).toBe(200);
  /** The browsers a new mail reaches, through a notifier and a store made for it, as after a restart. */
  const reached = async () => {
    const sent: string[] = [];
    await createNewMailNotifier({
      store: new PushStore(t.db),
      send: async (target) => void sent.push(target.endpoint),
      log,
    }).notifyNewMail(ann, account, [
      { id: randomUUID(), subject: 'Your code', fromName: 'Bank', fromEmail: 'b@bank.example' },
    ]);
    return sent.sort();
  };
  const stored = async () =>
    (await q('SELECT endpoint FROM push_subscriptions WHERE user_id = $1 ORDER BY 1', [ann])).map(
      (r) => r.endpoint,
    );
  /** As if the two had subscribed before the sign-ins were recorded, and the server was updated just now. */
  const makeLegacy = async () => {
    await q(
      `DELETE FROM push_subscription_sign_ins WHERE subscription_id IN
        (SELECT id FROM push_subscriptions WHERE user_id = $1)`,
      [ann],
    );
    await applyMigrations(t.db);
  };
  expect(await reached()).toEqual([OWN, THIEF]);
  return { store, ann, user, signedIn, thief, thiefId, own, call, subscribe, reached, stored, makeLegacy };
}
type World = Awaited<ReturnType<typeof world>>;

const admin = async (w: World) => {
  const id = await w.user(true);
  return w.signedIn(id, `admin-${id}`);
};
const okay = (r: { status: number; body: unknown }) =>
  expect(r, JSON.stringify(r.body)).toMatchObject({ status: 200 });

describe('a browser push ends with the sign-in that made it', () => {
  const ways: [string, (w: World) => Promise<unknown>, string[]][] = [
    [
      'sign-out, even without its endpoint',
      async (w) => okay(await w.call(w.thief, 'POST', '/api/auth/logout', {})),
      [OWN],
    ],
    [
      'one session ended',
      async (w) => okay(await w.call(w.own, 'DELETE', `/api/auth/sessions/${sessionHandle(w.thiefId)}`)),
      [OWN],
    ],
    [
      'the others ended',
      async (w) => okay(await w.call(w.own, 'POST', '/api/auth/sessions/revoke-others')),
      [OWN],
    ],
    [
      'a password change',
      async (w) =>
        okay(
          await w.call(w.own, 'POST', '/api/auth/password', {
            currentPassword: PASSWORD,
            newPassword: NEW_PASSWORD,
          }),
        ),
      [OWN],
    ],
    [
      'a password reset',
      async (w) => {
        await q(
          "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + interval '1 hour')",
          [w.ann, createHash('sha256').update(w.ann).digest('hex')],
        );
        okay(await w.call('', 'POST', '/api/auth/reset-password', { token: w.ann, password: NEW_PASSWORD }));
      },
      [],
    ],
    [
      'an admin ending the sessions',
      async (w) => okay(await w.call(await admin(w), 'POST', `/api/admin/users/${w.ann}/sessions/revoke`)),
      [],
    ],
    [
      'an admin setting the password',
      async (w) =>
        okay(
          await w.call(await admin(w), 'POST', `/api/admin/users/${w.ann}/password`, {
            password: NEW_PASSWORD,
          }),
        ),
      [],
    ],
    ['a deleted user', (w) => q('DELETE FROM users WHERE id = $1', [w.ann]), []],
    [
      'the cleaning of the expired sessions',
      async (w) => {
        await q("UPDATE sessions SET expires_at = NOW() - interval '1 second' WHERE id = $1", [w.thiefId]);
        await w.store.prune();
      },
      [OWN],
    ],
  ];
  it.each(ways)('%s: the row goes at once', async (_name, end, left) => {
    const w = await world();
    await end(w);
    expect(await w.stored()).toEqual(left);
    expect(await w.reached()).toEqual(left);
  });

  it.each([
    [
      'expired, not cleaned yet',
      "UPDATE sessions SET expires_at = NOW() - interval '1 second' WHERE id = $1",
    ],
    ['gone from the store', 'DELETE FROM sessions WHERE id = $1'],
  ])('a session %s: nothing is sent, and the send drops the row', async (_name, sql) => {
    const w = await world();
    await q(sql, [w.thiefId]);
    expect(await w.stored()).toEqual([OWN, THIEF]);
    expect(await w.reached()).toEqual([OWN]);
    expect(await w.stored()).toEqual([OWN]);
  });

  it('a session behind the epoch gets nothing, and keeps its row for when its own password change moves it', async () => {
    const w = await world();
    await q('INSERT INTO user_session_epochs (user_id, epoch) VALUES ($1, 1)', [w.ann]);
    expect(await w.reached()).toEqual([]);
    await q(`UPDATE sessions SET data = data || '{"sessionEpoch":1}' WHERE id = $1`, [`own-${w.ann}`]);
    expect(await w.reached()).toEqual([OWN]);
  });

  it('one registered again between the reading and the cleaning stays', async () => {
    const w = await world();
    await q('DELETE FROM sessions WHERE id = $1', [w.thiefId]);
    let reads = 0;
    const db = t.db.withPlugin({
      transformQuery: (a) => a.node,
      transformResult: async (a) => {
        // Right after the list is read: the same browser, signed in again, registers its subscription.
        if (reads++ === 0) await w.subscribe(w.own, THIEF);
        return a.result;
      },
    });
    expect((await new PushStore(db).list(w.ann)).map((s) => s.endpoint)).toEqual([OWN]);
    expect(reads).toBeGreaterThan(1);
    expect(await w.stored()).toEqual([OWN, THIEF]);
    expect(await w.reached()).toEqual([OWN, THIEF]);
  });

  it('sessions that end are still told when their subscriptions cannot be removed', async () => {
    const w = await world();
    const errors: unknown[] = [];
    const store = new PgSessionStore(t.db, { error: (...e: unknown[]) => void errors.push(e) } as never);
    await q('ALTER TABLE push_subscription_sign_ins RENAME TO away');
    try {
      expect(await store.destroy(w.thiefId)).toBe(true);
      expect(await store.destroyUser(w.ann)).toEqual([`own-${w.ann}`]);
    } finally {
      await q('ALTER TABLE away RENAME TO push_subscription_sign_ins');
    }
    expect(errors).toHaveLength(2);
    expect(await w.reached()).toEqual([]);
  });

  it('one made with a device token ends with the token', async () => {
    const w = await world();
    const made = await createDevice(t.db, {
      userId: w.ann,
      name: 'Phone',
      platform: 'ios',
      epoch: 0,
      ip: null,
      now: Date.now(),
      isAdmin: false,
    });
    const endpoint = 'https://push.example.test/token';
    okay(await w.subscribe(made?.token ?? '', endpoint));
    expect(await w.reached()).toEqual([OWN, THIEF, endpoint]);
    okay(await w.call(w.own, 'DELETE', `/api/auth/devices/${made?.device.id}`));
    expect(await w.reached()).toEqual([OWN, THIEF]);
  });
});

describe('a browser that stays signed in goes on receiving', () => {
  it('over a restart, the cleaning, and a session renewed by use', async () => {
    const w = await world();
    await q("UPDATE sessions SET expires_at = NOW() + interval '1 hour' WHERE id = $1", [`own-${w.ann}`]);
    okay(await w.call(w.own, 'GET', '/api/auth/me'));
    await applyMigrations(t.db);
    await w.store.prune();
    expect(await w.reached()).toEqual([OWN, THIEF]);
  });

  it('signed in again, it registers the same subscription under the new session', async () => {
    const w = await world();
    okay(await w.call(w.own, 'POST', '/api/auth/logout', {}));
    const again = await w.signedIn(w.ann, `again-${w.ann}`);
    okay(await w.subscribe(again, OWN));
    expect(await w.reached()).toEqual([OWN, THIEF]);
  });
});

describe('the subscriptions from before the sign-ins were recorded', () => {
  it('go on for 7 days, and a restart does not give them more', async () => {
    const w = await world();
    await w.makeLegacy();
    expect(await w.reached()).toEqual([OWN, THIEF]);
    await q(
      "UPDATE push_subscription_sign_ins SET legacy_until = NOW() - interval '1 second' WHERE legacy_until IS NOT NULL",
    );
    await applyMigrations(t.db);
    // The browser that opened Plimail meanwhile has registered under its session.
    okay(await w.subscribe(w.own, OWN));
    expect(await w.reached()).toEqual([OWN]);
    expect(await w.stored()).toEqual([OWN]);
  });

  it('stop when the user ends a sign-in, and when none is left', async () => {
    const w = await world();
    await w.makeLegacy();
    okay(await w.subscribe(w.own, OWN));
    okay(await w.call(w.own, 'POST', '/api/auth/sessions/revoke-others'));
    expect(await w.stored()).toEqual([OWN]);

    const other = await world();
    await other.makeLegacy();
    await q('DELETE FROM sessions WHERE user_id = $1', [other.ann]);
    expect(await other.reached()).toEqual([]);
  });

  it('`renew` takes one over only for the user who had it', async () => {
    const w = await world();
    await w.makeLegacy();
    const mine = await w.subscribe(w.own, OWN, { renew: true });
    expect(mine).toEqual({ status: 200, body: { ok: true, renewed: true } });
    const bob = await w.user();
    const bobs = await w.subscribe(await w.signedIn(bob, `bob-${bob}`), OWN, { renew: true });
    expect(bobs).toEqual({ status: 200, body: { ok: true, renewed: false } });
    expect(await q('SELECT 1 FROM push_subscriptions WHERE user_id = $1', [bob])).toEqual([]);
    okay(await w.call(w.own, 'DELETE', `/api/auth/sessions/${sessionHandle(w.thiefId)}`));
    expect(await w.reached()).toEqual([OWN]);
  });
});
