import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export type Platform = 'apns' | 'fcm';

/** Everything the relay knows about a device: no user, no instance, no mail. */
export type Registration = {
  token: string;
  platform: Platform;
  deviceToken: string;
  /** The instance's VAPID public key (base64url), which every push to this endpoint must be signed with. */
  serverKey: string;
  /** APNs only: deliver through the sandbox gateway (development builds). */
  sandbox: boolean;
};

/**
 * How long a registration lives without use (a push delivered to it, or the app registering again): FCM
 * itself treats a token unused for 270 days as stale. An instance that still holds the endpoint then gets
 * 404 and drops the install.
 */
export const DEFAULT_REGISTRATION_TTL_MS = 270 * 86_400_000;
/**
 * The same for a registration that never got a push and whose server key no allowed instance has ever pushed with:
 * nothing has ever reached it. Anyone may register any string, so these are what a flood leaves behind. Not shorter:
 * an app that is registered does not register again by itself, so a quiet new instance would lose its phones.
 */
export const UNKNOWN_KEY_TTL_MS = 60 * 86_400_000;
/** Registrations the relay holds in all: past it `makeRoom`, and with no room to make a new one is refused (503). */
export const DEFAULT_MAX_REGISTRATIONS = 1_000_000;
/** The part of the total that `makeRoom` frees at once, and past which one server key counts as a flood. */
const ROOM_SHARE = 0.01;
/** Instances one device may be registered with; a new one past it drops the device's least recently used. */
export const MAX_REGISTRATIONS_PER_DEVICE = 32;
/** Last use is written at most this often per registration: not one write per push. */
const TOUCH_EVERY_MS = 86_400_000;

type Row = { token: string; platform: Platform; device_token: string; server_key: string; sandbox: number };

const toRegistration = (r: Row): Registration => ({
  token: r.token,
  platform: r.platform,
  deviceToken: r.device_token,
  serverKey: r.server_key,
  sandbox: r.sandbox === 1,
});

/**
 * SQLite through `node:sqlite` (built into Node 22): one file, no server, no dependency. The relay holds
 * a few hundred bytes per device and does one indexed read per push, which a single small VPS serves
 * from one file without a database service to run, back up and upgrade next to it.
 */
