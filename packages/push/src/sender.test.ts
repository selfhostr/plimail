import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, globalAgent, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUSH_TTL_SECONDS, webPushSender } from './sender.ts';

// web-push only speaks HTTPS: a local push service with a self-signed localhost certificate trusted here.
const cert = readFileSync(new URL('./fixtures/localhost.crt', import.meta.url));
const key = readFileSync(new URL('./fixtures/localhost.key', import.meta.url));

const ecKey = () => generateKeyPairSync('ec', { namedCurve: 'P-256' });
const raw = (k: ReturnType<typeof ecKey>['publicKey']) => {
  const jwk = k.export({ format: 'jwk' });
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? '', 'base64url'),
    Buffer.from(jwk.y ?? '', 'base64url'),
  ]);
};

const received: { headers: Record<string, unknown>; body: Buffer }[] = [];
let status = 201;
let server: Server;
let endpoint: string;
let previousCa: unknown;

beforeAll(async () => {
  server = createServer({ key, cert }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(status).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  endpoint = `https://localhost:${(server.address() as AddressInfo).port}/push/abc`;
  previousCa = globalAgent.options.ca;
  globalAgent.options.ca = cert;
});

afterAll(async () => {
  globalAgent.options.ca = previousCa as typeof globalAgent.options.ca;
  await new Promise<void>((r) => server.close(() => r()));
});

describe('webPushSender', () => {
  const vapidPair = ecKey();
  const vapid = {
    publicKey: raw(vapidPair.publicKey).toString('base64url'),
    privateKey: vapidPair.privateKey.export({ format: 'jwk' }).d ?? '',
    subject: 'mailto:admin@example.org',
  };
  const target = {
    endpoint: '',
    p256dh: raw(ecKey().publicKey).toString('base64url'),
    auth: 'AAAAAAAAAAAAAAAAAAAAAA',
  };

  it('POSTs an encrypted aes128gcm body with TTL and a VAPID Authorization', async () => {
    status = 201;
    await webPushSender(vapid)({ ...target, endpoint }, '{"title":"Hi"}');
    const req = received.at(-1);
    expect(req?.headers['content-encoding']).toBe('aes128gcm');
    expect(req?.headers.ttl).toBe(String(PUSH_TTL_SECONDS));
    expect(String(req?.headers.authorization)).toMatch(
      new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${vapid.publicKey}$`),
    );
    expect(req?.body.includes('Hi')).toBe(false);
  });

  it('sends the instance token to its relay only, never to another push service', async () => {
    status = 201;
    const relay = { origin: new URL(endpoint).origin, token: 'r'.repeat(43) };
    await webPushSender(vapid, relay)({ ...target, endpoint }, '{}');
    expect(received.at(-1)?.headers['x-relay-token']).toBe(relay.token);
    await webPushSender(vapid, { ...relay, origin: 'https://push.example.org' })(
      { ...target, endpoint },
      '{}',
    );
    expect(received.at(-1)?.headers['x-relay-token']).toBeUndefined();
  });

  it('rejects with the statusCode of the push service, which tells notify.ts to drop the subscription', async () => {
    status = 410;
    await expect(webPushSender(vapid)({ ...target, endpoint }, '{}')).rejects.toMatchObject({
      statusCode: 410,
    });
  });
});
