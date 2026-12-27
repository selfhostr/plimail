// The world around the relays in trial.sh: fake Apple and Google, phones and servers. No dependency, and no way out
// of the machine (the network of the trial is internal). Driven over 127.0.0.1:7000, one JSON answer per call.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';

const OLD_NAME = 'push.old.example';
const PROXY = 8080;
const TOPICS = ['app.first', 'app.second'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (b) => createHash('sha256').update(b).digest('hex');
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');

// --- Apple and Google ---------------------------------------------------------------------------------------------

/** Device token -> { topic } for Apple, {} for Google; `gone` ones are uninstalled. */
const devices = new Map();
/** Hash of each message taken -> how many times. */
const taken = new Map();
const take = (body) => taken.set(hash(body), (taken.get(hash(body)) ?? 0) + 1);
/** Long enough for pushes to be in flight whenever the proxy changes its mind. */
const latency = () => sleep(20 + Math.random() * 600);

const fcm = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString();
  const answer = (status, body) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  if (req.url === '/token') return answer(200, { access_token: 'at', expires_in: 3600 });
  await latency();
  const refusal = (status, errorCode) =>
    answer(status, { error: { code: status, message: 'x', details: errorCode ? [{ errorCode }] : [] } });
  if (req.url.includes('/other-project/')) return refusal(403, 'SENDER_ID_MISMATCH');
  if (!req.url.includes('/right-project/')) return refusal(404);
  const { message } = JSON.parse(raw);
  const device = devices.get(message.token);
  if (!device || device.gone) return refusal(404, 'UNREGISTERED');
  take(Buffer.from(message.data.p, 'base64url'));
  answer(200, { name: 'x' });
});
fcm.listen(5003, '127.0.0.1');

for (const [port, sandbox] of [
  [5001, false],
  [5002, true],
]) {
  const apple = http2.createServer();
  apple.on('stream', async (stream, headers) => {
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    await latency();
    const device = devices.get(headers[':path'].split('/').pop());
    const topic = headers['apns-topic'];
    const refusal = (status, reason) => {
      stream.respond({ ':status': status });
      stream.end(JSON.stringify({ reason }));
    };
    if (!device || device.sandbox !== sandbox) return refusal(400, 'BadDeviceToken');
    if (device.topic !== topic) return refusal(400, 'DeviceTokenNotForTopic');
    if (device.gone) return refusal(410, 'Unregistered');
    take(Buffer.from(JSON.parse(Buffer.concat(chunks).toString()).p, 'base64url'));
    stream.respond({ ':status': 200 });
    stream.end();
  });
  apple.listen(port, '127.0.0.1');
}

// --- Settings of the relays: throwaway keys, made here ---------------------------------------------------------------

const servers = ['one', 'two'].map((name) => {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ]);
  return {
    name,
    token: randomBytes(32).toString('base64url'),
    key: privateKey,
    publicKey: raw.toString('base64url'),
  };
});

function settings() {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
  const account = (project_id) =>
    JSON.stringify({
      project_id,
      client_email: 'relay@trial.example',
      private_key: rsa.export({ type: 'pkcs8', format: 'pem' }),
      token_uri: 'http://127.0.0.1:5003/token',
    });
  mkdirSync('/keys', { recursive: true });
  for (const project of ['right-project', 'other-project', 'no-project'])
    writeFileSync(`/keys/${project}.json`, account(project), { mode: 0o644 });
  writeFileSync('/keys/apns.p8', ec.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o644 });
  const env = {
    TRUST_PROXY: 'true',
    RELAY_DB: '/data/relay.sqlite',
    RELAY_INSTANCES: servers.map((s) => `${s.name}:${hash(s.token)}`).join(','),
    FCM_SERVICE_ACCOUNT_FILE: '/keys/right-project.json',
    FCM_URL: 'http://127.0.0.1:5003',
    APNS_TEAM_ID: 'TEAM123456',
    APNS_KEY_ID: 'KEY1234567',
    APNS_KEY_FILE: '/keys/apns.p8',
    APNS_BUNDLE_ID: TOPICS[0],
    APNS_OTHER_BUNDLE_IDS: TOPICS[1],
    APNS_URL: 'http://127.0.0.1:5001',
    APNS_SANDBOX_URL: 'http://127.0.0.1:5002',
    // The load is far above what one real server sends.
    PLIMAIL_RATE_REGISTER_PER_MINUTE: 0,
    PLIMAIL_RATE_REGISTER_PER_NETWORK: 0,
    PLIMAIL_RATE_PUSH_PER_INSTANCE: 0,
    PLIMAIL_RATE_PUSH_PER_TOKEN: 0,
    PLIMAIL_RATE_PUSH_PER_DEVICE: 0,
  };
  writeFileSync(
    '/keys/relay.env',
    `${Object.entries(env)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n')}\n`,
  );
}

// --- Phones and servers ----------------------------------------------------------------------------------------------

function call(method, port, name, path, headers, body) {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path, headers: { host: name, ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('error', (e) => resolve({ status: e.code ?? 'cut', json: {} }));
        res.on('end', () => {
          let json = {};
          try {
            json = JSON.parse(Buffer.concat(chunks).toString());
          } catch {}
          resolve({ status: res.statusCode, json });
        });
      },
    );
    // `reused`: an idle connection that the proxy closed as it was picked up again, before anything was read.
    req.on('error', (e) => resolve({ status: e.code ?? 'error', reused: req.reusedSocket, json: {} }));
    req.end(body);
  });
}

