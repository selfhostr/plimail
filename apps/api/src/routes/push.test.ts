// push.* (specs/api/push.md) on a real schema, and the new-mail push to native app installs through a mocked relay.
import { randomUUID } from 'node:crypto';
import {
  createNewMailNotifier,
  fanOutToDevices,
  MAX_PUSH_DEVICES,
  openXWing,
  PushDeviceStore,
  PushStore,
  xwingKeyPair,
} from '@plimail/push';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createChatPusher } from '../chat/push.ts';
import { PgSessionStore } from '../pgSessionStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { subscribeBrowser } from '../testing/push.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { pushDevicesOf, REGISTERS_PER_MINUTE } from './push.ts';

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const RELAY = 'https://push.example.org';
const P256DH = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 7)]).toString('base64url');
const AUTH = Buffer.alloc(16, 3).toString('base64url');
const endpoint = (i: number | string) => `${RELAY}/push/${`tok${i}`.padEnd(32, 'x')}`;

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function user(): Promise<string> {
  const [r] = await q("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [
    `p-${++n}-${randomUUID().slice(0, 8)}`,
  ]);
  return r?.id as string;
}

const reg = (over: Record<string, unknown> = {}) => ({
  platform: 'android',
  endpoint: endpoint(1),
  keys: { p256dh: P256DH, auth: AUTH },
  appVersion: '0.1.0',
  locale: 'fr-CH',
  ...over,
});

