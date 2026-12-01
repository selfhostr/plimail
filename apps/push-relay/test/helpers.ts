import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  type ECDH,
  generateKeyPairSync,
  hkdfSync,
  type KeyObject,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from 'node:http';
import {
  createServer as createH2Server,
  type IncomingHttpHeaders as H2Headers,
  type Http2Server,
} from 'node:http2';
import type { AddressInfo } from 'node:net';

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');

/** An instance's VAPID key pair, as web-push encodes it. */
export function vapidKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? '', 'base64url'),
    Buffer.from(jwk.y ?? '', 'base64url'),
  ]);
  const d = privateKey.export({ format: 'jwk' }).d ?? '';
  return { publicKey: raw.toString('base64url'), privateKey: d, key: privateKey };
}

export function vapidHeader(
  keys: ReturnType<typeof vapidKeys>,
  claims: Record<string, unknown>,
  head: Record<string, unknown> = { typ: 'JWT', alg: 'ES256' },
) {
  const unsigned = `${b64(head)}.${b64(claims)}`;
  const sig = sign('sha256', Buffer.from(unsigned), { key: keys.key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${sig.toString('base64url')}, k=${keys.publicKey}`;
}

/** A device's subscription keys (RFC 8291): what the app keeps and the instance stores as p256dh/auth. */
export function deviceKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    ecdh,
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
}

/** RFC 8291 + RFC 8188 decryption of a single-record aes128gcm message, written from the RFCs for the test. */
export function decryptAes128gcm(body: Buffer, device: { ecdh: ECDH; auth: string }): Buffer {
  const salt = body.subarray(0, 16);
  const idlen = body[20] ?? 0;
  const senderKey = body.subarray(21, 21 + idlen);
  const record = body.subarray(21 + idlen);
  const shared = device.ecdh.computeSecret(senderKey);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), device.ecdh.getPublicKey(), senderKey]);
  const ikm = Buffer.from(hkdfSync('sha256', shared, Buffer.from(device.auth, 'base64url'), info, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error('not a last record');
  return padded.subarray(0, end);
}

/** A fake aes128gcm body of a given length with a well-formed header; the relay only reads the header. */
export function fakeCiphertext(length: number): Buffer {
  const b = randomBytes(length);
  b.writeUInt32BE(4096, 16);
  b[20] = 65;
  return b;
}

export function jwtClaims(jwt: string, key: KeyObject, ecdsa: boolean): Record<string, unknown> | null {
  const [h, p, s] = jwt.split('.') as [string, string, string];
  const ok = verify(
    'sha256',
    Buffer.from(`${h}.${p}`),
    ecdsa ? { key, dsaEncoding: 'ieee-p1363' } : key,
    Buffer.from(s, 'base64url'),
  );
  if (!ok) return null;
  return {
    ...JSON.parse(Buffer.from(h, 'base64url').toString()),
    ...JSON.parse(Buffer.from(p, 'base64url').toString()),
  };
}

export type FakeReply = { status: number; body: string; headers?: Record<string, string> };

type FcmCall = { headers: IncomingHttpHeaders; body: { message: Record<string, unknown> } };

/** Fake Google OAuth token endpoint + FCM HTTP v1, plain HTTP on 127.0.0.1. */
export async function fakeFcm() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const state = {
    tokenCalls: 0,
    sends: [] as FcmCall[],
    reply: { status: 200, body: '{"name":"projects/p/messages/1"}' },
    /** Replies used first, one per send, before `reply`. */
    queue: [] as FakeReply[],
  };
  const server: Server = createHttpServer((req, res) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      if (req.url === '/token') {
        const assertion = new URLSearchParams(raw).get('assertion') ?? '';
        const claims = jwtClaims(assertion, publicKey, false);
        if (claims?.iss !== 'relay@test.iam' || !String(claims.scope).includes('firebase.messaging')) {
          res.writeHead(400).end('{"error":"invalid_grant"}');
          return;
        }
        state.tokenCalls++;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: `at-${state.tokenCalls}`, expires_in: 3600 }));
        return;
      }
      if (req.url === '/v1/projects/test-project/messages:send') {
        if (!req.headers.authorization?.startsWith('Bearer at-')) {
          res.writeHead(401).end();
          return;
        }
        state.sends.push({ headers: req.headers, body: JSON.parse(raw) });
        const reply: FakeReply = state.queue.shift() ?? state.reply;
        res.writeHead(reply.status, { 'content-type': 'application/json', ...reply.headers }).end(reply.body);
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const serviceAccount = JSON.stringify({
    type: 'service_account',
    project_id: 'test-project',
    client_email: 'relay@test.iam',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    token_uri: `${url}/token`,
  });
  return { url, serviceAccount, state, close: () => new Promise<void>((r) => server.close(() => r())) };
}

type ApnsCall = { headers: H2Headers; body: Record<string, unknown>; server: 'production' | 'sandbox' };

/** Two fake APNs gateways (production and sandbox) over cleartext HTTP/2. */
export async function fakeApns() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const state = { calls: [] as ApnsCall[], reply: { status: 200, body: '' }, queue: [] as FakeReply[] };
  const start = async (name: 'production' | 'sandbox') => {
    const server: Http2Server = createH2Server();
    server.on('stream', (stream, headers) => {
      let raw = '';
      stream.setEncoding('utf8');
      stream.on('data', (c: string) => {
        raw += c;
      });
      stream.on('end', () => {
        state.calls.push({ headers, body: JSON.parse(raw), server: name });
        const reply: FakeReply = state.queue.shift() ?? state.reply;
        stream.respond({ ':status': reply.status, 'apns-id': 'x', ...reply.headers });
        stream.end(reply.body);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  const prod = await start('production');
  const sandbox = await start('sandbox');
  return {
    state,
    publicKey: createPublicKey(publicKey.export({ type: 'spki', format: 'pem' })),
    config: {
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
      bundleId: 'sh.plimail.app',
      productionUrl: prod.url,
      sandboxUrl: sandbox.url,
    },
    close: async () => {
      await Promise.all([prod, sandbox].map((s) => new Promise<void>((r) => s.server.close(() => r()))));
    },
  };
}
