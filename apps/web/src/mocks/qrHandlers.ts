// The QR sign-in routes of the mock API (specs/api/auth.md#qr-sign-in), answering as the contract says:
// every body is parsed with the route's own response schema before it is sent. Only the browser's side is
// here (create, status, approve, deny, poll); the phone's side is `qrMock`, which tests drive by hand and
// the demo drives by itself (`plimail.mock.qr` in localStorage: `off` answers 404 as a server without the
// routes does, `auto` makes a phone scan, approve and finish after a few seconds).
import { type RouteId, route } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import { resetMockSession } from './authHandlers.ts';
import { PASSWORD } from './settings/security.ts';

type PairStatus = 'waiting' | 'claimed' | 'approved' | 'completed' | 'denied' | 'expired';
type PairReason = 'denied' | 'contested' | 'too_many_attempts' | 'replaced' | 'signed_out' | null;
type LoginStatus = 'waiting' | 'scanned' | 'approved' | 'denied' | 'expired';

type Pairing = {
  id: string;
  code: string;
  status: PairStatus;
  reason: PairReason;
  createdAt: number;
  expiresAt: number;
  claimedAt: number | null;
  approvedAt: number | null;
  device: { name: string; platform: 'android' | 'ios' | 'other' } | null;
};

type Login = { id: string; challenge: string; status: LoginStatus; createdAt: number; expiresAt: number };

const requester = {
  ip: '203.0.113.7',
  location: { city: 'Lausanne', country: 'Suisse' },
  browser: null,
  os: null,
  userAgent: null,
  sameNetwork: true,
};

function mode(): string {
  try {
    return globalThis.localStorage?.getItem('plimail.mock.qr') ?? '';
  } catch {
    return '';
  }
}

const auto = () => mode() === 'auto' || (mode() === '' && import.meta.env.MODE !== 'test');

export const qrMock = {
  pairing: null as Pairing | null,
  login: null as Login | null,
  /** Every body the browser sent, by route, for the tests. */
  sent: [] as { id: RouteId; body: unknown; query?: Record<string, string> }[],
  /** Server-side times, in seconds. */
  pairTtl: 60,
  loginTtl: 120,
  created: 0,
  /** A right password was given lately: the server stops asking for it. */
  fresh: false,
  reset() {
    this.fresh = false;
    this.pairing = null;
    this.login = null;
    this.sent = [];
    this.pairTtl = 60;
    this.loginTtl = 120;
    this.created = 0;
  },
  /** A phone scans the code of flow A. */
  claim(
    device: { name: string; platform: 'android' | 'ios' | 'other' } = {
      name: 'iPhone de Noé',
      platform: 'ios',
    },
  ) {
    const p = this.pairing;
    if (p?.status === 'waiting') Object.assign(p, { status: 'claimed', device, claimedAt: Date.now() });
  },
  /** The phone fetched its token. */
  complete() {
    if (this.pairing?.status === 'approved') this.pairing.status = 'completed';
  },
  /** A signed-in phone scans the code of flow B. */
  scan() {
    if (this.login?.status === 'waiting') this.login.status = 'scanned';
  },
  approveLogin() {
    if (this.login?.status === 'scanned') this.login.status = 'approved';
  },
  denyLogin() {
    if (this.login) this.login.status = 'denied';
  },
};