async function world(
  config: Partial<TestDeps['config']> = { vapidPublicKey: 'BPub', pushRelayOrigin: RELAY },
) {
  const deps: TestDeps = createTestDeps(config);
  deps.db = t.db;
  // Sessions in Postgres, as in production: a cookie-session install pushes only while its session row lives.
  deps.sessions = new PgSessionStore(t.db) as never;
  const { app } = createTestApp(deps);
  const ann = await user();
  const bob = await user();
  deps.users.add(ann);
  deps.users.add(bob);
  const annCookie = await loginCookie(deps, { userId: ann });
  const bobCookie = await loginCookie(deps, { userId: bob });
  const call = async (method: string, path: string, body?: unknown, cookie = annCookie) => {
    const res = await app.request(path, {
      method,
      headers: {
        cookie,
        'X-Requested-With': 'Plimail',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Row };
  };
  return { deps, ann, bob, annCookie, bobCookie, call };
}

describe('push.config', () => {
  it('gives the VAPID key and the relay origin, null without either', async () => {
    const w = await world();
    expect((await w.call('GET', '/api/push/config')).body).toEqual({
      vapidPublicKey: 'BPub',
      relayUrl: RELAY,
    });
    const none = await world({ vapidPublicKey: null, pushRelayOrigin: RELAY });
    expect((await none.call('GET', '/api/push/config')).body).toEqual({
      vapidPublicKey: null,
      relayUrl: null,
    });
  });
});

describe('push.registerDevice', () => {
  it('answers 503 without a relay', async () => {
    const w = await world({ vapidPublicKey: 'BPub', pushRelayOrigin: null });
    const res = await w.call('POST', '/api/push/devices', reg());
    expect(res.status).toBe(503);
  });

  it('refuses an endpoint off the relay, bad keys and a bad body', async () => {
    const w = await world();
    for (const bad of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://push.example.org/elsewhere/abcdefghijklmnopqrstuvwx',
      `http://push.example.org/push/${'a'.repeat(32)}`,
      `${endpoint(1)}?x=1`,
      'not a url',
    ]) {
      const res = await w.call('POST', '/api/push/devices', reg({ endpoint: bad }));
      expect(res.status, bad).toBe(400);
    }
    const wrongKey = Buffer.alloc(65, 7).toString('base64url');
    expect(
      (await w.call('POST', '/api/push/devices', reg({ keys: { p256dh: wrongKey, auth: AUTH } }))).status,
    ).toBe(400);
    expect((await w.call('POST', '/api/push/devices', reg({ platform: 'web' }))).status).toBe(400);
    expect((await w.call('POST', '/api/push/devices', reg({ token: 'x', locale: '??' }))).status).toBe(400);
  });

  it('registers, updates in place, replaces a browser subscription on the same endpoint, and lists', async () => {
    const w = await world();
    await q('INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4)', [
      w.ann,
      endpoint(1),
      'k',
      'a',
    ]);
    // A device token id in the body is ignored: the install is tied to the request's own sign-in.
    const first = await w.call('POST', '/api/push/devices', reg({ deviceTokenId: 'dt1' }));
    expect(first.status).toBe(200);
    const device = first.body.device as Row;
    expect(device).toMatchObject({
      platform: 'android',
      deviceTokenId: null,
      appVersion: '0.1.0',
      locale: 'fr-CH',
      previews: false,
      lastPushAt: null,
    });
    expect(device).not.toHaveProperty('endpoint');
    expect(await q('SELECT 1 FROM push_subscriptions WHERE user_id = $1', [w.ann])).toEqual([]);

    const again = await w.call('POST', '/api/push/devices', reg({ appVersion: '0.2.0', previews: true }));
    expect((again.body.device as Row).id).toBe(device.id);
    expect(again.body.device).toMatchObject({ appVersion: '0.2.0', previews: true, deviceTokenId: null });

    await w.call('POST', '/api/push/devices', reg({ platform: 'ios', endpoint: endpoint(2) }));
    const list = await w.call('GET', '/api/push/devices');
    expect((list.body.devices as Row[]).map((d) => d.platform)).toEqual(['android', 'ios']);
    // Never an endpoint; the key and the relay an app compares its registration with, as in push.config.
    expect(JSON.stringify(list.body.devices)).not.toContain('push.example.org');
    expect(list.body).toMatchObject({ vapidPublicKey: 'BPub', relayUrl: RELAY });
    // Bob sees none of Ann's.
    expect((await w.call('GET', '/api/push/devices', undefined, w.bobCookie)).body).toEqual({
      devices: [],
      vapidPublicKey: 'BPub',
      relayUrl: RELAY,
    });
  });

  it(`refuses more than ${MAX_PUSH_DEVICES} installs, but still updates an existing one`, async () => {
    const w = await world();
    for (let i = 0; i < MAX_PUSH_DEVICES; i++) {
      expect((await w.call('POST', '/api/push/devices', reg({ endpoint: endpoint(`c${i}`) }))).status).toBe(
        200,
      );
    }
    expect((await w.call('POST', '/api/push/devices', reg({ endpoint: endpoint('over') }))).status).toBe(409);
    expect(
      (await w.call('POST', '/api/push/devices', reg({ endpoint: endpoint('c0'), locale: 'de' }))).status,
    ).toBe(200);
  });
});

describe('push.registerDevice rate limit', () => {
  it(`answers 429 with Retry-After past ${REGISTERS_PER_MINUTE} calls a minute, per user`, async () => {
    const w = await world();
    for (let i = 0; i < REGISTERS_PER_MINUTE; i++) {
      expect((await w.call('POST', '/api/push/devices', reg())).status).toBe(200);
    }
    const over = await w.call('POST', '/api/push/devices', reg());
    expect(over).toEqual({
      status: 429,
      body: { error: 'Too many push registrations. Try again in a minute.' },
    });
    expect((await w.call('POST', '/api/push/devices', reg(), w.bobCookie)).status).toBe(200);
  });
});

describe('push.unregisterDevice', () => {
  it('deletes the user’s own install only', async () => {
    const w = await world();
    const id = ((await w.call('POST', '/api/push/devices', reg())).body.device as Row).id as string;
    expect((await w.call('DELETE', `/api/push/devices/${id}`, undefined, w.bobCookie)).status).toBe(404);
    expect((await w.call('DELETE', '/api/push/devices/not-an-id')).status).toBe(400);
    expect((await w.call('DELETE', `/api/push/devices/${id}`)).body).toEqual({ ok: true });
    expect((await w.call('DELETE', `/api/push/devices/${id}`)).status).toBe(404);
  });
});

describe('one phone, two users', () => {
  it('moves the endpoint to the last user who registers it: the first one stops getting pushes there', async () => {
    const w = await world();
    const annDevice = (await w.call('POST', '/api/push/devices', reg({ previews: true }))).body.device as Row;
    await q('INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4)', [
      w.ann,
      endpoint(1),
      'k',
      'a',
    ]);
    const bobDevice = (await w.call('POST', '/api/push/devices', reg(), w.bobCookie)).body.device as Row;
    expect(bobDevice.id).not.toBe(annDevice.id);
    expect((await w.call('GET', '/api/push/devices')).body).toMatchObject({ devices: [] });
    expect(await q('SELECT 1 FROM push_subscriptions WHERE endpoint = $1', [endpoint(1)])).toEqual([]);
    const store = pushDevicesOf(w.deps);
    expect(await store.targets(w.ann)).toEqual([]);
    expect((await store.targets(w.bob)).map((d) => d.endpoint)).toEqual([endpoint(1)]);
  });
});

describe('an install lives as long as the sign-in that registered it', () => {
  it("a cookie-session install stops at that session's logout, and when the session is gone", async () => {
    const w = await world();
    await w.call('POST', '/api/push/devices', reg());
    const store = pushDevicesOf(w.deps);
    expect(await store.targets(w.ann)).toHaveLength(1);
    // Another session of Ann (another phone) whose row disappears (expired, revoked): its install goes too.
    const other = await loginCookie(w.deps, { userId: w.ann });
    await w.call('POST', '/api/push/devices', reg({ endpoint: endpoint(2) }), other);
    await q(
      `DELETE FROM sessions WHERE encode(sha256(convert_to(id, 'UTF8')), 'hex') =
        (SELECT session_hash FROM push_devices WHERE endpoint = $1)`,
      [endpoint(2)],
    );
    expect((await store.targets(w.ann)).map((d) => d.endpoint)).toEqual([endpoint(1)]);
    expect((await store.list(w.ann)).length).toBe(1);
    // A session on an older epoch (password changed) no longer pushes.
    await q('INSERT INTO user_session_epochs (user_id, epoch) VALUES ($1, 5)', [w.ann]);
    expect(await store.targets(w.ann)).toEqual([]);
    await q('DELETE FROM user_session_epochs WHERE user_id = $1', [w.ann]);

    await w.call('POST', '/api/push/devices', reg({ endpoint: endpoint(3) }));
    const out = await w.call('POST', '/api/auth/logout', {});
    expect(out.status).toBe(200);
    expect(await store.list(w.ann)).toEqual([]);
  });

  it('a device-token install pushes only while its token is valid', async () => {
    const w = await world();
    // The table of the device token work (migration 0023_device_tokens), when not migrated here yet.
    await q(`CREATE TABLE IF NOT EXISTS device_tokens (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, platform TEXT NOT NULL, epoch INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_used_at TIMESTAMPTZ, last_ip TEXT, revoked_at TIMESTAMPTZ)`);
    const token = async (over = '') =>
      (
        await q(
          `INSERT INTO device_tokens (user_id, token_hash, name, platform${over ? `, ${over.split('=')[0]}` : ''})
           VALUES ($1, $2, 'Pixel', 'android'${over ? `, ${over.split('=')[1]}` : ''}) RETURNING id`,
          [w.ann, randomUUID()],
        )
      )[0]?.id as string;
    const live = await token();
    const revoked = await token();
    const idle = await token("last_used_at=NOW() - interval '91 days'");
    const oldEpoch = await token('epoch=0');
    const store = new PushDeviceStore(t.db);
    const add = (i: string, deviceTokenId: string) =>
      store.upsert(w.ann, {
        platform: 'android',
        endpoint: endpoint(i),
        p256dh: P256DH,
        auth: AUTH,
        signIn: { deviceTokenId },
        appVersion: '1',
        locale: 'en',
        previews: false,
      });
    for (const [i, id] of [
      ['live', live],
      ['revoked', revoked],
      ['idle', idle],
      ['epoch', oldEpoch],
      ['unknown', randomUUID()],
    ] as const) {
      await add(i, id);
    }
    await q('UPDATE device_tokens SET revoked_at = NOW() WHERE id = $1', [revoked]);
    await q('UPDATE device_tokens SET epoch = 1 WHERE id <> $1', [oldEpoch]);
    await q('INSERT INTO user_session_epochs (user_id, epoch) VALUES ($1, 1)', [w.ann]);
    expect((await store.targets(w.ann)).map((d) => d.endpoint)).toEqual([endpoint('live')]);
    expect((await store.list(w.ann)).map((d) => d.deviceTokenId)).toEqual([live]);
    // The eager cleanup on revoke.
    expect(await store.removeForDeviceToken(w.ann, live)).toBe(1);
    expect(await store.list(w.ann)).toEqual([]);
  });
});

describe('new mail to native apps through a mocked relay', () => {
  it('sends the minimal payload, drops an install the relay says is gone, and stamps lastPushAt', async () => {
    const w = await world();
    const [acc] = await q(
      "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Ann', 'ann@example.org') RETURNING id",
      [w.ann],
    );
    const accountId = acc?.id as string;
    const kept = ((await w.call('POST', '/api/push/devices', reg())).body.device as Row).id;
    await w.call('POST', '/api/push/devices', reg({ endpoint: endpoint('gone'), platform: 'ios' }));

    // The relay: 201 for a live install, 410 when FCM/APNs said the device is gone.
    const relayed: Array<{ endpoint: string; body: Row }> = [];
    const notifier = createNewMailNotifier({
      store: new PushStore(t.db),
      devices: new PushDeviceStore(t.db),
      send: async (target, body) => {
        if (target.endpoint === endpoint('gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
        relayed.push({ endpoint: target.endpoint, body: JSON.parse(String(body)) });
      },
      log: { warn: () => {}, error: () => {} },
      retry: { delays: [], sleep: async () => {} },
    });
    // Bob, with no browser and no app, costs nothing.
    await notifier.notifyNewMail(
      w.bob,
      accountId,
      [{ id: 'x', subject: 's', fromName: null, fromEmail: null }],
      1,
    );
    expect(relayed).toEqual([]);
    await notifier.notifyNewMail(
      w.ann,
      accountId,
      [{ id: 'msg-1', subject: 'Secret plans', fromName: 'Eve', fromEmail: 'eve@example.org' }],
      1,
    );
    expect(relayed).toEqual([
      {
        endpoint: endpoint(1),
        body: {
          v: 1,
          type: 'new_mail',
          accountId,
          folder: 'INBOX',
          count: 1,
          messageId: 'msg-1',
          unreadCount: 0,
        },
      },
    ]);
    const list = (await w.call('GET', '/api/push/devices')).body.devices as Row[];
    expect(list.map((d) => d.id)).toEqual([kept]);
    expect(list[0]?.lastPushAt).toEqual(expect.any(String));

    // A muted account pushes nothing.
    await q('UPDATE email_accounts SET notifications_muted = true WHERE id = $1', [accountId]);
    relayed.length = 0;
    await notifier.notifyNewMail(
      w.ann,
      accountId,
      [{ id: 'msg-2', subject: 's', fromName: null, fromEmail: null }],
      1,
    );
    expect(relayed).toEqual([]);
  });
});

describe('the X-Wing key of an install (post-quantum layer)', () => {
  const pair = xwingKeyPair(Buffer.alloc(32, 7));
  const XWING = Buffer.from(pair.publicKey).toString('base64url');
  const keys = (xwing?: string) => ({
    p256dh: P256DH,
    auth: AUTH,
    ...(xwing === undefined ? {} : { xwing }),
  });
  const stored = async (ep: string) =>
    (await q('SELECT xwing_key FROM push_devices WHERE endpoint = $1', [ep]))[0]?.xwing_key;

  it('refuses a key that is not one, as it refuses bad Web Push keys', async () => {
    const w = await world();
    for (const bad of [
      XWING.slice(0, -2),
      Buffer.alloc(1216, 0xff).toString('base64url'), // fails ML-KEM's modulus check
      `${XWING.slice(0, -1)}=`,
    ]) {
      expect((await w.call('POST', '/api/push/devices', reg({ keys: keys(bad) }))).status).toBe(400);
    }
  });

  it('without the xwing_key column, registers the install for RFC 8291 and warns', async () => {
    // As before migration 0066 has run; the describe below puts the column back.
    await q('ALTER TABLE push_devices DROP COLUMN IF EXISTS xwing_key');
    const w = await world();
    const warn = vi.spyOn(w.deps.log, 'warn');
    const res = await w.call('POST', '/api/push/devices', reg({ platform: 'ios', keys: keys(XWING) }));
    expect(res.status).toBe(200);
    expect(warn).toHaveBeenCalledWith(
      { userId: w.ann },
      'push: X-Wing key not kept, push_devices has no xwing_key column yet',
    );
    const [target] = await new PushDeviceStore(t.db).targets(w.ann);
    expect(target?.xwing).toBeNull();
  });

  describe('once the column exists', () => {
    // What migration 0066 adds; the test above dropped it.
    beforeAll(async () => {
      await q('ALTER TABLE push_devices ADD COLUMN IF NOT EXISTS xwing_key TEXT');
    });

    it('keeps the key, and a registration without one clears it', async () => {
      const w = await world();
      const warn = vi.spyOn(w.deps.log, 'warn');
      await w.call('POST', '/api/push/devices', reg({ platform: 'ios', keys: keys(XWING) }));
      expect(await stored(endpoint(1))).toBe(XWING);
      expect(warn).not.toHaveBeenCalled();
      const [target] = await new PushDeviceStore(t.db).targets(w.ann);
      expect(target?.xwing).toBe(XWING);
      await w.call('POST', '/api/push/devices', reg({ platform: 'ios', keys: keys() }));
      expect(await stored(endpoint(1))).toBeNull();
    });

    it('new mail reaches the X-Wing install sealed, and the Android one as JSON', async () => {
      const w = await world();
      const [acc] = await q(
        "INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'Ann', 'ann@example.org') RETURNING id",
        [w.ann],
      );
      await w.call('POST', '/api/push/devices', reg({ platform: 'ios', keys: keys(XWING), previews: true }));
      await w.call('POST', '/api/push/devices', reg({ endpoint: endpoint(2) }));
      const relayed: Record<string, string | Buffer> = {};
      const notifier = createNewMailNotifier({
        store: new PushStore(t.db),
        devices: new PushDeviceStore(t.db),
        send: async (target, body) => {
          relayed[target.endpoint] = body;
        },
        log: { warn: () => {}, error: () => {} },
        retry: { delays: [], sleep: async () => {} },
      });
      await notifier.notifyNewMail(
        w.ann,
        acc?.id as string,
        [{ id: 'msg-1', subject: 'Secret plans', fromName: 'Eve', fromEmail: 'eve@example.org' }],
        1,
      );
      const ios = relayed[endpoint(1)];
      expect(Buffer.isBuffer(ios)).toBe(true);
      expect(String(ios)).not.toContain('Secret plans');
      expect(JSON.parse(openXWing(pair.seed, ios as Buffer).toString('utf8'))).toMatchObject({
        messageId: 'msg-1',
        from: 'Eve',
        subject: 'Secret plans',
      });
      expect(JSON.parse(String(relayed[endpoint(2)]))).toMatchObject({ messageId: 'msg-1' });
    });
  });
});

describe('push.registerDevice features', () => {
  it('keeps the known features an install declares, replaced by each registration', async () => {
    const w = await world();
    const store = new PushDeviceStore(t.db);
    const features = async () => (await store.targets(w.ann)).map((d) => d.features);
    const res = await w.call(
      'POST',
      '/api/push/devices',
      reg({
        endpoint: endpoint('f1'),
        features: ['calendar_reminder', 'some_later_push', 'calendar_reminder'],
      }),
    );
    expect(res.status).toBe(200);
    expect(await features()).toEqual([['calendar_reminder']]);
    // An app version that no longer sends it stops getting reminders.
    await w.call('POST', '/api/push/devices', reg({ endpoint: endpoint('f1') }));
    expect(await features()).toEqual([[]]);
    expect((await w.call('POST', '/api/push/devices', reg({ features: ['Bad name'] }))).status).toBe(400);
  });

  it('a push for a feature reaches only the installs that declared it', async () => {
    const w = await world();
    await w.call('POST', '/api/push/devices', reg({ platform: 'ios', endpoint: endpoint('f2') }));
    await w.call(
      'POST',
      '/api/push/devices',
      reg({ platform: 'ios', endpoint: endpoint('f3'), features: ['calendar_reminder'] }),
    );
    const sent: string[] = [];
    const reached = await fanOutToDevices(
      {
        devices: new PushDeviceStore(t.db),
        send: async (target) => void sent.push(target.endpoint),
        log: { warn: () => {}, error: () => {} },
        retry: { delays: [], sleep: async () => {} },
      },
      w.ann,
      () => '{"v":1,"type":"calendar_reminder"}',
      { feature: 'calendar_reminder' },
    );
    expect(reached).toBe(1);
    expect(sent).toEqual([endpoint('f3')]);
  });

  it('keeps chat, and a chat message reaches only the installs that declared it', async () => {
    const w = await world();
    await w.call(
      'POST',
      '/api/push/devices',
      reg({ endpoint: endpoint('c1'), features: ['calendar_reminder'] }),
    );
    const res = await w.call(
      'POST',
      '/api/push/devices',
      reg({ endpoint: endpoint('c2'), features: ['chat', 'calendar_reminder'] }),
    );
    expect(res.status).toBe(200);
    const store = new PushDeviceStore(t.db);
    expect((await store.targets(w.ann)).map((d) => d.features).sort()).toEqual([
      ['calendar_reminder'],
      ['calendar_reminder', 'chat'],
    ]);
    const sent: Array<{ endpoint: string; body: string }> = [];
    const pusher = createChatPusher({
      fanout: {
        devices: store,
        send: async (target, body) => void sent.push({ endpoint: target.endpoint, body: String(body) }),
        log: { warn: () => {}, error: () => {} },
        retry: { delays: [], sleep: async () => {} },
      },
      log: { info: () => {}, warn: () => {}, error: () => {} },
      attention: () => null,
      rules: async () => ({ quietHours: null }),
      env: {},
    });
    const outcome = await pusher.notify(
      {
        conversationId: 'd0000000-0000-4000-8000-000000000004',
        kind: 'team',
        teamName: 'support',
        messageId: 'e0000000-0000-4000-8000-000000000005',
        seq: '1',
        authorId: null,
        authorName: 'CI',
        excerpt: 'build ok',
        mentions: [],
      },
      [w.ann],
    );
    expect(outcome.get(w.ann)).toBe('sent');
    expect(sent.map((s) => s.endpoint)).toEqual([endpoint('c2')]);
    expect(JSON.parse(sent[0]?.body ?? '{}')).toMatchObject({
      type: 'chat_message',
      conversationName: 'support',
    });
  });

  it('a chat message reaches the browsers of the members only, and drops an expired one', async () => {
    const w = await world();
    const sub = (userId: string, name: string) =>
      subscribeBrowser(t.db, userId, `https://push.example/${name}`);
    await sub(w.ann, 'ann-live');
    await sub(w.ann, 'ann-gone');
    // bob is in another organisation: not a member of the conversation, never pushed
    await sub(w.bob, 'bob');
    const sent: Array<{ endpoint: string; body: Row }> = [];
    const pusher = createChatPusher({
      web: {
        store: new PushStore(t.db),
        send: async (target, body) => {
          if (target.endpoint.endsWith('/ann-gone'))
            throw Object.assign(new Error('gone'), { statusCode: 410 });
          sent.push({ endpoint: target.endpoint, body: JSON.parse(String(body)) });
        },
      },
      log: { info: () => {}, warn: () => {}, error: () => {} },
      attention: () => null,
      rules: async () => ({ quietHours: null }),
      env: {},
    });
    const outcome = await pusher.notify(
      {
        conversationId: 'd0000000-0000-4000-8000-000000000004',
        kind: 'team',
        teamName: 'support',
        messageId: 'e0000000-0000-4000-8000-000000000005',
        seq: '1',
        authorId: null,
        authorName: 'CI',
        excerpt: 'build ok',
        mentions: [],
      },
      [w.ann],
    );
    expect(outcome.get(w.ann)).toBe('sent');
    expect(sent.map((s) => s.endpoint)).toEqual(['https://push.example/ann-live']);
    expect(sent[0]?.body).toMatchObject({ kind: 'chat_message', title: 'support', body: 'CI: build ok' });
    const left = await q(
      'SELECT user_id, endpoint FROM push_subscriptions WHERE user_id = ANY($1) ORDER BY endpoint',
      [[w.ann, w.bob]],
    );
    expect(left.map((r) => r.endpoint)).toEqual([
      'https://push.example/ann-live',
      'https://push.example/bob',
    ]);
  });
});
