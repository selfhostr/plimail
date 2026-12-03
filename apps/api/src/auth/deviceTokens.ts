// Device tokens (specs/api/auth.md#device-tokens): the long-lived, revocable credential of a native app,
// sent as `Authorization: Bearer <token>` instead of the session cookie. The token is 256 random bits shown
// once at sign-in; only its SHA-256 is stored, in `device_tokens` (migration 0023). A token is valid while
// its row is not revoked, its `epoch` is the user's session epoch (auth/sessionEpoch.ts: a password change,
// a reset or an admin revocation ends every device at once) and it was used in the last DEVICE_IDLE_MS.
import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '@plimail/core';
import { type Generated, sql } from 'kysely';
import { background } from '../background.ts';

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

type DeviceDb = {
  device_tokens: DeviceTokensTable;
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

/** A device the token proves: who it acts for and the epoch it was signed in under (always the current one). */
export type DeviceAuth = { id: string; userId: string; epoch: number };

/**
 * The device of a token, or null: malformed, unknown, revoked, idle too long, or signed in under an older
 * epoch. Records the use (time and address) at most once a minute, after the answer.
 */
export async function verifyDeviceToken(
  db: Database,
  token: string,
  opts: { now: number; ip?: string | null; touch?: boolean },
): Promise<DeviceAuth | null> {
  if (!TOKEN_RE.test(token)) return null;
  const row = await tables(db)
    .selectFrom('device_tokens')
    .select(['id', 'user_id', 'epoch', 'last_used_at', 'last_ip', currentEpoch.as('current_epoch')])
    .where('token_hash', '=', sha256(token))
    .where('revoked_at', 'is', null)
    .where(sql<Date>`COALESCE(last_used_at, created_at)`, '>', activeSince(opts.now))
    .executeTakeFirst();
  if (!row || row.epoch !== Number(row.current_epoch)) return null;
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
  return { id: row.id, userId: row.user_id, epoch: row.epoch };
}

/** The same checks by row id (the WebSocket re-check of an open socket). */
export async function checkDevice(db: Database, id: string, now: number): Promise<DeviceAuth | null> {
  const row = await tables(db)
    .selectFrom('device_tokens')
    .select(['id', 'user_id', 'epoch', currentEpoch.as('current_epoch')])
    .where('id', '=', id)
    .where('revoked_at', 'is', null)
    .where(sql<Date>`COALESCE(last_used_at, created_at)`, '>', activeSince(now))
    .executeTakeFirst();
  if (!row || row.epoch !== Number(row.current_epoch)) return null;
  return { id: row.id, userId: row.user_id, epoch: row.epoch };
}

export type DeviceRow = {
  id: string;
  name: string;
  platform: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  lastIp: string | null;
};

/** The user's devices that still sign in: not revoked, current epoch, used recently. Newest use first. */
export async function listActiveDevices(db: Database, userId: string, now: number): Promise<DeviceRow[]> {
  const rows = await tables(db)
    .selectFrom('device_tokens')
    .select(['id', 'name', 'platform', 'created_at', 'last_used_at', 'last_ip'])
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .where('epoch', '=', currentEpoch)
    .where(sql<Date>`COALESCE(last_used_at, created_at)`, '>', activeSince(now))
    .orderBy(sql`COALESCE(last_used_at, created_at)`, 'desc')
    .orderBy('id')
    .execute();
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    platform: r.platform,
    createdAt: new Date(r.created_at),
    lastUsedAt: r.last_used_at ? new Date(r.last_used_at) : null,
    lastIp: r.last_ip,
  }));
}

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
  },
): Promise<{ token: string; device: DeviceRow } | null> {
  const active = await listActiveDevices(db, input.userId, input.now);
  if (active.length >= DEVICE_MAX_ACTIVE) return null;
  const token = newDeviceToken();
  const at = new Date(input.now);
  const row = await tables(db)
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
  return {
    token,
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

/** The WebSocket hub's view of the device tokens (ws/hub.ts `devices`). `db` is read at each call. */
export function deviceVerifier(db: () => Database, now: () => number = Date.now) {
  return {
    verify: (token: string) => verifyDeviceToken(db(), token, { now: now() }),
    check: (id: string) => checkDevice(db(), id, now()),
  };
}

/**
 * Deletes the rows that can never sign in again and are older than the security log's retention: revoked
 * more than 90 days ago, or idle for more than 90 days (which also covers a device left behind by an epoch
 * bump once it is that old). main.ts runs it with the auth events pruning, every hour.
 */
export async function pruneDeviceTokens(db: Database, now: number = Date.now()): Promise<number> {
  const cutoff = new Date(now - DEVICE_IDLE_MS);
  const rows = await tables(db)
    .deleteFrom('device_tokens')
    .where((eb) =>
      eb.or([eb('revoked_at', '<', cutoff), eb(sql<Date>`COALESCE(last_used_at, created_at)`, '<', cutoff)]),
    )
    .returning('id')
    .execute();
  return rows.length;
}