export class RegistrationStore {
  private readonly db: DatabaseSync;
  /** Rows of `registrations`, counted once: a count(*) per registration would read the whole table. */
  private total: number;
  /** The keys of `instance_keys` already written by this process. */
  private readonly knownKeys = new Set<string>();

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS registrations (
        token        TEXT PRIMARY KEY,
        platform     TEXT NOT NULL CHECK (platform IN ('apns', 'fcm')),
        device_token TEXT NOT NULL,
        server_key   TEXT NOT NULL,
        sandbox      INTEGER NOT NULL DEFAULT 0,
        created_at   INTEGER NOT NULL,
        UNIQUE (platform, device_token, server_key)
      );
      -- Last use of each registration, for the TTL. A table of its own: the first one is never altered.
      -- No row yet (a registration made before it existed) counts as last used at created_at.
      CREATE TABLE IF NOT EXISTS registration_activity (
        token   TEXT PRIMARY KEY,
        used_at INTEGER NOT NULL
      );
      -- Registrations no push was ever delivered to. One without a row here is trusted: it got a push, or a
      -- version without this table made it. That version opens the file as before and leaves these tables alone.
      CREATE TABLE IF NOT EXISTS registration_unproven (
        token TEXT PRIMARY KEY,
        since INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS registration_unproven_since ON registration_unproven (since);
      -- Server keys an allowed instance has pushed with.
      CREATE TABLE IF NOT EXISTS instance_keys (
        server_key TEXT PRIMARY KEY,
        seen_at    INTEGER NOT NULL
      );
    `);
    this.total = this.countRows();
  }

  /** When the registration was last used: its activity row, else its creation. */
  private static readonly USED_AT =
    'COALESCE((SELECT used_at FROM registration_activity a WHERE a.token = r.token), r.created_at)';

  /** Records a use (a push delivered, a registration again), at most once a day per registration. */
  touch(token: string, nowMs: number): void {
    this.db
      .prepare(
        `INSERT INTO registration_activity (token, used_at) VALUES (?, ?)
         ON CONFLICT (token) DO UPDATE SET used_at = excluded.used_at WHERE used_at < excluded.used_at - ?`,
      )
      .run(token, nowMs, TOUCH_EVERY_MS);
  }

  /** A push reached the device: a use, and the proof that the registration is real. */
  delivered(token: string, nowMs: number): void {
    this.touch(token, nowMs);
    this.db.prepare('DELETE FROM registration_unproven WHERE token = ?').run(token);
  }

  /** An allowed instance signed a push with this key. */
  sawInstanceKey(serverKey: string, nowMs: number): void {
    if (this.knownKeys.has(serverKey)) return;
    this.db
      .prepare('INSERT INTO instance_keys (server_key, seen_at) VALUES (?, ?) ON CONFLICT DO NOTHING')
      .run(serverKey, nowMs);
    this.knownKeys.add(serverKey);
  }

  /**
   * Deletes the registrations unused for `ttlMs`, or for `unknownTtlMs` when none was delivered to them and no
   * allowed instance uses their server key; returns how many.
   */
  deleteExpired(nowMs: number, ttlMs: number, unknownTtlMs: number = UNKNOWN_KEY_TTL_MS): number {
    const n = Number(
      this.db
        .prepare(
          `DELETE FROM registrations AS r WHERE ${RegistrationStore.USED_AT} < ?
             OR (${RegistrationStore.USED_AT} < ?
               AND r.token IN (SELECT token FROM registration_unproven)
               AND r.server_key NOT IN (SELECT server_key FROM instance_keys))`,
        )
        .run(nowMs - ttlMs, nowMs - unknownTtlMs).changes,
    );
    this.total -= n;
    this.db.exec('DELETE FROM registration_activity WHERE token NOT IN (SELECT token FROM registrations)');
    this.db.exec('DELETE FROM registration_unproven WHERE token NOT IN (SELECT token FROM registrations)');
    return n;
  }

  /**
   * Frees places in a full relay, and returns how many. First the oldest registrations nothing can reach: never
   * delivered to, of a server key no allowed instance uses. With none left, the oldest undelivered ones of the server
   * key that has the most of them, when it has so many that it is a flood: the other instances' phones are not
   * touched. A registration that got a push never goes.
   */
  makeRoom(maxTotal: number = DEFAULT_MAX_REGISTRATIONS): number {
    const batch = Math.max(1, Math.floor(maxTotal * ROOM_SHARE));
    // CROSS JOIN keeps SQLite on the index by age, so it stops at the first `batch` rows.
    let rows = this.db
      .prepare(
        `SELECT u.token FROM registration_unproven AS u CROSS JOIN registrations AS r ON r.token = u.token
         WHERE r.server_key NOT IN (SELECT server_key FROM instance_keys) ORDER BY u.since LIMIT ?`,
      )
      .all(batch) as Array<{ token: string }>;
    if (rows.length === 0) {
      const most = this.db
        .prepare(
          `SELECT r.server_key AS key, count(*) AS n FROM registration_unproven AS u
           JOIN registrations AS r ON r.token = u.token GROUP BY r.server_key ORDER BY n DESC LIMIT 1`,
        )
        .get() as { key: string; n: number } | undefined;
      if (!most || Number(most.n) <= maxTotal * ROOM_SHARE) return 0;
      rows = this.db
        .prepare(
          `SELECT u.token FROM registration_unproven AS u CROSS JOIN registrations AS r ON r.token = u.token
           WHERE r.server_key = ? ORDER BY u.since LIMIT ?`,
        )
        .all(most.key, batch) as Array<{ token: string }>;
    }
    this.db.exec('BEGIN');
    try {
      for (const table of ['registration_activity', 'registration_unproven', 'registrations']) {
        const drop = this.db.prepare(`DELETE FROM ${table} WHERE token = ?`);
        for (const r of rows) drop.run(r.token);
      }
      this.db.exec('COMMIT');
      this.total -= rows.length;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return rows.length;
  }

  private countRows(): number {
    return Number((this.db.prepare('SELECT count(*) AS n FROM registrations').get() as { n: number }).n);
  }

  count(): number {
    return this.total;
  }

  /** Whether this device is registered with this server key already. */
  has(input: Pick<Registration, 'platform' | 'deviceToken' | 'serverKey'>): boolean {
    return !!this.db
      .prepare('SELECT 1 FROM registrations WHERE platform = ? AND device_token = ? AND server_key = ?')
      .get(input.platform, input.deviceToken, input.serverKey);
  }

  /**
   * Idempotent: the same device registering the same instance key again gets the same endpoint back (and
   * its TTL restarts). A new registration past MAX_REGISTRATIONS_PER_DEVICE drops that device's least
   * recently used ones; past `maxTotal` in all it is refused: null.
   */
  register(
    input: Omit<Registration, 'token'>,
    nowMs: number,
    maxTotal: number = DEFAULT_MAX_REGISTRATIONS,
  ): Registration | null {
    const existing = this.db
      .prepare('SELECT * FROM registrations WHERE platform = ? AND device_token = ? AND server_key = ?')
      .get(input.platform, input.deviceToken, input.serverKey) as Row | undefined;
    if (existing) {
      if ((existing.sandbox === 1) !== input.sandbox) {
        this.db
          .prepare('UPDATE registrations SET sandbox = ? WHERE token = ?')
          .run(input.sandbox ? 1 : 0, existing.token);
      }
      this.touch(existing.token, nowMs);
      // The app is alive: it goes to the back of the queue of `makeRoom`.
      this.db
        .prepare('UPDATE registration_unproven SET since = ? WHERE token = ? AND since < ?')
        .run(nowMs, existing.token, nowMs - TOUCH_EVERY_MS);
      return { ...toRegistration(existing), sandbox: input.sandbox };
    }
    const same = this.db
      .prepare(
        `SELECT token FROM registrations AS r WHERE platform = ? AND device_token = ?
         ORDER BY ${RegistrationStore.USED_AT} ASC, created_at ASC`,
      )
      .all(input.platform, input.deviceToken) as Array<{ token: string }>;
    const dropped = same.slice(0, Math.max(0, same.length - MAX_REGISTRATIONS_PER_DEVICE + 1));
    for (const r of dropped) this.delete(r.token);
    if (this.count() >= maxTotal) return null;
    const token = randomBytes(24).toString('base64url');
    this.db
      .prepare(
        'INSERT INTO registrations (token, platform, device_token, server_key, sandbox, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(token, input.platform, input.deviceToken, input.serverKey, input.sandbox ? 1 : 0, nowMs);
    this.total++;
    this.touch(token, nowMs);
    this.db.prepare('INSERT INTO registration_unproven (token, since) VALUES (?, ?)').run(token, nowMs);
    return { token, ...input };
  }

  get(token: string): Registration | null {
    const row = this.db.prepare('SELECT * FROM registrations WHERE token = ?').get(token) as Row | undefined;
    return row ? toRegistration(row) : null;
  }

  delete(token: string): boolean {
    this.db.prepare('DELETE FROM registration_activity WHERE token = ?').run(token);
    this.db.prepare('DELETE FROM registration_unproven WHERE token = ?').run(token);
    const n = Number(this.db.prepare('DELETE FROM registrations WHERE token = ?').run(token).changes);
    this.total -= n;
    return n > 0;
  }

  close(): void {
    this.db.close();
  }
}
