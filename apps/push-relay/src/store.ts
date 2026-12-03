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
        last_seen_at INTEGER NOT NULL DEFAULT 0,
        UNIQUE (platform, device_token, server_key)
      );
    `);
    // A file from before last_seen_at counts its devices as seen when they registered.
    const columns = this.db.prepare('PRAGMA table_info(registrations)').all() as { name: string }[];
    if (!columns.some((c) => c.name === 'last_seen_at')) {
      this.db.exec(`
        ALTER TABLE registrations ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0;
        UPDATE registrations SET last_seen_at = created_at;
      `);
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS registrations_last_seen ON registrations (last_seen_at)');
  }

  /**
   * Idempotent: the same device registering the same instance key again gets the same endpoint back, and
   * counts as seen. A new device is refused (null) once the relay holds `max` registrations.
   */
  register(
    input: Omit<Registration, 'token'>,
    nowMs: number,
    max = Number.POSITIVE_INFINITY,
  ): Registration | null {
    const existing = this.db
      .prepare('SELECT * FROM registrations WHERE platform = ? AND device_token = ? AND server_key = ?')
      .get(input.platform, input.deviceToken, input.serverKey) as Row | undefined;
    if (existing) {
      this.db
        .prepare('UPDATE registrations SET sandbox = ?, last_seen_at = ? WHERE token = ?')
        .run(input.sandbox ? 1 : 0, nowMs, existing.token);
      return { ...toRegistration(existing), sandbox: input.sandbox };
    }
    if (this.count() >= max) return null;
    const token = randomBytes(24).toString('base64url');
    this.db
      .prepare(
        'INSERT INTO registrations (token, platform, device_token, server_key, sandbox, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(token, input.platform, input.deviceToken, input.serverKey, input.sandbox ? 1 : 0, nowMs, nowMs);
    return { token, ...input };
  }

  count(): number {
    return Number((this.db.prepare('SELECT COUNT(*) AS n FROM registrations').get() as { n: number }).n);
  }

  /** Marks a delivery. At most one write per endpoint per hour, so a busy endpoint does not write on every push. */
  touch(token: string, nowMs: number): void {
    this.db
      .prepare('UPDATE registrations SET last_seen_at = ? WHERE token = ? AND last_seen_at < ?')
      .run(nowMs, token, nowMs - 3_600_000);
  }

  /** Deletes the registrations neither registered again nor delivered to since `cutoffMs`; returns how many. */
  expireInactive(cutoffMs: number): number {
    return Number(this.db.prepare('DELETE FROM registrations WHERE last_seen_at < ?').run(cutoffMs).changes);
  }

  get(token: string): Registration | null {
    const row = this.db.prepare('SELECT * FROM registrations WHERE token = ?').get(token) as Row | undefined;
    return row ? toRegistration(row) : null;
  }

  delete(token: string): boolean {
    return Number(this.db.prepare('DELETE FROM registrations WHERE token = ?').run(token).changes) > 0;
  }

  close(): void {
    this.db.close();
  }
}
