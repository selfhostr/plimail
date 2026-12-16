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
/** Registrations the relay holds in all: past it a new one is refused (503) until old ones expire. */
export const DEFAULT_MAX_REGISTRATIONS = 1_000_000;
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
    `);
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

  /** Deletes the registrations unused for `ttlMs`; returns how many. */
  deleteExpired(nowMs: number, ttlMs: number): number {
    const cutoff = nowMs - ttlMs;
    const n = Number(
      this.db.prepare(`DELETE FROM registrations AS r WHERE ${RegistrationStore.USED_AT} < ?`).run(cutoff)
        .changes,
    );
    this.db.exec('DELETE FROM registration_activity WHERE token NOT IN (SELECT token FROM registrations)');
    return n;
  }

  count(): number {
    return Number((this.db.prepare('SELECT count(*) AS n FROM registrations').get() as { n: number }).n);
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
    this.touch(token, nowMs);
    return { token, ...input };
  }

  get(token: string): Registration | null {
    const row = this.db.prepare('SELECT * FROM registrations WHERE token = ?').get(token) as Row | undefined;
    return row ? toRegistration(row) : null;
  }

  delete(token: string): boolean {
    this.db.prepare('DELETE FROM registration_activity WHERE token = ?').run(token);
    return Number(this.db.prepare('DELETE FROM registrations WHERE token = ?').run(token).changes) > 0;
  }

  close(): void {
    this.db.close();
  }
}
