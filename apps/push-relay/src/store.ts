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
        UNIQUE (platform, device_token, server_key)
      );
    `);
  }

  /** Idempotent: the same device registering the same instance key again gets the same endpoint back. */
  register(input: Omit<Registration, 'token'>, nowMs: number): Registration {
    const existing = this.db
      .prepare('SELECT * FROM registrations WHERE platform = ? AND device_token = ? AND server_key = ?')
      .get(input.platform, input.deviceToken, input.serverKey) as Row | undefined;
    if (existing) {
      if ((existing.sandbox === 1) !== input.sandbox) {
        this.db
          .prepare('UPDATE registrations SET sandbox = ? WHERE token = ?')
          .run(input.sandbox ? 1 : 0, existing.token);
      }
      return { ...toRegistration(existing), sandbox: input.sandbox };
    }
    const token = randomBytes(24).toString('base64url');
    this.db
      .prepare(
        'INSERT INTO registrations (token, platform, device_token, server_key, sandbox, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(token, input.platform, input.deviceToken, input.serverKey, input.sandbox ? 1 : 0, nowMs);
    return { token, ...input };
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
