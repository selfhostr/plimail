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
const bodies = fixture('bodies');
const contacts = fixture('contacts');
const sessions = fixture('sessions');
const calendar = fixture('calendar');
const day = 24 * 3600 * 1000;
for (const e of calendar.events) {
  // An all-day event's dates are days (YYYY-MM-DD): they move by whole days.
  const move = (text) =>
    e.allDay
      ? new Date(Date.parse(`${text}T00:00:00Z`) + Math.round(shift / day) * day).toISOString().slice(0, 10)
      : new Date(Date.parse(text) + shift).toISOString();
  e.start = move(e.start);
  e.end = move(e.end);
  e.id = `${e.eventId}:${e.start}`;
}
let draftUid = 100;
// `limit` and `cursor` (the offset as text) over a fixture list, as the server pages.
function page(list, params) {
  const all = list?.messages ?? [];
  const start = Number(params.get('cursor') ?? 0) || 0;
  const limit = Number(params.get('limit') ?? 50) || 50;
  const end = Math.min(all.length, start + limit);
  return {
    messages: all.slice(start, end),
    total: all.length,
    nextCursor: end < all.length ? String(end) : null,
  };
}
const findMessage = (id) =>
  Object.values(messages)
    .flatMap((list) => list.messages)
    .find((m) => m.id === id);
// A 1×1 transparent PNG, for the image proxy.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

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

/** The fixture body, or the snippet as text; remote images blocked unless asked for. */
function bodyOf(m, remoteImages) {
  const body = bodies[m.id] ?? {
    html: null,
    darkCss: null,
    lightOnly: false,
    inlineImagesFitted: false,
    text: m.snippet ?? '',
    attachments: [],
    pgp: null,
    hasBlockedRemoteImages: false,
    remoteImagesBlocked: false,
    remoteImagesProxied: false,
    trackersBlocked: 0,
    senderEmail: null,
    senderName: null,
    forwardedFromEmail: null,
    forwardedFromName: null,
    forwardedVia: null,
    bccAddresses: [],
  };
  if (!remoteImages || !body.hasBlockedRemoteImages) return body;
  const image = `<p><img src="/api/mail/messages/${m.id}/image?u=${encodeURIComponent('https://example.net/photo.png')}" alt=""></p>`;
  return {
    ...body,
    html: `${body.html ?? ''}${image}`,
    remoteImagesBlocked: false,
    remoteImagesProxied: true,
  };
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
    return send(res, 200, page(messages[key], url.searchParams));
  }
  if (route === 'GET /api/search') {
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const account = url.searchParams.get('accountId');
    const found = Object.values(messages)
      .flatMap((list) => list.messages)
      .filter((m) => q && (!account || m.account_id === account) && m.folder !== 'Trash')
      .filter((m) => `${m.subject} ${m.from_name} ${m.from_email} ${m.snippet}`.toLowerCase().includes(q))
      .map((m) => ({ ...m, thread_id: null }));
    return send(res, 200, { messages: found, query: url.searchParams.get('q') ?? '' });
  }
  if (route === 'POST /api/mail/draft') {
    const { accountId } = await readJson(req);
    if (!accountId) return send(res, 400, { error: 'accountId required' });
    draftUid += 1;
    return send(res, 200, { uid: draftUid, folder: 'Drafts' });
  }
  if (/^DELETE \/api\/mail\/draft\/\d+$/.test(route)) return send(res, 200, { ok: true });
  const one = /^(GET|DELETE) \/api\/mail\/messages\/([0-9a-f-]{36})$/.exec(route);
  if (one) {
    const m = findMessage(one[2]);
    if (!m) return send(res, 404, { error: 'Message not found' });
    return send(res, 200, one[1] === 'GET' ? { ...m, unsubscribed_at: null } : { ok: true });
  }
  const sub =
    /^(GET|PATCH|POST) \/api\/mail\/messages\/([0-9a-f-]{36})\/(body|read|star|image|attachments\/\d+)$/.exec(
      route,
    );
  if (sub) {
    const m = findMessage(sub[2]);
    if (!m) return send(res, 404, { error: 'Message not found' });
    if (sub[3] === 'body') return send(res, 200, bodyOf(m, url.searchParams.get('remoteImages') === '1'));
    if (sub[3] === 'read') return send(res, 200, { ok: true, is_read: (await readJson(req)).read === true });
    if (sub[3] === 'star')
      return send(res, 200, { ok: true, is_starred: (await readJson(req)).starred === true });
    res.writeHead(200, { 'Content-Type': sub[3] === 'image' ? 'image/png' : 'application/octet-stream' });
    return res.end(sub[3] === 'image' ? PIXEL : Buffer.from('%PDF-1.4\n%mock\n'));
  }
  if (route === 'POST /api/mail/messages/bulk-archive') {
    return send(res, 200, { ok: true, archived: (await readJson(req)).ids ?? [], noArchiveFolder: [] });
  }
  if (route === 'POST /api/mail/messages/bulk-move') {
    return send(res, 200, { ok: true, moved: (await readJson(req)).ids ?? [] });
  }
  if (route === 'POST /api/mail/sync') return send(res, 200, { ok: true });
  if (route === 'POST /api/mail/send') {
    const { to } = await readJson(req);
    if (!Array.isArray(to) || to.length === 0)
      return send(res, 400, { error: 'At least one recipient is required' });
    return send(res, 200, {
      ok: true,
      sentCopySaved: true,
      rejected: [],
      sentFolder: 'Sent',
      messageId: '<sent@example.org>',
    });
  }
  if (route === 'GET /api/calendar/accounts') return send(res, 200, calendar.accounts);
  if (/^POST \/api\/calendar\/accounts\/[^/]+\/sync$/.test(route)) {
    return send(res, 200, { ok: true, account: calendar.accounts[0] });
  }
  if (route === 'GET /api/calendar/calendars') return send(res, 200, calendar.calendars);
  if (route === 'GET /api/calendar/events') return send(res, 200, { events: calendar.events });
  if (route === 'POST /api/calendar/events') return send(res, 200, { ok: true, eventId: 'new-event' });
  if (/^POST \/api\/calendar\/events\/[^/]+\/reply$/.test(route))
    return send(res, 200, { ok: true, invitesSent: 1 });
  if (route === 'GET /api/contacts') {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const auto = url.searchParams.get('is_auto');
    const list = contacts.filter(
      (c) =>
        (auto === null || String(c.is_auto) === auto) &&
        (!q ||
          `${c.display_name ?? ''} ${c.first_name ?? ''} ${c.last_name ?? ''} ${c.primary_email ?? ''}`
            .toLowerCase()
            .includes(q)),
    );
    return send(res, 200, { contacts: list, total: list.length });
  }
  if (route === 'POST /api/contacts') {
    const input = await readJson(req);
    const { has_contact_photo, ...base } = contacts[0];
    return send(res, 201, {
      ...base,
      id: 'c0000000-0000-4000-8000-000000000099',
      display_name: input.displayName ?? null,
      primary_email: input.emails?.[0]?.value ?? null,
      emails: input.emails ?? [],
      phones: input.phones ?? [],
      organization: input.organization ?? null,
    });
  }
  if (route === 'GET /api/auth/sessions') return send(res, 200, sessions);
  send(res, 404, { error: 'Not found' });
}).listen(Number(process.env.PORT ?? 8787), () => console.log('mock API ready'));
