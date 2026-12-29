import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { createServer, globalAgent, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PUSH_TTL_SECONDS, PushEndpointRefused, webPushSender } from './sender.ts';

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

/** Answers without end, as fast as it is read; `flooded` counts what went out. */
let flooded = 0;
let floodClosed: Promise<void> = Promise.resolve();
function flood(res: ServerResponse) {
  const block = Buffer.alloc(64 * 1024, 0x61);
  let open = true;
  floodClosed = new Promise((r) =>
    res.on('close', () => {
      open = false;
      r();
    }),
  );
  res.on('error', () => {});
  res.writeHead(status, { 'Retry-After': '7' });
  const more = () => {
    // Bounded, so that a sender that reads everything ends this test instead of the machine.
    while (open && flooded < 64 * 1024 * 1024) {
      flooded += block.length;
      if (!res.write(block)) return void res.once('drain', more);
    }
    if (open) res.end();
  };
  more();
}

/** Answers one byte at a time, often enough for the socket never to be silent. */
function drip(res: ServerResponse) {
  res.writeHead(status, { 'Retry-After': '7' });
  const timer = setInterval(() => res.write('a'), 20);
  res.on('close', () => clearInterval(timer));
  res.on('error', () => {});
}

/** The local push service sits on 127.0.0.1 and a random port: the tests that talk to it opt out of the guard. */
const local = { allowLocal: true };

beforeAll(async () => {
  server = createServer({ key, cert }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url?.endsWith('/stall')) return; // a push service that never answers
      if (req.url?.endsWith('/flood')) return flood(res);
      if (req.url?.endsWith('/drip')) return drip(res);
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
    await webPushSender(vapid, null, local)({ ...target, endpoint }, '{"title":"Hi"}');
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
    await webPushSender(vapid, relay, local)({ ...target, endpoint }, '{}');
    expect(received.at(-1)?.headers['x-relay-token']).toBe(relay.token);
    await webPushSender(
      vapid,
      { ...relay, origin: 'https://push.example.org' },
      local,
    )({ ...target, endpoint }, '{}');
    expect(received.at(-1)?.headers['x-relay-token']).toBeUndefined();
  });

  it('asks for a clear icon of its relay only, and only when told to', async () => {
    status = 201;
    const relay = { origin: new URL(endpoint).origin, token: 'r'.repeat(43) };
    const clear = { topic: 'sync', clearBadge: true };
    await webPushSender(vapid, relay, local)({ ...target, endpoint }, '{}', clear);
    expect(received.at(-1)?.headers).toMatchObject({ 'x-app-badge': '0', topic: 'sync' });
    await webPushSender(vapid, relay, local)({ ...target, endpoint }, '{}', { topic: 'sync' });
    expect(received.at(-1)?.headers['x-app-badge']).toBeUndefined();
    await webPushSender(vapid, null, local)({ ...target, endpoint }, '{}', clear);
    expect(received.at(-1)?.headers['x-app-badge']).toBeUndefined();
  });

  it('rejects with the statusCode of the push service, which tells notify.ts to drop the subscription', async () => {
    status = 410;
    await expect(webPushSender(vapid, null, local)({ ...target, endpoint }, '{}')).rejects.toMatchObject({
      statusCode: 410,
    });
  });

  it('gives up on a push service that never answers instead of waiting forever', async () => {
    const stall = endpoint.replace(/\/abc$/, '/stall');
    await expect(
      webPushSender(vapid, null, { ...local, timeoutMs: 200 })({ ...target, endpoint: stall }, '{}'),
    ).rejects.toThrow();
  });

  it('reads a few KB of an answer that never ends, keeps its status and headers, and closes the connection', async () => {
    status = 503;
    flooded = 0;
    const send = webPushSender(vapid, null, local);
    const err = await send({ ...target, endpoint: endpoint.replace(/\/abc$/, '/flood') }, '{}').then(
      () => null,
      (e: { statusCode: number; headers: Record<string, string>; body: string }) => e,
    );
    expect(err).toMatchObject({ statusCode: 503, headers: { 'retry-after': '7' } });
    expect(err?.body.length).toBeLessThanOrEqual(4096);
    await floodClosed;
    expect(flooded).toBeLessThan(16 * 1024 * 1024);
  });

  it('takes an accepted push as sent without reading the body behind it', async () => {
    status = 201;
    flooded = 0;
    const send = webPushSender(vapid, null, local);
    await send({ ...target, endpoint: endpoint.replace(/\/abc$/, '/flood') }, '{}');
    await floodClosed;
    expect(flooded).toBeLessThan(16 * 1024 * 1024);
    await send({ ...target, endpoint: endpoint.replace(/\/abc$/, '/drip') }, '{}');
  });

  it('ends at the total time with the status it got when the answer comes drop by drop', async () => {
    status = 410;
    const started = Date.now();
    await expect(
      webPushSender(vapid, null, { ...local, totalTimeoutMs: 300 })(
        { ...target, endpoint: endpoint.replace(/\/abc$/, '/drip') },
        '{}',
      ),
    ).rejects.toMatchObject({ statusCode: 410 });
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('webPushSender: the endpoint is checked again at each send', () => {
  const vapidPair = ecKey();
  const vapid = {
    publicKey: raw(vapidPair.publicKey).toString('base64url'),
    privateKey: vapidPair.privateKey.export({ format: 'jwk' }).d ?? '',
    subject: 'mailto:admin@example.org',
  };
  const target = (endpoint: string) => ({
    endpoint,
    p256dh: raw(ecKey().publicKey).toString('base64url'),
    auth: 'AAAAAAAAAAAAAAAAAAAAAA',
  });

  it('DNS re-pointed after the subscription: a name that now resolves to a private address gets nothing', async () => {
    // At subscribe time push.rebind.example answered a public address; now it answers the local push service.
    for (const address of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '::1', '64:ff9b::a9fe:a9fe']) {
      const before = received.length;
      const lookup = vi.fn(async () => [{ address, family: address.includes(':') ? 6 : 4 }]);
      await expect(
        webPushSender(vapid, null, { lookup })(target('https://push.rebind.example/push/abc'), '{}'),
        address,
      ).rejects.toBeInstanceOf(PushEndpointRefused);
      expect(lookup).toHaveBeenCalledWith('push.rebind.example');
      expect(received.length).toBe(before);
    }
  });

  it('refuses a private literal and a port other than 443, without any lookup', async () => {
    const lookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const send = webPushSender(vapid, null, { lookup });
    const before = received.length;
    for (const url of [
      'https://127.0.0.1/push/abc',
      `https://127.0.0.1:${new URL(endpoint).port}/push/abc`,
      'https://[::ffff:10.0.0.1]/push',
      'https://push.service.example:6379/push',
      'https://push.service.example:8443/push',
      'http://push.service.example/push',
    ]) {
      await expect(send(target(url), '{}'), url).rejects.toBeInstanceOf(PushEndpointRefused);
    }
    expect(lookup).not.toHaveBeenCalled();
    expect(received.length).toBe(before);
  });
});