function rand43(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

const iso = (ms: number) => new Date(ms).toISOString();

/** A response checked against the contract before it goes out. */
function reply(id: RouteId, status: number, body: unknown) {
  const schema = (route(id).responses as Record<number, { parse: (v: unknown) => unknown }>)[status];
  if (!schema) throw new Error(`${id} has no ${status} response in the contract`);
  return HttpResponse.json(schema.parse(body) as never, { status });
}

function on(
  id: RouteId,
  resolve: (request: Request, params: Record<string, string>) => Promise<Response> | Response,
) {
  const r = route(id);
  const method = r.method.toLowerCase() as 'get' | 'post';
  return http[method](`*${r.path}`, async ({ request, params }) => {
    if (mode() === 'off') return HttpResponse.json({ error: 'Not found' }, { status: 404 });
    return resolve(request, params as Record<string, string>);
  });
}

/** Time moves the pairing and the request on: expiry, and what the demo's phone does by itself. */
function tick() {
  const now = Date.now();
  const p = qrMock.pairing;
  if (p) {
    if (auto()) {
      if (p.status === 'waiting' && now - p.createdAt > 4000) qrMock.claim();
      if (p.status === 'approved' && p.approvedAt && now - p.approvedAt > 1000) qrMock.complete();
    }
    if ((p.status === 'waiting' || p.status === 'claimed') && now > p.expiresAt) p.status = 'expired';
  }
  const l = qrMock.login;
  if (l) {
    if (auto()) {
      if (l.status === 'waiting' && now - l.createdAt > 4000) qrMock.scan();
      if (l.status === 'scanned' && now - l.createdAt > 8000) qrMock.approveLogin();
    }
    if ((l.status === 'waiting' || l.status === 'scanned') && now > l.expiresAt) l.status = 'expired';
  }
}

async function hold(request: Request, wait: number, changed: () => boolean) {
  // A real server holds up to `wait` s; the mock holds at most 1.5 s so a test never waits long.
  const until = Date.now() + Math.min(wait, 1.5) * 1000;
  while (!changed() && Date.now() < until && !request.signal.aborted) {
    await new Promise((r) => setTimeout(r, 40));
    tick();
  }
}

function pairingBody(p: Pairing) {
  return {
    id: p.id,
    status: p.status,
    reason: p.reason,
    createdAt: iso(p.createdAt),
    expiresAt: iso(p.expiresAt),
    device: p.device && p.claimedAt !== null ? { ...p.device, claimedAt: iso(p.claimedAt), requester } : null,
  };
}

const user = {
  id: '00000000-0000-4000-8000-000000000001',
  username: 'noe',
  displayName: 'Noé',
  avatar: null,
  isAdmin: true,
  totpEnabled: true,
};

export function qrHandlers() {
  return [
    on('auth.qrPairCreate', async (request) => {
      const body = (await request.json().catch(() => ({}))) as { currentPassword?: string };
      qrMock.sent.push({ id: 'auth.qrPairCreate', body });
      // As the server: the password, unless a credential was typed in the last 10 minutes (`fresh`).
      if (!qrMock.fresh) {
        if (body.currentPassword === undefined) {
          return reply('auth.qrPairCreate', 403, {
            error: 'Enter your current password to pair a device.',
            code: 'reauth_required',
          });
        }
        if (body.currentPassword !== PASSWORD) {
          return reply('auth.qrPairCreate', 403, {
            error: 'The current password is wrong',
            code: 'wrong_password',
          });
        }
        qrMock.fresh = true;
      }
      const old = qrMock.pairing;
      if (old && (old.status === 'waiting' || old.status === 'claimed' || old.status === 'approved')) {
        Object.assign(old, { status: 'denied', reason: 'replaced' });
      }
      const now = Date.now();
      const id = rand43();
      const p: Pairing = {
        id,
        code: rand43(),
        status: 'waiting',
        reason: null,
        createdAt: now,
        expiresAt: now + qrMock.pairTtl * 1000,
        claimedAt: null,
        approvedAt: null,
        device: null,
      };
      qrMock.pairing = p;
      qrMock.created++;
      return reply('auth.qrPairCreate', 200, {
        id,
        code: p.code,
        qrPayload: `https://mail.example.test/qr#pair=${p.code}`,
        expiresAt: iso(p.expiresAt),
        expiresIn: qrMock.pairTtl,
      });
    }),
    on('auth.qrPairStatus', async (request, params) => {
      tick();
      const query = Object.fromEntries(new URL(request.url).searchParams);
      qrMock.sent.push({ id: 'auth.qrPairStatus', body: null, query });
      const p = qrMock.pairing;
      if (!p || p.id !== params.id) return reply('auth.qrPairStatus', 404, { error: 'Pairing not found' });
      if (query.after) await hold(request, Number(query.wait ?? 0), () => p.status !== query.after);
      return reply('auth.qrPairStatus', 200, pairingBody(p));
    }),
    on('auth.qrPairApprove', (_request, params) => {
      tick();
      const p = qrMock.pairing;
      if (!p || p.id !== params.id) return reply('auth.qrPairApprove', 404, { error: 'Pairing not found' });
      if (p.status !== 'claimed') {
        return reply('auth.qrPairApprove', 409, { error: 'Nothing to approve', code: 'not_claimed' });
      }
      p.status = 'approved';
      p.approvedAt = Date.now();
      return reply('auth.qrPairApprove', 200, { ok: true });
    }),
    on('auth.qrPairDeny', (_request, params) => {
      tick();
      const p = qrMock.pairing;
      if (!p || p.id !== params.id) return reply('auth.qrPairDeny', 404, { error: 'Pairing not found' });
      if (p.status === 'completed') {
        return reply('auth.qrPairDeny', 409, { error: 'The device is already connected', code: 'completed' });
      }
      Object.assign(p, { status: 'denied', reason: 'denied' });
      return reply('auth.qrPairDeny', 200, { ok: true });
    }),
    on('auth.qrLoginCreate', async (request) => {
      const body = (await request.json()) as { codeChallenge: string };
      qrMock.sent.push({ id: 'auth.qrLoginCreate', body });
      const now = Date.now();
      const l: Login = {
        id: rand43(),
        challenge: body.codeChallenge,
        status: 'waiting',
        createdAt: now,
        expiresAt: now + qrMock.loginTtl * 1000,
      };
      qrMock.login = l;
      qrMock.created++;
      return reply('auth.qrLoginCreate', 200, {
        id: l.id,
        qrPayload: `https://mail.example.test/qr#login=${l.id}`,
        expiresAt: iso(l.expiresAt),
        expiresIn: qrMock.loginTtl,
      });
    }),
    on('auth.qrLoginPoll', async (request, params) => {
      tick();
      const body = (await request.json()) as { codeVerifier: string; wait?: number };
      qrMock.sent.push({ id: 'auth.qrLoginPoll', body });
      const l = qrMock.login;
      if (!l || l.id !== params.id || l.status === 'expired') {
        return reply('auth.qrLoginPoll', 404, {
          error: 'Sign-in request not found or expired',
          code: 'expired',
        });
      }
      if ((await s256(body.codeVerifier)) !== l.challenge) {
        return reply('auth.qrLoginPoll', 403, { error: 'Wrong verifier', code: 'wrong_verifier' });
      }
      const seen = l.status;
      if (seen === 'waiting' || seen === 'scanned') {
        await hold(request, body.wait ?? 0, () => l.status !== seen);
      }
      if (l.status === 'approved') {
        qrMock.login = null;
        resetMockSession('signedIn');
        return reply('auth.qrLoginPoll', 200, { status: 'approved', user });
      }
      if (l.status === 'denied') {
        qrMock.login = null;
        return reply('auth.qrLoginPoll', 403, {
          error: 'The sign-in was refused on the phone',
          code: 'denied',
        });
      }
      if ((l.status as LoginStatus) === 'expired') {
        return reply('auth.qrLoginPoll', 404, {
          error: 'Sign-in request not found or expired',
          code: 'expired',
        });
      }
      return reply('auth.qrLoginPoll', 200, { status: l.status, expiresAt: iso(l.expiresAt) });
    }),
  ];
}