/** Registrations: { token, device, server }. */
const phones = [];
const registerings = {};
async function enroll(device, server, port = PROXY, name = OLD_NAME) {
  const d = devices.get(device);
  const body = {
    platform: d.topic ? 'apns' : 'fcm',
    deviceToken: device,
    applicationServerKey: server.publicKey,
  };
  if (d.sandbox) body.sandbox = true;
  if (d.named) body.bundleId = d.topic;
  const res = await call(
    'POST',
    port,
    name,
    '/register',
    { 'content-type': 'application/json' },
    JSON.stringify(body),
  );
  registerings[res.status] = (registerings[res.status] ?? 0) + 1;
  return res;
}
let made = 0;
async function addPhone(port, name) {
  const i = made++;
  const device = i % 2 ? `fcm-${randomBytes(24).toString('hex')}` : randomBytes(32).toString('hex');
  // Half of the iPhones do not say which app they are, as the older ones do.
  if (i % 2) devices.set(device, {});
  else devices.set(device, { topic: TOPICS[(i / 2) % 2], sandbox: i % 6 === 0, named: i % 8 < 4 });
  const server = servers[i % servers.length];
  const { status, json } = await enroll(device, server, port, name);
  if (status === 201) phones.push({ token: json.token, device, server });
  return { status, endpoint: json.endpoint };
}

const tally = {};
const lost = [];
const twice = [];
const retried = [];
let inFlight = 0;
async function push(phone, { port = PROXY, name = OLD_NAME, withToken = true, count = tally } = {}) {
  const body = randomBytes(200 + Math.floor(Math.random() * 2000));
  body.writeUInt32BE(4096, 16);
  body[20] = 65;
  const claims = {
    aud: `https://${name}`,
    exp: Math.floor(Date.now() / 1000) + 3600,
    sub: 'mailto:a@example.org',
  };
  const unsigned = `${b64({ typ: 'JWT', alg: 'ES256' })}.${b64(claims)}`;
  const sig = sign('sha256', Buffer.from(unsigned), { key: phone.server.key, dsaEncoding: 'ieee-p1363' });
  const headers = {
    authorization: `vapid t=${unsigned}.${sig.toString('base64url')}, k=${phone.server.publicKey}`,
    ttl: 60,
    'content-encoding': 'aes128gcm',
    'content-length': body.length,
    ...(withToken ? { 'x-relay-token': phone.server.token } : {}),
  };
  inFlight++;
  const send = () => call('POST', port, name, `/push/${phone.token}`, headers, body);
  let { status, reused } = await send();
  if (typeof status === 'string') {
    // What a Plimail server does when the connection fails: once more, two seconds later (packages/push mobile.ts).
    retried.push(`${status}${reused ? ' on a reused connection' : ''}`);
    await sleep(2000);
    ({ status } = await send());
  }
  inFlight--;
  count[status] = (count[status] ?? 0) + 1;
  const times = taken.get(hash(body)) ?? 0;
  if (!devices.get(phone.device).gone && times === 0) lost.push(status);
  if (times > 1) twice.push(status);
  return status;
}

let running = false;
async function load() {
  running = true;
  for (let i = 0; running; i++) {
    const alive = phones.filter((p) => !devices.get(p.device).gone);
    push(alive[i % alive.length]);
    // A phone checks its registration, another one is new.
    if (i % 10 === 0) enroll(alive[i % alive.length].device, alive[i % alive.length].server);
    if (i % 50 === 0) addPhone();
    await sleep(8);
  }
}
async function drained() {
  while (inFlight > 0) await sleep(20);
}

/** One push to each phone still installed, straight to a relay. */
async function everyPhone(options) {
  const count = {};
  const alive = phones.filter((p) => !devices.get(p.device).gone);
  for (let i = 0; i < alive.length; i += 25)
    await Promise.all(alive.slice(i, i + 25).map((p) => push(p, { ...options, count })));
  return count;
}

const actions = {
  ready: () => ({ ok: true }),
  phones: async ({ count, port, name }) => {
    const answers = {};
    let endpoint;
    for (let i = 0; i < Number(count); i++) {
      const res = await addPhone(port && Number(port), name);
      answers[res.status] = (answers[res.status] ?? 0) + 1;
      endpoint = res.endpoint?.replace(/[^/]+$/, '…');
    }
    return { answers, endpoint };
  },
  start: () => {
    load();
    return {};
  },
  stop: async () => {
    running = false;
    await drained();
    await sleep(700);
    return { pushes: tally, registerings, retried, lost, twice, phones: phones.length };
  },
  every: async ({ port, name, bare }) => everyPhone({ port: port && Number(port), name, withToken: !bare }),
  /** Some phones uninstall the app, and their server writes to them once more. */
  uninstall: async ({ count, port }) => {
    const leaving = phones.filter((p) => !devices.get(p.device).gone).slice(0, Number(count));
    const answers = {};
    for (const p of leaving) devices.get(p.device).gone = true;
    for (const p of leaving) await push(p, { port: Number(port), count: answers });
    return answers;
  },
};
settings();
http
  .createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const action = actions[url.pathname.slice(1)];
    const answer = action ? await action(Object.fromEntries(url.searchParams)) : { error: 'no such action' };
    res.end(`${JSON.stringify(answer)}\n`);
  })
  .listen(7000, '127.0.0.1');
