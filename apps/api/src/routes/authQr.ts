// QR sign-in (specs/api/auth.md#qr-sign-in). A: a signed-in browser pairs a phone (code in the QR, the phone
// claims it with an S256 challenge, the browser confirms, the phone exchanges its verifier for a device token).
// B: a signed-in device approves a browser (request id in the QR, the browser keeps the verifier and long-polls,
// the device scans then approves). Requests live in memory (auth/qrStore.ts). Bodies are read loosely and
// checked here, in the order and with the messages of the spec.
import { authQrRoutes } from '@plimail/contract';
import { sql } from 'kysely';
import {
  createDevice,
  DEVICE_MAX_ACTIVE,
  DEVICE_NAME_MAX,
  DEVICE_PLATFORMS,
  type DevicePlatform,
  deviceSessionId,
  listActiveDevices,
} from '../auth/deviceTokens.ts';
import { logAuthEvent } from '../auth/events.ts';
import {
  authUser,
  clientIp,
  completeSignIn,
  SIGN_IN_UA_MAX,
  sessionKey,
  signInBudgetHit,
  TOO_MANY,
  tooMany,
  USER_COLUMNS,
} from '../auth/http.ts';
import { consumePinAttempt, rateLimitAddress } from '../auth/limits.ts';
import { mfaRequiredOf } from '../auth/mfaPolicy.ts';
import { verifyPassword } from '../auth/password.ts';
import {
  describeUserAgent,
  ENDED_KEPT_MS,
  isActive,
  LOGIN_COMPLETE_MS,
  LOGIN_MS,
  type LoginRequest,
  MAX_VERIFIER_FAILURES,
  MAX_WAIT_S,
  ownerKey,
  PAIR_CLAIM_MS,
  PAIR_DECIDE_MS,
  type Pairing,
  QR_RANDOM_RE,
  QrStore,
  qrRandom,
  type Requester,
  VERIFIER_RE,
  verifierMatches,
} from '../auth/qrStore.ts';
import { sessionEpochOf, sessionEpochSql } from '../auth/sessionEpoch.ts';
import { NotificationStore } from '../notifications/store.ts';
import type { Api } from '../route.ts';
import { requireReauth } from './auth.ts';
import { byId, type Ctx, loose } from './helpers.ts';

const PAIR_CREATE_LIMIT = { max: 10, windowMs: 15 * 60 * 1000 };
const LOGIN_CREATE_LIMIT = { max: 30, windowMs: 15 * 60 * 1000 };
const SCAN_LIMIT = { max: 20, windowMs: 15 * 60 * 1000 };

const PAIR_NOT_FOUND = 'Pairing not found';
const LOGIN_NOT_FOUND = 'Sign-in request not found';
const BUSY = { error: 'Too many pending QR sign-ins, try again in a minute', code: 'qr_busy' };
const MFA_REQUIRED = 'mfa_required';
const PAIR_STATUSES = new Set(['waiting', 'claimed', 'approved', 'completed', 'denied', 'expired']);

const iso = (ms: number) => new Date(ms).toISOString();
const secondsLeft = (until: number, now: number) => Math.max(0, Math.ceil((until - now) / 1000));

/** `wait` of a long-poll: a whole number 0..25 (body number or query string); null when invalid. */
function waitSeconds(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return 0;
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_WAIT_S ? n : null;
}

/**
 * Text the requester chose, made safe to show on an approval screen: format characters (bidi overrides and
 * isolates, zero-width characters, BOM) dropped, control characters (C0, DEL, C1) turned into spaces.
 */
export function displayText(v: string): string {
  return v
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Cc}/gu, ' ')
    .trim();
}

function deviceNameOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const name = displayText(v);
  return name && name.length <= DEVICE_NAME_MAX ? name : null;
}

/** Loopback, private and link-local addresses: behind a misconfigured proxy every client looks like one. */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (/^(10|127)\./.test(v4) || /^192\.168\./.test(v4) || /^169\.254\./.test(v4)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(v4)) return true;
  const low = ip.toLowerCase();
  return low === '::1' || /^f[cd][0-9a-f]{2}:/.test(low) || /^fe[89ab][0-9a-f]:/.test(low);
}

