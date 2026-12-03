// push.* (specs/api/push.md) on a real schema, and the new-mail push to native app installs through a mocked relay.
import { randomUUID } from 'node:crypto';
import { createNewMailNotifier, MAX_PUSH_DEVICES, PushDeviceStore, PushStore } from '@plimail/push';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, loginCookie, type TestDeps } from '../testing.ts';
import { pushDevicesOf } from './push.ts';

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
  return { deps, ann, bob, bobCookie, call };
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
    const first = await w.call('POST', '/api/push/devices', reg({ deviceTokenId: 'dt1' }));
    expect(first.status).toBe(200);
    const device = first.body.device as Row;
    expect(device).toMatchObject({
      platform: 'android',
      deviceTokenId: 'dt1',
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
    expect(JSON.stringify(list.body)).not.toContain('push.example.org');
    // Bob sees none of Ann's.
    expect((await w.call('GET', '/api/push/devices', undefined, w.bobCookie)).body).toEqual({ devices: [] });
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

describe('device token revocation', () => {
  it('drops the installs registered with that token, for that user only', async () => {
    const w = await world();
    await w.call('POST', '/api/push/devices', reg({ deviceTokenId: 'dt9' }));
    await w.call('POST', '/api/push/devices', reg({ endpoint: endpoint(2) }));
    await w.call(
      'POST',
      '/api/push/devices',
      reg({ endpoint: endpoint(3), deviceTokenId: 'dt9' }),
      w.bobCookie,
    );
    const store = pushDevicesOf(w.deps);
    expect(await store.removeForDeviceToken(w.ann, 'dt9')).toBe(1);
    expect((await store.list(w.ann)).map((d) => d.deviceTokenId)).toEqual([null]);
    expect(await store.list(w.bob)).toHaveLength(1);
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
        relayed.push({ endpoint: target.endpoint, body: JSON.parse(body) });
      },
      log: { warn: () => {}, error: () => {} },
      retry: { delays: [], sleep: async () => {} },
    });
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
