import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { globalAgent, createServer as httpsServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { getRequestListener } from '@hono/node-server';
import {
  deviceBody,
  MAX_XWING_PAYLOAD_JSON_BYTES,
  mobileNewMailPayload,
  newMailPayload,
  openXWing,
  type PushSender,
  webPushSender,
  xwingKeyPair,
} from '@plimail/push';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRelay } from '../src/app.ts';
import { hashInstanceToken, InstanceAuth } from '../src/instances.ts';
import { ApnsProvider } from '../src/providers/apns.ts';
import { FcmProvider, fcmConfigFromServiceAccount } from '../src/providers/fcm.ts';
import { RegistrationStore } from '../src/store.ts';
import { decryptAes128gcm, deviceKeys, fakeApns, fakeFcm, vapidKeys } from './helpers.ts';

// packages/push → (HTTPS, Web Push) → relay → (FCM HTTP v1 | APNs HTTP/2) → fake device, which decrypts.
// web-push only speaks HTTPS, so the relay listens with a self-signed localhost certificate trusted here.
const cert = readFileSync(new URL('./fixtures/localhost.crt', import.meta.url));
const key = readFileSync(new URL('./fixtures/localhost.key', import.meta.url));

let server: Server;
let origin: string;
let fcm: Awaited<ReturnType<typeof fakeFcm>>;
let apnsFake: Awaited<ReturnType<typeof fakeApns>>;
let apns: ApnsProvider;
let store: RegistrationStore;
let previousCa: unknown;
let app: Hono;
const vapid = vapidKeys();
const vapidConfig = {
  publicKey: vapid.publicKey,
  privateKey: vapid.privateKey,
  subject: 'mailto:admin@example.org',
};
const INSTANCE_TOKEN = randomBytes(32).toString('base64url');
let sender: PushSender;
let senderWithoutToken: PushSender;

