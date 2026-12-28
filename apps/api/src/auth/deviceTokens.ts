// Device tokens (specs/api/auth.md#device-tokens): the long-lived, revocable credential of a native app,
// sent as `Authorization: Bearer <token>` instead of the session cookie. The token is 256 random bits shown
// once at sign-in; only its SHA-256 is stored, in `device_tokens` (migration 0053). A token is valid while
// its row is not revoked, its `epoch` is the user's session epoch (auth/sessionEpoch.ts: a password change,
// a reset or an admin revocation ends every device at once), it was used in the last DEVICE_IDLE_MS, and it is
// within its lifetimes (DeviceLifetimes: the token value since it was issued, the device since it signed in).
// auth.deviceRefresh swaps the token for a new one (migration 0060). The answer may never reach the app, so the old
// one stays accepted until the new one is used for the first time; from then on for DEVICE_ROTATION_GRACE_MS, and
// used after that it revokes the device (it was copied).
import { createHash, randomBytes } from 'node:crypto';
import type { Database, Logger } from '@plimail/core';
import { type Generated, sql } from 'kysely';
import { background } from '../background.ts';
import { logAuthEvent } from './events.ts';

export type DeviceTokensTable = {
  id: Generated<string>;
  user_id: string;
  token_hash: string;
  name: string;
  platform: string;
  epoch: number;
  created_at: Generated<Date>;
  last_used_at: Date | null;
  last_ip: string | null;
  revoked_at: Date | null;
};

/**
 * The tokens a device held before its current one (migration 0060), kept to accept them for a short grace and
 * to spot a reuse. The newest `retired_at` of a device is when its current token was issued (none: `created_at`);
 * the one before a row's own is when that row's token was. `grace_until` is GRACE_NOT_STARTED while no token issued
 * after this one was ever used.
 */
export type DeviceTokenHistoryTable = {
  token_hash: string;
  device_id: string;
  retired_at: Date;
  grace_until: Date;
};

type DeviceDb = {
  device_tokens: DeviceTokensTable;
  device_token_history: DeviceTokenHistoryTable;
  user_session_epochs: { user_id: string; epoch: number };
};

