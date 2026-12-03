// A stand-in for the Plimail API that the UI test runs the app against (`node server.mjs`, PORT 8787).
// Same answers as PlimailKitTesting.FixtureTransport: the fixtures, the user `alex` / `demo-password`,
// TOTP `123456`, and the session in a `connect.sid` cookie. No dependencies.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const fixture = (name) => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'));
const user = fixture('user');
const accounts = fixture('accounts');
const folders = fixture('folders');
// The fixtures are written as of 2026-12-03; the dates move with the clock so that the list always has an
// "Aujourd'hui" and a "Plus anciens" part.
const FIXTURE_DAY = Date.parse('2026-12-03T00:00:00Z');
const shift = new Date().setUTCHours(0, 0, 0, 0) - FIXTURE_DAY;
const messages = fixture('messages');
for (const list of Object.values(messages)) {
  for (const m of list.messages) m.date = new Date(Date.parse(m.date) + shift).toISOString();
}

const PENDING = 'pending-2fa';
const SIGNED_IN = 'signed-in';

function send(res, status, body, cookie) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers['Set-Cookie'] = `connect.sid=${cookie}; Path=/; HttpOnly; SameSite=Lax`;
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {};
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const session = /(?:^|;\s*)connect\.sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  const route = `${req.method} ${url.pathname}`;
  console.log(route, session ?? '-');
  if (req.method !== 'GET' && !req.headers['x-requested-with']) {
    return send(res, 403, { error: 'Missing required X-Requested-With header' });
  }
  if (route === 'POST /api/auth/login') {
    const { username, password } = await readJson(req);
    if (username !== 'alex' || password !== 'demo-password')
      return send(res, 401, { error: 'Invalid credentials' });
    return send(res, 200, { requiresTOTP: true, deviceTrustAvailable: false }, PENDING);
  }
  if (route === 'POST /api/auth/2fa/challenge') {
    const { code } = await readJson(req);
    if (session !== PENDING || code !== '123456') return send(res, 401, { error: 'Invalid code' });
    return send(res, 200, { user }, SIGNED_IN);
  }
  if (session !== SIGNED_IN) return send(res, 401, { error: 'Not authenticated' });
  if (route === 'GET /api/auth/me') {
    return send(res, 200, { user: { ...user, hasPassword: true, hasLockPin: false, locked: false } });
  }
  if (route === 'POST /api/auth/logout') return send(res, 200, { ok: true, endSessionUrl: null }, 'ended');
  if (route === 'GET /api/accounts') return send(res, 200, accounts);
  const folderList = /^GET \/api\/accounts\/([^/]+)\/folders$/.exec(route);
  if (folderList) return send(res, 200, folders[folderList[1]] ?? []);
  if (route === 'GET /api/mail/messages') {
    const key = `${url.searchParams.get('accountId')}/${url.searchParams.get('folder')}`;
    return send(res, 200, messages[key] ?? { messages: [], total: 0, nextCursor: null });
  }
  send(res, 404, { error: 'Not found' });
}).listen(Number(process.env.PORT ?? 8787), () => console.log('mock API ready'));