beforeAll(async () => {
  fcm = await fakeFcm();
  apnsFake = await fakeApns();
  apns = new ApnsProvider(apnsFake.config);
  store = new RegistrationStore(':memory:');
  server = httpsServer({ key, cert }, (req, res) => getRequestListener((r) => app.fetch(r))(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  origin = `https://localhost:${(server.address() as AddressInfo).port}`;
  app = createRelay({
    store,
    publicUrl: origin,
    instances: InstanceAuth.parse(`test:${hashInstanceToken(INSTANCE_TOKEN).toString('hex')}`),
    providers: { fcm: new FcmProvider(fcmConfigFromServiceAccount(fcm.serviceAccount, fcm.url)), apns },
    backoff: { attempts: 3, baseMs: 10, maxMs: 100, budgetMs: 2000 },
  });
  // The relay listens on 127.0.0.1 and a random port: these senders opt out of the endpoint guard.
  sender = webPushSender(vapidConfig, { origin, token: INSTANCE_TOKEN }, { allowLocal: true });
  senderWithoutToken = webPushSender(vapidConfig, null, { allowLocal: true });
  previousCa = globalAgent.options.ca;
  globalAgent.options.ca = cert;
});

afterAll(async () => {
  globalAgent.options.ca = previousCa as typeof globalAgent.options.ca;
  apns.close();
  await new Promise<void>((r) => server.close(() => r()));
  await Promise.all([fcm.close(), apnsFake.close()]);
  store.close();
});

async function registerDevice(body: Record<string, unknown>) {
  // In process: the app does what the phone would, and Node's fetch would not trust the test certificate.
  const res = await app.request('/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ applicationServerKey: vapid.publicKey, ...body }),
  });
  return (await res.json()) as { endpoint: string };
}

describe('end to end', () => {
  const payload = newMailPayload(
    [{ id: 'm1', fromName: 'Alice', fromEmail: 'alice@example.org', subject: 'Lunch?' }],
    1,
  );

  it('FCM: the device receives the exact ciphertext and decrypts the new-mail payload', async () => {
    const device = deviceKeys();
    const { endpoint } = await registerDevice({ platform: 'fcm', deviceToken: 'fcm-device-token-e2e-0001' });
    await sender({ endpoint, p256dh: device.p256dh, auth: device.auth }, JSON.stringify(payload));

    const sent = fcm.state.sends.at(-1)?.body.message as { token: string; data: { p: string } };
    expect(sent.token).toBe('fcm-device-token-e2e-0001');
    const clear = decryptAes128gcm(Buffer.from(sent.data.p, 'base64url'), device);
    expect(JSON.parse(clear.toString('utf8'))).toEqual(payload);
  });

  it('APNs: the Notification Service Extension gets the ciphertext and decrypts it', async () => {
    const device = deviceKeys();
    const token = 'cd'.repeat(32);
    const { endpoint } = await registerDevice({ platform: 'apns', deviceToken: token, sandbox: true });
    await sender({ endpoint, p256dh: device.p256dh, auth: device.auth }, JSON.stringify(payload));

    const call = apnsFake.state.calls.at(-1);
    expect(call?.server).toBe('sandbox');
    expect(call?.headers[':path']).toBe(`/3/device/${token}`);
    const clear = decryptAes128gcm(Buffer.from(String(call?.body.p), 'base64url'), device);
    expect(JSON.parse(clear.toString('utf8'))).toEqual(payload);
  });

  it('APNs: the largest push with the X-Wing layer passes the relay and fits APNs, and opens on the phone', async () => {
    const device = deviceKeys();
    const xwing = xwingKeyPair(randomBytes(32));
    const token = 'ab'.repeat(32);
    const { endpoint } = await registerDevice({ platform: 'apns', deviceToken: token });
    const big = mobileNewMailPayload(
      '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b',
      'INBOX',
      [
        {
          id: '0190f3c2-9a1b-7c3d-8e4f-5a6b7c8d9e0f',
          fromName: 'É'.repeat(900),
          fromEmail: null,
          subject: '😀'.repeat(900),
        },
      ],
      Number.MAX_SAFE_INTEGER,
      true,
      Number.MAX_SAFE_INTEGER,
      'Le texte du message '.repeat(100),
      MAX_XWING_PAYLOAD_JSON_BYTES,
    );
    const target = {
      id: 'i1',
      endpoint,
      p256dh: device.p256dh,
      auth: device.auth,
      previews: true,
      xwing: Buffer.from(xwing.publicKey).toString('base64url'),
    };
    const body = deviceBody(target, JSON.stringify(big), { warn: () => {} }, 'u1');
    expect(Buffer.isBuffer(body)).toBe(true);
    await sender(target, body);

    const call = apnsFake.state.calls.at(-1);
    expect(call?.headers[':path']).toBe(`/3/device/${token}`);
    expect(Buffer.byteLength(JSON.stringify(call?.body))).toBeLessThanOrEqual(4096);
    const frame = decryptAes128gcm(Buffer.from(String(call?.body.p), 'base64url'), device);
    expect(JSON.parse(openXWing(xwing.seed, frame).toString('utf8'))).toEqual(big);
  });

  it('an uninstalled app makes the sender see 410, so packages/push drops the subscription', async () => {
    const device = deviceKeys();
    const { endpoint } = await registerDevice({ platform: 'fcm', deviceToken: 'fcm-device-token-e2e-gone' });
    fcm.state.reply = { status: 404, body: '{"error":{"details":[{"errorCode":"UNREGISTERED"}]}}' };
    try {
      await expect(
        sender({ endpoint, p256dh: device.p256dh, auth: device.auth }, '{}'),
      ).rejects.toMatchObject({
        statusCode: 410,
      });
      await expect(
        sender({ endpoint, p256dh: device.p256dh, auth: device.auth }, '{}'),
      ).rejects.toMatchObject({
        statusCode: 404,
      });
    } finally {
      fcm.state.reply = { status: 200, body: '{}' };
    }
  });

  it('APNs 410 Unregistered also reaches the sender as 410', async () => {
    const device = deviceKeys();
    const { endpoint } = await registerDevice({ platform: 'apns', deviceToken: 'ef'.repeat(32) });
    apnsFake.state.queue.push({ status: 410, body: '{"reason":"Unregistered"}' });
    await expect(sender({ endpoint, p256dh: device.p256dh, auth: device.auth }, '{}')).rejects.toMatchObject({
      statusCode: 410,
    });
  });

  it('rides out FCM 503 and 429 with backoff, and the device still gets the message', async () => {
    const device = deviceKeys();
    const { endpoint } = await registerDevice({ platform: 'fcm', deviceToken: 'fcm-device-token-e2e-busy' });
    const before = fcm.state.sends.length;
    fcm.state.queue.push(
      { status: 503, body: '{}' },
      { status: 429, body: '{}', headers: { 'retry-after': '0' } },
    );
    await sender({ endpoint, p256dh: device.p256dh, auth: device.auth }, JSON.stringify(payload));
    expect(fcm.state.sends.length - before).toBe(3);
    const sent = fcm.state.sends.at(-1)?.body.message as { data: { p: string } };
    expect(JSON.parse(decryptAes128gcm(Buffer.from(sent.data.p, 'base64url'), device).toString())).toEqual(
      payload,
    );
  });

  it('an instance without the relay token is refused 401 and nothing reaches FCM', async () => {
    const device = deviceKeys();
    const { endpoint } = await registerDevice({ platform: 'fcm', deviceToken: 'fcm-device-token-e2e-nokey' });
    const before = fcm.state.sends.length;
    await expect(
      senderWithoutToken({ endpoint, p256dh: device.p256dh, auth: device.auth }, '{}'),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(fcm.state.sends.length).toBe(before);
  });
});