/** What a client sends before its token: `Authorization: Bearer plmd_...`. The prefix helps secret scanners. */
export const DEVICE_TOKEN_PREFIX = 'plmd_';
/** `plmd_` + 43 base64url characters (32 bytes). Anything else is not looked up. */
const TOKEN_RE = /^plmd_[A-Za-z0-9_-]{43}$/;
/** A device not used for this long is no longer accepted (it stays listed nowhere; the row is kept). */
export const DEVICE_IDLE_MS = 90 * 24 * 60 * 60 * 1000;
/** `last_used_at` and `last_ip` are rewritten at most this often per device (one write per minute, not per request). */
export const DEVICE_TOUCH_MS = 60 * 1000;
/** The most active devices a user may hold; a sign-in past it answers 409. */
export const DEVICE_MAX_ACTIVE = 50;
export const DEVICE_NAME_MAX = 100;
export const DEVICE_PLATFORMS = ['android', 'ios', 'other'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The absolute lifetimes of device tokens (specs/api/auth.md#device-tokens), shorter for admins (read from the
 * user row at each request, so a promotion shortens them at once). Neither is extended by use.
 */
export type DeviceLifetimes = {
  /** How long one token value is accepted after it was issued (sign-in or auth.deviceRefresh). */
  tokenTtlMs: number;
  adminTokenTtlMs: number;
  /** How long after its sign-in a device may go on (refreshing included); then the app signs in again. */
  maxAgeMs: number;
  adminMaxAgeMs: number;
};

export const DEFAULT_DEVICE_LIFETIMES: DeviceLifetimes = {
  tokenTtlMs: 90 * DAY_MS,
  adminTokenTtlMs: 30 * DAY_MS,
  maxAgeMs: 365 * DAY_MS,
  adminMaxAgeMs: 90 * DAY_MS,
};

/** How long a replaced token is still accepted once a newer one was used (requests in flight). */
export const DEVICE_ROTATION_GRACE_MS = 5 * 60 * 1000;
/** `grace_until` of a replaced token while nothing proves that the app received a newer one. */
export const GRACE_NOT_STARTED = new Date('9999-12-31T00:00:00.000Z');
/** auth.deviceRefresh calls allowed per device per hour. */
export const DEVICE_REFRESH_LIMIT = { max: 20, windowMs: 60 * 60 * 1000 };

/**
 * `DEVICE_TOKEN_TTL_DAYS`, `DEVICE_TOKEN_TTL_ADMIN_DAYS`, `DEVICE_MAX_AGE_DAYS`, `DEVICE_MAX_AGE_ADMIN_DAYS`:
 * whole days from 1 to 3650, unset or blank for the default; anything else stops the start. An admin limit
 * longer than the user one is lowered to it.
 */
export function deviceLifetimesFromEnv(env: Record<string, string | undefined>): DeviceLifetimes {
  const days = (name: string, raw: string | undefined, fallback: number): number => {
    const text = raw?.trim();
    if (!text) return fallback;
    const n = /^\d{1,4}$/.test(text) ? Number(text) : 0;
    if (n < 1 || n > 3650) throw new Error(`${name} must be a whole number of days from 1 to 3650`);
    return n * DAY_MS;
  };
  const d = DEFAULT_DEVICE_LIFETIMES;
  const tokenTtlMs = days('DEVICE_TOKEN_TTL_DAYS', env.DEVICE_TOKEN_TTL_DAYS, d.tokenTtlMs);
  const maxAgeMs = days('DEVICE_MAX_AGE_DAYS', env.DEVICE_MAX_AGE_DAYS, d.maxAgeMs);
  const adminTokenTtlMs = days(
    'DEVICE_TOKEN_TTL_ADMIN_DAYS',
    env.DEVICE_TOKEN_TTL_ADMIN_DAYS,
    Math.min(d.adminTokenTtlMs, tokenTtlMs),
  );
  const adminMaxAgeMs = days(
    'DEVICE_MAX_AGE_ADMIN_DAYS',
    env.DEVICE_MAX_AGE_ADMIN_DAYS,
    Math.min(d.adminMaxAgeMs, maxAgeMs),
  );
  return {
    tokenTtlMs,
    maxAgeMs,
    adminTokenTtlMs: Math.min(adminTokenTtlMs, tokenTtlMs),
    adminMaxAgeMs: Math.min(adminMaxAgeMs, maxAgeMs),
  };
}

type LifeRow = { created_at: Date; token_issued_at: Date | null; is_admin: boolean };

const ms = (d: Date) => new Date(d).getTime();

/** The end of the device itself: its sign-in plus the absolute lifetime. */
function deviceEnd(row: LifeRow, l: DeviceLifetimes): number {
  return ms(row.created_at) + (row.is_admin ? l.adminMaxAgeMs : l.maxAgeMs);
}

/** When the current token stops being accepted: its own lifetime, capped by the device's. */
export function tokenExpiry(row: LifeRow, l: DeviceLifetimes): number {
  const issued = row.token_issued_at ? ms(row.token_issued_at) : ms(row.created_at);
  return Math.min(issued + (row.is_admin ? l.adminTokenTtlMs : l.tokenTtlMs), deviceEnd(row, l));
}

/** The `Session.id` of a request or socket authenticated by a device token. Never a real session id. */
export const deviceSessionId = (deviceId: string): string => `device:${deviceId}`;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function newDeviceToken(): string {
  return `${DEVICE_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
}

/** The token of an `Authorization` header, or null when the header is absent or not `Bearer`. */
export function bearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer[ ]+(\S+)\s*$/i.exec(header);
  return m ? (m[1] as string) : null;
}

/**
 * True when the header is `Bearer plmd_...`, well formed or not: a device token attempt. Other bearer values
 * are not ours (the monitoring `HEALTH_TOKEN` of `/api/health`) and leave the request to the cookie session.
 */
export function isBearerHeader(header: string | null | undefined): boolean {
  return !!header && /^\s*Bearer[ ]+plmd_/i.test(header);
}

const tables = (db: Database) => db.withTables<DeviceDb>();

/** The user's current epoch, as SQL on `device_tokens` (no row = 0). */
const currentEpoch = sql<number>`COALESCE((SELECT e.epoch FROM user_session_epochs e WHERE e.user_id = device_tokens.user_id), 0)`;

const activeSince = (now: number) => new Date(now - DEVICE_IDLE_MS);

/** When the device's current token was issued: its last refresh, else NULL (the sign-in, `created_at`). */
const issuedAt = sql<Date | null>`(SELECT MAX(h.retired_at) FROM device_token_history h WHERE h.device_id = device_tokens.id)`;

/** Whether a token the device replaced still waits for a newer one to be used. */
const waitingTokens = sql<boolean>`EXISTS (SELECT 1 FROM device_token_history h WHERE h.device_id = device_tokens.id AND h.grace_until >= ${GRACE_NOT_STARTED})`;

/** The devices not revoked and used recently, with what the lifetimes and the epoch check need. */
function liveDevices(db: Database, now: number) {
  return tables(db)
    .selectFrom('device_tokens')
    .innerJoin('users', 'users.id', 'device_tokens.user_id')
    .select([
      'device_tokens.id',
      'device_tokens.user_id',
      'device_tokens.epoch',
      'device_tokens.name',
      'device_tokens.platform',
      'device_tokens.created_at',
      issuedAt.as('token_issued_at'),
      'device_tokens.last_used_at',
      'device_tokens.last_ip',
      'users.is_admin',
      currentEpoch.as('current_epoch'),
    ])
    .where('device_tokens.revoked_at', 'is', null)
    .where(sql<Date>`COALESCE(device_tokens.last_used_at, device_tokens.created_at)`, '>', activeSince(now));
}

/** The ids (as `deviceSessionId`), by user, of the devices signed in now: not revoked, in use, under the current epoch. */
export async function liveDeviceSessionIds(
  db: Database,
  userIds: readonly string[],
  now: number,
  lifetimes: DeviceLifetimes = DEFAULT_DEVICE_LIFETIMES,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (userIds.length === 0) return out;
  const rows = await liveDevices(db, now).where('device_tokens.user_id', 'in', userIds).execute();
  for (const r of rows) {
    if (r.epoch !== Number(r.current_epoch) || tokenExpiry(r, lifetimes) <= now) continue;
    out.set(r.user_id, [...(out.get(r.user_id) ?? []), deviceSessionId(r.id)]);
  }
  return out;
}

/**
 * A device the token proves: who it acts for, the epoch it was signed in under (always the current one), when
 * this token expires, and whether it is one the device replaced.
 */
export type DeviceAuth = {
  id: string;
  userId: string;
  epoch: number;
  expiresAt: number;
  viaGrace: boolean;
  /** SHA-256 of the token presented. */
  tokenHash: string;
};

export type VerifyOptions = {
  now: number;
  ip?: string | null;
  touch?: boolean;
  lifetimes?: DeviceLifetimes;
  /** Called when a retired token came back after its grace and the device was revoked for it. */
  onReuse?: (device: { id: string; userId: string }) => void;
};

/**
 * The device of a token, or null: malformed, unknown, revoked, idle too long, past a lifetime, or signed in
 * under an older epoch. A token the device replaced is accepted, within its own lifetime, until a newer one is
 * used, then for the grace; used later, it revokes the device (one of the two holders is not the app). The first use
 * of a token starts the grace of those before it, before the answer. Records the use (time and address) at most once
 * a minute, after the answer.
 */
export async function verifyDeviceToken(
  db: Database,
  token: string,
  opts: VerifyOptions,
): Promise<DeviceAuth | null> {
  if (!TOKEN_RE.test(token)) return null;
  const hash = sha256(token);
  const lifetimes = opts.lifetimes ?? DEFAULT_DEVICE_LIFETIMES;
  let row = await liveDevices(db, opts.now)
    .select(waitingTokens.as('waiting'))
    .where('device_tokens.token_hash', '=', hash)
    .executeTakeFirst();
  let old: ReplacedToken | undefined;
  if (!row) {
    // Not a current token: maybe one the device held before (the refresh writes both in one transaction).
    old = await replacedToken(db, hash);
    if (!old) return null;
    if (ms(old.grace_until) <= opts.now) {
      const revoked = await revokeReusedDevice(db, old.device_id);
      if (revoked) opts.onReuse?.(revoked);
      return null;
    }
    row = await liveDevices(db, opts.now)
      .select(waitingTokens.as('waiting'))
      .where('device_tokens.id', '=', old.device_id)
      .executeTakeFirst();
  }
  if (!row || row.epoch !== Number(row.current_epoch)) return null;
  const expiresAt = old ? replacedExpiry(old, row, lifetimes) : tokenExpiry(row, lifetimes);
  if (expiresAt <= opts.now) return null;
  const issued = old ? old.issued_at : row.token_issued_at;
  if (row.waiting && issued) await startGraces(db, row, issued, lifetimes, opts.now);
  const ip = opts.ip ? opts.ip.slice(0, 45) : null;
  const stale = !row.last_used_at || opts.now - new Date(row.last_used_at).getTime() >= DEVICE_TOUCH_MS;
  if (opts.touch !== false && (stale || (ip && ip !== row.last_ip))) {
    void background(
      tables(db)
        .updateTable('device_tokens')
        .set({ last_used_at: new Date(opts.now), ...(ip ? { last_ip: ip } : {}) })
        .where('id', '=', row.id)
        .execute()
        .catch(() => {}),
    );
  }
  return { id: row.id, userId: row.user_id, epoch: row.epoch, expiresAt, viaGrace: !!old, tokenHash: hash };
}

type ReplacedToken = { token_hash: string; device_id: string; grace_until: Date; issued_at: Date | null };

/** The tokens some device held before its current one, and when each was issued (null: at the sign-in). */
function replacedTokens(db: Database) {
  return tables(db)
    .selectFrom('device_token_history')
    .select([
      'token_hash',
      'device_id',
      'grace_until',
      sql<Date | null>`(SELECT MAX(p.retired_at) FROM device_token_history p WHERE p.device_id = device_token_history.device_id AND p.retired_at < device_token_history.retired_at)`.as(
        'issued_at',
      ),
    ]);
}

const replacedToken = (db: Database, hash: string): Promise<ReplacedToken | undefined> =>
  replacedTokens(db).where('token_hash', '=', hash).executeTakeFirst();

const waits = (old: ReplacedToken) => ms(old.grace_until) >= GRACE_NOT_STARTED.getTime();

/**
 * When a replaced token stops being accepted by age: its own end, as if it had never been replaced. Once its grace
 * runs, the requests in flight of a token refreshed at its last minute may pass it by that grace, no more.
 */
function replacedExpiry(old: ReplacedToken, row: LifeRow, l: DeviceLifetimes): number {
  const own = tokenExpiry({ ...row, token_issued_at: old.issued_at }, l);
  return waits(old) ? own : Math.min(own + DEVICE_ROTATION_GRACE_MS, deviceEnd(row, l));
}

/**
 * A token issued at `issued` was used: the app has it. The grace of those it replaced starts now, once. Not of one
 * issued since by a refresh whose answer may be lost. A token already past its own end gets none: it has no request in
 * flight.
 */
async function startGraces(
  db: Database,
  device: LifeRow & { id: string },
  issued: Date,
  l: DeviceLifetimes,
  now: number,
): Promise<void> {
  const waiting = await replacedTokens(db)
    .where('device_id', '=', device.id)
    .where('grace_until', '>=', GRACE_NOT_STARTED)
    // Read in milliseconds; two retirements are at least one apart (rotateDeviceToken).
    .where('retired_at', '<', new Date(ms(issued) + 1))
    .execute();
  const over = waiting.filter((w) => replacedExpiry(w, device, l) <= now).map((w) => w.token_hash);
  const alive = waiting.map((w) => w.token_hash).filter((h) => !over.includes(h));
  for (const [hashes, until] of [
    [over, now],
    [alive, now + DEVICE_ROTATION_GRACE_MS],
  ] as const) {
    if (hashes.length === 0) continue;
    await tables(db)
      .updateTable('device_token_history')
      .set({ grace_until: new Date(until) })
      .where('token_hash', 'in', hashes)
      .where('grace_until', '>=', GRACE_NOT_STARTED)
      .execute();
  }
}

/**
 * Revokes a device whose retired token was used after its grace; who it was, when it was still active. One that an
 * epoch bump had already signed out is left alone: nobody stole anything, its app just has not heard yet.
 */
async function revokeReusedDevice(db: Database, id: string): Promise<{ id: string; userId: string } | null> {
  const row = await tables(db)
    .updateTable('device_tokens')
    .set({ revoked_at: sql<Date>`NOW()` })
    .where('id', '=', id)
    .where('revoked_at', 'is', null)
    .where('epoch', '=', currentEpoch)
    .returning(['id', 'user_id'])
    .executeTakeFirst();
  return row ? { id: row.id, userId: row.user_id } : null;
}

/**
 * The same checks by row id (the WebSocket re-check of an open socket), on the device's current token: whether the
 * device is still signed in. The end of the token the socket was opened with is the hub's to keep.
 */
export async function checkDevice(
  db: Database,
  id: string,
  now: number,
  lifetimes: DeviceLifetimes = DEFAULT_DEVICE_LIFETIMES,
): Promise<Omit<DeviceAuth, 'tokenHash'> | null> {
  const row = await liveDevices(db, now).where('device_tokens.id', '=', id).executeTakeFirst();
  if (!row || row.epoch !== Number(row.current_epoch)) return null;
  const expiresAt = tokenExpiry(row, lifetimes);
  if (expiresAt <= now) return null;
  return { id: row.id, userId: row.user_id, epoch: row.epoch, expiresAt, viaGrace: false };
}

export type DeviceRow = {
  id: string;
  name: string;
  platform: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  lastIp: string | null;
};

/**
 * The user's devices that still sign in: not revoked, current epoch, used recently, within their lifetimes.
 * Newest use first.
 */
export async function listActiveDevices(
  db: Database,
  userId: string,
  now: number,
  lifetimes: DeviceLifetimes = DEFAULT_DEVICE_LIFETIMES,
): Promise<DeviceRow[]> {
  const rows = await liveDevices(db, now)
    .where('device_tokens.user_id', '=', userId)
    .where('device_tokens.epoch', '=', currentEpoch)
    .orderBy(sql`COALESCE(device_tokens.last_used_at, device_tokens.created_at)`, 'desc')
    .orderBy('device_tokens.id')
    .execute();
  return rows
    .filter((r) => tokenExpiry(r, lifetimes) > now)
    .map((r) => ({
      id: r.id,
      name: r.name,
      platform: r.platform,
      createdAt: new Date(r.created_at),
      lastUsedAt: r.last_used_at ? new Date(r.last_used_at) : null,
      lastIp: r.last_ip,
    }));
}

/** First key of the advisory lock that serializes createDevice per user (the second is hashtext(user id)). */
const DEVICE_CREATE_LOCK = 7936355;

/**
 * Stores a new device under `epoch` (the one read with the credential just checked, never re-read) and returns
 * its token, shown once. Null when the user already holds DEVICE_MAX_ACTIVE active devices.
 */
export async function createDevice(
  db: Database,
  input: {
    userId: string;
    name: string;
    platform: DevicePlatform;
    epoch: number;
    ip: string | null;
    now: number;
    /** Decides the lifetimes of the new token. */
    isAdmin: boolean;
    lifetimes?: DeviceLifetimes;
  },
): Promise<{ token: string; expiresAt: number; device: DeviceRow } | null> {
  const lifetimes = input.lifetimes ?? DEFAULT_DEVICE_LIFETIMES;
  const token = newDeviceToken();
  const at = new Date(input.now);
  // Count and insert under a per-user lock: parallel sign-ins cannot go past the cap together.
  const create = async (trx: Database) => {
    await sql`SELECT pg_advisory_xact_lock(${DEVICE_CREATE_LOCK}, hashtext(${input.userId}))`.execute(trx);
    const active = await listActiveDevices(trx, input.userId, input.now, lifetimes);
    if (active.length >= DEVICE_MAX_ACTIVE) return null;
    return insertDevice(trx, input, token, at);
  };
  // Inside the caller's transaction (a device enrollment writes the authenticator with it), the lock is held
  // until that one ends.
  const row = await (db.isTransaction ? create(db) : db.transaction().execute(create));
  if (!row) return null;
  return {
    token,
    expiresAt: tokenExpiry({ created_at: at, token_issued_at: at, is_admin: input.isAdmin }, lifetimes),
    device: {
      id: row.id,
      name: input.name,
      platform: input.platform,
      createdAt: new Date(row.created_at),
      lastUsedAt: at,
      lastIp: input.ip ? input.ip.slice(0, 45) : null,
    },
  };
}

function insertDevice(
  db: Database,
  input: { userId: string; name: string; platform: DevicePlatform; epoch: number; ip: string | null },
  token: string,
  at: Date,
) {
  return tables(db)
    .insertInto('device_tokens')
    .values({
      user_id: input.userId,
      token_hash: sha256(token),
      name: input.name,
      platform: input.platform,
      epoch: input.epoch,
      created_at: at,
      last_used_at: at,
      last_ip: input.ip ? input.ip.slice(0, 45) : null,
    })
    .returning(['id', 'created_at'])
    .executeTakeFirstOrThrow();
}

/**
 * auth.deviceRefresh: swaps the device's token for a new one, shown once. `token` is the one the request was
 * authenticated with: the current one, or one it replaced that is still accepted (the app lost the answer of its last
 * refresh and tries again). The token it replaces, and the one sent, stay accepted until the new one is used, then for
 * the grace. The row is locked, so two refreshes in parallel run one after the other; every answer holds a token that
 * works, since nothing says which one the app keeps, and the first use of the last one retires the others. Null when the device can no longer refresh (revoked, epoch moved, past its lifetime meanwhile).
 */
export async function rotateDeviceToken(
  db: Database,
  input: {
    deviceId: string;
    token: string;
    now: number;
    lifetimes?: DeviceLifetimes;
  },
): Promise<{ token: string; expiresAt: number; device: DeviceRow } | null> {
  const lifetimes = input.lifetimes ?? DEFAULT_DEVICE_LIFETIMES;
  const hash = sha256(input.token);
  return db.transaction().execute(async (trx) => {
    // Locked first, read in a second statement: one that waited for the lock sees the new row, but its sub-selects
    // still read as before the wait, and would miss the retirement the other refresh has just written.
    await tables(trx)
      .selectFrom('device_tokens')
      .select('id')
      .where('id', '=', input.deviceId)
      .forUpdate()
      .execute();
    const row = await tables(trx)
      .selectFrom('device_tokens')
      .select([
        'id',
        'user_id',
        'token_hash',
        'name',
        'platform',
        'epoch',
        'created_at',
        'last_ip',
        issuedAt.as('token_issued_at'),
        currentEpoch.as('current_epoch'),
      ])
      .where('id', '=', input.deviceId)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    if (!row || row.epoch !== Number(row.current_epoch)) return null;
    const user = await trx
      .selectFrom('users')
      .select('is_admin')
      .where('id', '=', row.user_id)
      .executeTakeFirst();
    if (!user) return null;
    if (row.token_hash !== hash) {
      const old = await replacedToken(trx, hash);
      if (!old || old.device_id !== row.id || ms(old.grace_until) <= input.now) return null;
      const life = { ...row, is_admin: user.is_admin };
      if (replacedExpiry(old, life, lifetimes) <= input.now) return null;
    }
    // Never the instant of the refresh before: the order of `retired_at` says which token came first.
    const at = new Date(Math.max(input.now, row.token_issued_at ? ms(row.token_issued_at) + 1 : 0));
    const life = { created_at: row.created_at, token_issued_at: at, is_admin: user.is_admin };
    if (deviceEnd(life, lifetimes) <= input.now) return null;
    const token = newDeviceToken();
    await tables(trx)
      .insertInto('device_token_history')
      .values({
        token_hash: row.token_hash,
        device_id: row.id,
        retired_at: at,
        grace_until: GRACE_NOT_STARTED,
      })
      .onConflict((oc) => oc.column('token_hash').doNothing())
      .execute();
    await tables(trx)
      .updateTable('device_tokens')
      .set({ token_hash: sha256(token), last_used_at: at })
      .where('id', '=', row.id)
      .execute();
    return {
      token,
      expiresAt: tokenExpiry(life, lifetimes),
      device: {
        id: row.id,
        name: row.name,
        platform: row.platform,
        createdAt: new Date(row.created_at),
        lastUsedAt: at,
        lastIp: row.last_ip,
      },
    };
  });
}

/** Revokes one device of the user (INV-24: another user's id revokes nothing). True when it was active. */
export async function revokeDevice(db: Database, userId: string, id: string): Promise<boolean> {
  const row = await tables(db)
    .updateTable('device_tokens')
    .set({ revoked_at: sql<Date>`NOW()` })
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .returning('id')
    .executeTakeFirst();
  return !!row;
}

/** Revokes every device of the user but `exceptId`; returns the ids it revoked, to close their sockets. */
export async function revokeOtherDevices(db: Database, userId: string, exceptId?: string): Promise<string[]> {
  let q = tables(db)
    .updateTable('device_tokens')
    .set({ revoked_at: sql<Date>`NOW()` })
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null);
  if (exceptId) q = q.where('id', '!=', exceptId);
  const rows = await q.returning('id').execute();
  return rows.map((r) => r.id);
}

/**
 * Before a password change made with a device token bumps the epoch: when that token still waits for a newer one to be
 * used (the answer of its refresh was lost), it is the only one the app has. It becomes the current token again, with
 * the date it was issued on, and the bump ends all the others, the lost ones included. Any other token is left to the
 * bump: the current one stays, a replaced one ends.
 */
export async function keepRequestToken(db: Database, deviceId: string, hash: string): Promise<void> {
  const row = await tables(db)
    .selectFrom('device_tokens')
    .select(['token_hash', 'created_at'])
    .where('id', '=', deviceId)
    .where('revoked_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (!row || row.token_hash === hash) return;
  const mine = await replacedToken(db, hash);
  if (!mine || mine.device_id !== deviceId || !waits(mine)) return;
  const history = () => tables(db).updateTable('device_token_history').where('device_id', '=', deviceId);
  await tables(db).deleteFrom('device_token_history').where('token_hash', '=', hash).execute();
  // The newest `retired_at` dates the current token: none may be later than this one's issue.
  const issued = mine.issued_at ?? row.created_at;
  await history().set({ retired_at: issued }).where('retired_at', '>', issued).execute();
  await tables(db)
    .insertInto('device_token_history')
    .values({
      token_hash: row.token_hash,
      device_id: deviceId,
      retired_at: issued,
      grace_until: GRACE_NOT_STARTED,
    })
    .execute();
  await tables(db)
    .updateTable('device_tokens')
    .set({ token_hash: hash })
    .where('id', '=', deviceId)
    .execute();
}

/**
 * Moves a device to the user's new epoch, when the request it authenticated changed its own password: like the
 * cookie session that does so, it stays signed in while every other one is revoked.
 */
export async function moveDeviceEpoch(db: Database, id: string, epoch: number): Promise<void> {
  await tables(db)
    .updateTable('device_tokens')
    .set({ epoch })
    .where('id', '=', id)
    .where('revoked_at', 'is', null)
    .where('epoch', '<', epoch)
    .execute();
}

/**
 * What follows a reuse (a replaced token used after its grace; the device is already revoked): the device's
 * sockets close at once and `device_token_reuse` is logged. Shared by the bearer check and the WebSocket.
 */
export function deviceReuseHandler(
  db: () => Database,
  log: Logger,
  closeSession: (sessionId: string) => void,
): (device: { id: string; userId: string }, ip?: string | null) => void {
  return (device, ip) => {
    closeSession(deviceSessionId(device.id));
    void logAuthEvent(db(), log, 'device_token_reuse', {
      userId: device.userId,
      ip: ip ?? null,
      success: false,
    });
  };
}

/**
 * Ends the grace of every token the user's devices replaced, started or not, in the caller's transaction: any epoch
 * bump (a password change, a reset, a revocation of every session). The device that changed its own password keeps
 * only its current token (keepRequestToken: the one that made the change); a later use of a replaced one is a reuse
 * and revokes it.
 */
export async function endReplacedTokenGraces(
  db: Database,
  userId: string,
  now: number = Date.now(),
): Promise<void> {
  const at = new Date(now);
  await tables(db)
    .updateTable('device_token_history')
    .set({ grace_until: at })
    .where('grace_until', '>', at)
    .where(
      'device_id',
      'in',
      tables(db).selectFrom('device_tokens').select('id').where('user_id', '=', userId),
    )
    .execute();
}

/** The WebSocket hub's view of the device tokens (ws/hub.ts `devices`). `db` is read at each call. */
export function deviceVerifier(
  db: () => Database,
  now: () => number = Date.now,
  lifetimes: DeviceLifetimes = DEFAULT_DEVICE_LIFETIMES,
  onReuse?: (device: { id: string; userId: string }) => void,
) {
  return {
    verify: (token: string) => verifyDeviceToken(db(), token, { now: now(), lifetimes, onReuse }),
    check: (id: string) => checkDevice(db(), id, now(), lifetimes),
  };
}

/**
 * Deletes the rows that can never sign in again and are older than the security log's retention: revoked
 * more than 90 days ago, or idle for more than 90 days (which also covers a device left behind by an epoch
 * bump, or a device past its lifetimes, once it is that old). Replaced tokens retired that long ago go too (a
 * reuse of one then answers 401 without revoking). main.ts runs it with the auth events pruning, every hour.
 */
export async function pruneDeviceTokens(db: Database, now: number = Date.now()): Promise<number> {
  const cutoff = new Date(now - DEVICE_IDLE_MS);
  // The newest row of a device stays: it dates the current token. All of them do while one still waits for a newer
  // token to be used: it is a valid token (its lifetime may be set longer than this), dated by the row before it.
  await tables(db)
    .deleteFrom('device_token_history')
    .where('retired_at', '<', cutoff)
    .where(
      sql<boolean>`EXISTS (SELECT 1 FROM device_token_history n WHERE n.device_id = device_token_history.device_id AND n.retired_at > device_token_history.retired_at)`,
    )
    .where(
      sql<boolean>`NOT EXISTS (SELECT 1 FROM device_token_history w WHERE w.device_id = device_token_history.device_id AND w.grace_until >= ${GRACE_NOT_STARTED})`,
    )
    .execute();
  const rows = await tables(db)
    .deleteFrom('device_tokens')
    .where((eb) =>
      eb.or([eb('revoked_at', '<', cutoff), eb(sql<Date>`COALESCE(last_used_at, created_at)`, '<', cutoff)]),
    )
    .returning('id')
    .execute();
  return rows.length;
}