/** The key of the creation limit: an IPv4 address, or an IPv6 /48 (a site often holds a whole /48). */
function creationKey(ip: string): string {
  const a = rateLimitAddress(ip);
  return a.endsWith('::/64') ? `${a.split(':').slice(0, 3).join(':')}::/48` : a;
}

const challengeProblem = (body: Record<string, unknown>): string | null => {
  if (typeof body.codeChallenge !== 'string' || !QR_RANDOM_RE.test(body.codeChallenge)) {
    return 'codeChallenge must be the base64url SHA-256 of the verifier (43 characters)';
  }
  if (body.codeChallengeMethod !== undefined && body.codeChallengeMethod !== 'S256') {
    return 'codeChallengeMethod must be S256';
  }
  return null;
};

export function registerAuthQrRoutes(api: Api): void {
  const R = byId(authQrRoutes);
  const { deps } = api;
  const store = new QrStore(() => deps.auth.now());
  const notifications = new NotificationStore(
    deps.db,
    (userId, event) => deps.hub.send(userId, event),
    deps.log,
  );

  const requesterOf = (c: Ctx): Requester => ({
    ip: clientIp(c).slice(0, 45) || null,
    userAgent: displayText(c.req.header('user-agent') ?? '').slice(0, SIGN_IN_UA_MAX) || null,
  });

  /** What the approval screen shows of a requester, seen from the approver's address. */
  function requesterView(r: Requester, approverIp: string | null) {
    return {
      ip: r.ip,
      location: null,
      ...describeUserAgent(r.userAgent),
      userAgent: r.userAgent,
      // A hint only: never claimed for private addresses, which a wrong TRUST_PROXY_HOPS makes everyone share.
      sameNetwork:
        !!r.ip &&
        !!approverIp &&
        !isPrivateAddress(r.ip) &&
        rateLimitAddress(r.ip) === rateLimitAddress(approverIp),
    };
  }

  function qrPayload(c: Ctx, fragment: string): string {
    let origin: string;
    try {
      origin = new URL(deps.config.appUrl ?? c.req.url).origin;
    } catch {
      origin = new URL(c.req.url).origin;
    }
    return `${origin}/qr#${fragment}`;
  }

  function ownerOf(c: Ctx): string {
    return ownerKey(c.get('session').id ?? '');
  }

  /**
   * Whether the sign-in that approved a request still holds. Ending one session or the others does not move the epoch,
   * so an approval waiting to be collected would otherwise open a new sign-in after it.
   */
  async function approverSignedIn(userId: string, owner: string | null): Promise<boolean> {
    const sessions = await deps.sessions.listUser(userId);
    if (sessions.some((s) => ownerKey(s.id) === owner)) return true;
    const devices = await listActiveDevices(deps.db, userId, deps.auth.now(), deps.config.deviceLifetimes);
    return devices.some((d) => ownerKey(deviceSessionId(d.id)) === owner);
  }

  /** The `mfa_enforcement = required` check: the account must hold some second factor. */
  async function mfaMissing(userId: string): Promise<boolean> {
    if (!(await mfaRequiredOf(deps.db, userId))) return false;
    const row = await deps.db
      .selectFrom('users')
      .select([
        'totp_enabled',
        'recovery_email',
        sql<boolean>`EXISTS (SELECT 1 FROM passkeys p WHERE p.user_id = users.id)`.as('has_passkey'),
      ])
      .where('id', '=', userId)
      .executeTakeFirst();
    return !row || (!row.totp_enabled && !row.recovery_email && !row.has_passkey);
  }

  function log(
    type: string,
    e: { userId?: string | null; username?: string | null; ip: string | null; success: boolean },
  ) {
    void logAuthEvent(deps.db, deps.log, type, e);
  }

  async function usernameOf(userId: string): Promise<string | null> {
    const row = await deps.db
      .selectFrom('users')
      .select('username')
      .where('id', '=', userId)
      .executeTakeFirst();
    return row?.username ?? null;
  }

  function announce(p: Pairing): void {
    deps.hub.send(p.userId, { type: 'qr_pairing', id: p.id, status: p.status });
  }

  /**
   * A wrong verifier: counted on the request (the fifth cancels it) and on the address's sign-in budget.
   * Returns the answer (429 when the budget is spent, else 403).
   */
  async function wrongVerifier(c: Ctx, e: Pairing | LoginRequest, onCancel: () => void): Promise<Response> {
    e.failures++;
    log('qr_verifier_fail', {
      userId: e.userId,
      username: e.userId ? await usernameOf(e.userId) : null,
      ip: clientIp(c),
      success: false,
    });
    if (e.failures >= MAX_VERIFIER_FAILURES && isActive(e)) onCancel();
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    return c.json({ error: 'Wrong verifier', code: 'wrong_verifier' }, 403);
  }

  // ── A. Pair a phone from a signed-in browser ────────────────────────────────

  function pairingView(p: Pairing, approverIp: string | null) {
    return {
      id: p.id,
      status: p.status,
      reason: p.reason,
      createdAt: iso(p.createdAt),
      expiresAt: iso(p.expiresAt),
      device: p.device
        ? {
            name: p.device.name,
            platform: p.device.platform as DevicePlatform,
            claimedAt: iso(p.device.claimedAt),
            requester: requesterView(p.device.requester, approverIp),
          }
        : null,
    };
  }

  /** The pairing `id` of this session's user, created by this session; null otherwise (INV-24). */
  function ownPairing(c: Ctx, id: string): Pairing | null {
    const p = QR_RANDOM_RE.test(id) ? store.pairing(id) : null;
    return p && p.userId === c.get('userId') && p.owner === ownerOf(c) ? p : null;
  }

  api.route(loose(R['auth.qrPairCreate']), async (c, { body }) => {
    const userId = c.get('userId');
    const now = deps.auth.now();
    const r = deps.auth.limiter.consume(
      `qrpair:${userId}`,
      PAIR_CREATE_LIMIT.max,
      PAIR_CREATE_LIMIT.windowMs,
    );
    if (r.limited) return tooMany(c, r.resetMs, { error: TOO_MANY });
    // A device token outlives this session: a stolen cookie alone must not mint one.
    const account = await deps.db
      .selectFrom('users')
      .select(['username', 'password_hash'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!account) return c.json({ error: 'Not authenticated' }, 401);
    const refused = await requireReauth(
      c,
      { username: account.username, hash: account.password_hash },
      body.currentPassword,
      { field: 'currentPassword', what: 'pair a device' },
    );
    if (refused) return refused;
    if (await mfaMissing(userId)) {
      return c.json(
        { error: 'Set up two-factor authentication before pairing a device', code: MFA_REQUIRED },
        403,
      );
    }
    if (!store.hasRoom('pair')) return c.json(BUSY, 503);
    if ((await listActiveDevices(deps.db, userId, now)).length >= DEVICE_MAX_ACTIVE) {
      return c.json(
        {
          error: 'Too many devices are signed in. Sign one out in Settings > Security.',
          code: 'too_many_devices',
        },
        409,
      );
    }
    const owner = ownerOf(c);
    for (const old of store.pairingsOf(owner)) {
      store.end(old, 'denied', 'replaced');
      announce(old);
    }
    const id = qrRandom();
    const code = qrRandom();
    const p = store.addPairing(
      {
        kind: 'pair',
        userId,
        owner,
        status: 'waiting',
        reason: null,
        createdAt: now,
        expiresAt: now + PAIR_CLAIM_MS,
        endedAt: null,
        challenge: null,
        device: null,
        epoch: null,
        failures: 0,
      },
      code,
      id,
    );
    return c.json({
      id: p.id,
      code,
      qrPayload: qrPayload(c, `pair=${code}`),
      expiresAt: iso(p.expiresAt),
      expiresIn: secondsLeft(p.expiresAt, now),
    });
  });

  api.route(R['auth.qrPairStatus'], async (c, { params, query }) => {
    const wait = waitSeconds(query.wait);
    if (wait === null) return c.json({ error: 'wait must be 0 to 25' }, 400);
    if (query.after !== undefined && !PAIR_STATUSES.has(query.after)) {
      return c.json({ error: 'after must be a pairing status' }, 400);
    }
    let p = ownPairing(c, params.id);
    if (!p) return c.json({ error: PAIR_NOT_FOUND }, 404);
    if (query.after !== undefined && p.status === query.after && wait > 0) {
      await store.wait(p, wait);
      p = ownPairing(c, params.id);
      if (!p) return c.json({ error: PAIR_NOT_FOUND }, 404);
    }
    return c.json(pairingView(p, clientIp(c)));
  });

  api.route(loose(R['auth.qrPairClaim']), async (c, { body }) => {
    const budget = await signInBudgetHit(c);
    if (budget instanceof Response) return budget;
    if (typeof body.code !== 'string' || !QR_RANDOM_RE.test(body.code)) {
      return c.json({ error: 'code must be the pairing code of the QR' }, 400);
    }
    const problem = challengeProblem(body);
    if (problem) return c.json({ error: problem }, 400);
    const name = deviceNameOf(body.deviceName);
    if (!name) return c.json({ error: `deviceName is required (1 to ${DEVICE_NAME_MAX} characters)` }, 400);
    if (!DEVICE_PLATFORMS.includes(body.platform as DevicePlatform)) {
      return c.json({ error: `platform must be one of ${DEVICE_PLATFORMS.join(', ')}` }, 400);
    }
    const gone = () => c.json({ error: 'Pairing code not found or expired', code: 'expired' }, 404);
    const p = store.pairingByCode(body.code);
    if (!p || (p.status !== 'waiting' && p.status !== 'claimed')) return gone();
    const ip = clientIp(c);
    const username = await usernameOf(p.userId);
    if (p.status === 'claimed') {
      // Scanned twice: someone else may hold the code. Neither phone gets a token.
      store.end(p, 'denied', 'contested');
      announce(p);
      log('qr_pair_contested', { userId: p.userId, username, ip, success: false });
      return gone();
    }
    if (p.status !== 'waiting') return gone();
    const now = deps.auth.now();
    p.status = 'claimed';
    p.challenge = body.codeChallenge as string;
    p.device = { name, platform: body.platform as string, claimedAt: now, requester: requesterOf(c) };
    p.expiresAt = now + PAIR_DECIDE_MS;
    store.wake(p);
    announce(p);
    log('qr_pair_claimed', { userId: p.userId, username, ip, success: true });
    budget.release();
    return c.json({
      id: p.id,
      status: 'claimed' as const,
      expiresAt: iso(p.expiresAt),
      expiresIn: secondsLeft(p.expiresAt, now),
    });
  });

  api.route(R['auth.qrPairApprove'], async (c, { params }) => {
    const p = ownPairing(c, params.id);
    if (!p || p.status === 'expired') return c.json({ error: PAIR_NOT_FOUND }, 404);
    if (p.status !== 'claimed') return c.json({ error: 'Nothing to approve', code: 'not_claimed' }, 409);
    if (await mfaMissing(p.userId)) {
      return c.json(
        { error: 'Set up two-factor authentication before pairing a device', code: MFA_REQUIRED },
        403,
      );
    }
    // Re-read after the await: the pairing may have expired or been decided meanwhile.
    if (p.status !== 'claimed' || deps.auth.now() >= p.expiresAt) {
      return c.json({ error: 'Nothing to approve', code: 'not_claimed' }, 409);
    }
    p.status = 'approved';
    p.epoch = sessionEpochOf(c.get('session').data);
    store.wake(p);
    announce(p);
    log('qr_pair_approved', {
      userId: p.userId,
      username: c.get('session').data.username,
      ip: clientIp(c),
      success: true,
    });
    return c.json({ ok: true as const });
  });

  api.route(R['auth.qrPairDeny'], async (c, { params }) => {
    const p = ownPairing(c, params.id);
    if (!p || p.status === 'expired') return c.json({ error: PAIR_NOT_FOUND }, 404);
    if (p.status === 'completed') {
      return c.json(
        { error: 'The device is already connected: revoke it in the device list', code: 'completed' },
        409,
      );
    }
    if (isActive(p)) {
      store.end(p, 'denied', 'denied');
      announce(p);
      log('qr_pair_denied', {
        userId: p.userId,
        username: c.get('session').data.username,
        ip: clientIp(c),
        success: false,
      });
    }
    return c.json({ ok: true as const });
  });

  api.route(loose(R['auth.qrPairExchange']), async (c, { body }) => {
    if (typeof body.id !== 'string' || !QR_RANDOM_RE.test(body.id)) {
      return c.json({ error: 'id must be the pairing id of the claim' }, 400);
    }
    if (typeof body.codeVerifier !== 'string' || !VERIFIER_RE.test(body.codeVerifier)) {
      return c.json({ error: 'codeVerifier must be 43 to 128 characters of [A-Za-z0-9._~-]' }, 400);
    }
    const wait = waitSeconds(body.wait);
    if (wait === null || (body.wait !== undefined && typeof body.wait !== 'number')) {
      return c.json({ error: 'wait must be 0 to 25' }, 400);
    }
    const gone = () => c.json({ error: 'Pairing not found or expired', code: 'expired' }, 404);
    let p = store.pairing(body.id);
    if (!p?.challenge) return gone();
    if (!verifierMatches(body.codeVerifier, p.challenge)) {
      const pairing = p;
      return wrongVerifier(c, pairing, () => {
        store.end(pairing, 'denied', 'too_many_attempts');
        announce(pairing);
      });
    }
    if (p.status === 'claimed' && wait > 0) {
      await store.wait(p, wait);
      p = store.pairing(body.id);
      if (!p) return gone();
    }
    if (p.status === 'claimed') return c.json({ status: 'claimed' as const, expiresAt: iso(p.expiresAt) });
    if (p.status === 'denied') {
      return c.json({ error: 'The pairing was refused on the computer', code: 'denied' }, 403);
    }
    if (p.status !== 'approved' || !p.device || p.epoch === null) return gone();

    // Single use: completed before the first await, so a second exchange finds nothing to issue.
    const pairing = p;
    const device = p.device;
    const epoch = p.epoch;
    store.end(pairing, 'completed');
    const user = await deps.db
      .selectFrom('users')
      .select([...USER_COLUMNS, sessionEpochSql.as('session_epoch')])
      .where('id', '=', pairing.userId)
      .executeTakeFirst();
    if (!user || Number(user.session_epoch) !== epoch || !(await approverSignedIn(user.id, pairing.owner))) {
      // A password changed, the browser was signed out or the account went since the approval: nothing is issued.
      store.end(pairing, 'expired');
      announce(pairing);
      return gone();
    }
    const ip = clientIp(c);
    const created = await createDevice(deps.db, {
      userId: user.id,
      name: device.name,
      platform: device.platform as DevicePlatform,
      epoch,
      ip,
      now: deps.auth.now(),
      isAdmin: user.is_admin,
      lifetimes: deps.config.deviceLifetimes,
    });
    if (!created) {
      store.end(pairing, 'expired');
      announce(pairing);
      return c.json(
        {
          error: 'Too many devices are signed in. Sign one out in Settings > Security.',
          code: 'too_many_devices',
        },
        409,
      );
    }
    announce(pairing);
    deps.auth.mail.connectUser(user.id);
    log('device_login', { userId: user.id, username: user.username, ip, success: true });
    notifications.addQuietly(user.id, {
      kind: 'new_sign_in',
      title: 'New sign-in from a QR code',
      detail: `${device.name} (${device.platform}) from ${ip || 'an unknown address'}`,
    });
    const d = created.device;
    return c.json({
      status: 'completed' as const,
      token: created.token,
      expiresAt: new Date(created.expiresAt).toISOString(),
      device: {
        id: d.id,
        name: d.name,
        platform: d.platform,
        createdAt: d.createdAt.toISOString(),
        lastUsedAt: d.lastUsedAt ? d.lastUsedAt.toISOString() : null,
        lastIp: d.lastIp,
        current: false,
      },
      user: authUser(user),
    });
  });

  // ── B. Sign a browser in from a signed-in device ─────────────────────────────

  api.route(loose(R['auth.qrLoginCreate']), async (c, { body }) => {
    const source = creationKey(clientIp(c));
    const key = `qrlogin:${source}`;
    const r = deps.auth.limiter.consume(key, LOGIN_CREATE_LIMIT.max, LOGIN_CREATE_LIMIT.windowMs);
    if (r.limited) return tooMany(c, r.resetMs, { error: TOO_MANY });
    const problem = challengeProblem(body);
    if (problem) return c.json({ error: problem }, 400);
    // One source holds a few open requests at most, so a few hundred addresses cannot fill the instance cap.
    if (!store.sourceHasRoom(source)) return tooMany(c, LOGIN_MS + ENDED_KEPT_MS, { error: TOO_MANY });
    if (!store.hasRoom('login')) return c.json(BUSY, 503);
    const now = deps.auth.now();
    const id = qrRandom();
    const req = store.addLogin(
      {
        kind: 'login',
        status: 'waiting',
        createdAt: now,
        expiresAt: now + LOGIN_MS,
        endedAt: null,
        challenge: body.codeChallenge as string,
        requester: requesterOf(c),
        userId: null,
        owner: null,
        approverIp: null,
        epoch: null,
        failures: 0,
      },
      id,
      source,
    );
    return c.json({
      id: req.id,
      qrPayload: qrPayload(c, `login=${req.id}`),
      expiresAt: iso(req.expiresAt),
      expiresIn: secondsLeft(req.expiresAt, now),
    });
  });

  api.route(loose(R['auth.qrLoginPoll']), async (c, { params, body }) => {
    if (typeof body.codeVerifier !== 'string' || !VERIFIER_RE.test(body.codeVerifier)) {
      return c.json({ error: 'codeVerifier must be 43 to 128 characters of [A-Za-z0-9._~-]' }, 400);
    }
    const wait = waitSeconds(body.wait);
    if (wait === null || (body.wait !== undefined && typeof body.wait !== 'number')) {
      return c.json({ error: 'wait must be 0 to 25' }, 400);
    }
    const gone = () => c.json({ error: 'Sign-in request not found or expired', code: 'expired' }, 404);
    let req = QR_RANDOM_RE.test(params.id) ? store.login(params.id) : null;
    if (!req) return gone();
    if (!verifierMatches(body.codeVerifier, req.challenge)) {
      const request = req;
      return wrongVerifier(c, request, () => store.end(request, 'denied'));
    }
    if ((req.status === 'waiting' || req.status === 'scanned') && wait > 0) {
      await store.wait(req, wait);
      req = store.login(params.id);
      if (!req) return gone();
    }
    if (req.status === 'waiting' || req.status === 'scanned') {
      return c.json({ status: req.status, expiresAt: iso(req.expiresAt) });
    }
    if (req.status === 'denied') {
      store.forget(req);
      return c.json({ error: 'The sign-in was refused on the phone', code: 'denied' }, 403);
    }
    if (req.status !== 'approved' || !req.userId || req.epoch === null) return gone();

    // Single use: consumed before the first await.
    const request = req;
    const userId = req.userId;
    const epoch = req.epoch;
    store.end(request, 'completed');
    store.forget(request);
    const user = await deps.db
      .selectFrom('users')
      .select([...USER_COLUMNS, sessionEpochSql.as('session_epoch')])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user || Number(user.session_epoch) !== epoch) return gone();
    if (!(await approverSignedIn(user.id, request.owner))) return gone();
    // Nobody typed a credential in this browser: not a fresh re-authentication (no `reauthAt`).
    const answer = await completeSignIn(c, user, null, epoch, { reauthenticated: false });
    const ip = clientIp(c);
    log('qr_login_success', { userId: user.id, username: user.username, ip, success: true });
    const ua = describeUserAgent(request.requester.userAgent);
    notifications.addQuietly(user.id, {
      kind: 'new_sign_in',
      title: 'New sign-in from a QR code',
      detail: `${ua.browser ?? 'A browser'} on ${ua.os ?? 'an unknown system'} from ${ip || 'an unknown address'}`,
    });
    return c.json({ status: 'approved' as const, user: answer.user });
  });

  /** The request `id` bound to this session; null otherwise (INV-24). */
  function ownLogin(c: Ctx, id: string): LoginRequest | null {
    const req = QR_RANDOM_RE.test(id) ? store.login(id) : null;
    return req && req.userId === c.get('userId') && req.owner === ownerOf(c) ? req : null;
  }

  api.route(R['auth.qrLoginScan'], async (c, { params }) => {
    const userId = c.get('userId');
    const r = deps.auth.limiter.consume(`qrscan:${userId}`, SCAN_LIMIT.max, SCAN_LIMIT.windowMs);
    if (r.limited) return tooMany(c, r.resetMs, { error: TOO_MANY });
    let req = ownLogin(c, params.id);
    if (!req) {
      const open = QR_RANDOM_RE.test(params.id) ? store.login(params.id) : null;
      if (open?.status === 'waiting') {
        open.status = 'scanned';
        open.userId = userId;
        open.owner = ownerOf(c);
        open.approverIp = clientIp(c);
        store.wake(open);
        log('qr_login_scanned', {
          userId,
          username: c.get('session').data.username,
          ip: clientIp(c),
          success: true,
        });
        req = open;
      }
    }
    if (req?.status !== 'scanned') return c.json({ error: LOGIN_NOT_FOUND }, 404);
    const pin = await deps.db
      .selectFrom('users')
      .select('lock_pin_hash')
      .where('id', '=', userId)
      .executeTakeFirst();
    return c.json({
      id: req.id,
      status: 'scanned' as const,
      createdAt: iso(req.createdAt),
      expiresAt: iso(req.expiresAt),
      requester: requesterView(req.requester, clientIp(c)),
      pinRequired: !!pin?.lock_pin_hash,
    });
  });

  api.route(loose(R['auth.qrLoginApprove']), async (c, { params, body }) => {
    const userId = c.get('userId');
    const req = ownLogin(c, params.id);
    if (!req || req.status === 'expired') return c.json({ error: LOGIN_NOT_FOUND }, 404);
    if (req.status !== 'scanned') return c.json({ error: 'Already decided', code: 'already_decided' }, 409);
    if (await mfaMissing(userId)) {
      return c.json(
        { error: 'Set up two-factor authentication before approving a sign-in', code: MFA_REQUIRED },
        403,
      );
    }
    const row = await deps.db
      .selectFrom('users')
      .select(['lock_pin_hash', 'username', 'password_hash'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (row && !row.lock_pin_hash && c.get('session').deviceId === null) {
      // As pairing a phone: a browser session alone, which may be a stolen cookie, does not open another one. An app
      // is behind the lock of its phone.
      const refused = await requireReauth(
        c,
        { username: row.username, hash: row.password_hash },
        body.password,
        { field: 'password', what: 'approve a sign-in' },
      );
      if (refused) return refused;
    }
    if (row?.lock_pin_hash) {
      const pin = typeof body.pin === 'string' ? body.pin : '';
      if (!pin) return c.json({ error: 'Enter your lock PIN to approve', code: 'pin_required' }, 403);
      const attempt = consumePinAttempt(deps.auth.limiter, 'confirm', sessionKey(c));
      if (attempt.limited || !(await verifyPassword(pin, row.lock_pin_hash))) {
        if (attempt.limited || attempt.left === 0) {
          if (isActive(req)) store.end(req, 'denied');
          return tooMany(c, attempt.resetMs, { error: TOO_MANY });
        }
        return c.json({ error: 'Incorrect PIN', code: 'wrong_pin' }, 403);
      }
      attempt.succeeded();
    }
    // Re-read after the awaits: the request may have expired or been decided meanwhile.
    if (req.status !== 'scanned' || deps.auth.now() >= req.expiresAt) {
      return c.json({ error: 'Already decided', code: 'already_decided' }, 409);
    }
    req.status = 'approved';
    req.epoch = sessionEpochOf(c.get('session').data);
    req.expiresAt = deps.auth.now() + LOGIN_COMPLETE_MS;
    store.wake(req);
    log('qr_login_approved', {
      userId,
      username: c.get('session').data.username,
      ip: clientIp(c),
      success: true,
    });
    return c.json({ ok: true as const });
  });

  api.route(R['auth.qrLoginDeny'], async (c, { params }) => {
    const req = ownLogin(c, params.id);
    if (!req || req.status === 'expired') return c.json({ error: LOGIN_NOT_FOUND }, 404);
    if (req.status !== 'scanned') return c.json({ error: 'Already decided', code: 'already_decided' }, 409);
    store.end(req, 'denied');
    log('qr_login_denied', {
      userId: req.userId,
      username: c.get('session').data.username,
      ip: clientIp(c),
      success: false,
    });
    return c.json({ ok: true as const });
  });
}
