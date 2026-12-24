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
/** Past this part of the total, the undelivered registrations of one server key count as a flood. */
const FLOOD_SHARE = 0.01;
/** Rows deleted at most in one go: the relay is one thread, and pushes wait meanwhile. */
export const CHUNK = 50;
/** Past this, what happened since the last trace of this version is unknown: another may have served without noting. */
const AWAY_MS = 86_400_000;
/** Rows read again at most in one step of `catchUp`. */
const CATCH_UP_ROWS = 500;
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
  /** No use counts as older than this: before it, another version may have served phones without noting it. */
  private readonly freshFrom: number;
  /** Where `catchUp` is: the table (0 to 2, 3 when done) and the last row read. */
  private catching = { table: 0, last: 0 };
  /** Where `makeRoom` is: nothing of an unknown key before `since`, and how much of the flooding key may still go. */
  private room: { since: number; flood: { key: string; left: number } | null } = { since: 0, flood: null };

  constructor(path: string, nowMs: number = Date.now()) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      -- 16 MB: tokens are random, so each row deleted touches other pages.
      PRAGMA cache_size = -16384;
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
      CREATE TABLE IF NOT EXISTS registration_activity (
        token   TEXT PRIMARY KEY,
        used_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS registration_activity_used ON registration_activity (used_at);
      -- Registrations no push was ever delivered to. One without a row here is trusted: it got a push, or a
      -- version without this table made it. That version opens the file as before and leaves these tables alone.
      CREATE TABLE IF NOT EXISTS registration_unproven (
        token      TEXT PRIMARY KEY,
        server_key TEXT NOT NULL,
        since      INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS registration_unproven_since ON registration_unproven (since, server_key);
      CREATE INDEX IF NOT EXISTS registration_unproven_key ON registration_unproven (server_key, since);
      -- Server keys an allowed instance has pushed with.
      CREATE TABLE IF NOT EXISTS instance_keys (
        server_key TEXT PRIMARY KEY,
        seen_at    INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS relay_state (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        alive_at   INTEGER NOT NULL,
        fresh_from INTEGER NOT NULL
      );
    `);
    const state = this.db.prepare('SELECT alive_at, fresh_from FROM relay_state').get() as
      | { alive_at: number; fresh_from: number }
      | undefined;
    this.freshFrom = state && nowMs - state.alive_at <= AWAY_MS ? state.fresh_from : nowMs;
    this.db
      .prepare('INSERT OR REPLACE INTO relay_state (id, alive_at, fresh_from) VALUES (1, ?, ?)')
      .run(nowMs, this.freshFrom);
    this.total = Number(
      (this.db.prepare('SELECT count(*) AS n FROM registrations').get() as { n: number }).n,
    );
  }

  /**
   * One step of catching up with what another version may have done meanwhile: registrations written without a use
   * (they count as used now, so that their whole TTL is ahead of them), others deleted without their traces. False
   * when done. Nothing depends on it before: without a date of use a registration does not expire, and without a row
   * in `registration_unproven` it does not give way.
   */
  catchUp(nowMs: number): boolean {
    const { table, last } = this.catching;
    const name = ['registrations', 'registration_activity', 'registration_unproven'][table];
    if (!name) return false;
    const { to } = this.db
      .prepare(
        `SELECT max(id) AS "to" FROM (SELECT rowid AS id FROM ${name} WHERE rowid > ? ORDER BY rowid LIMIT ?)`,
      )
      .get(last, CATCH_UP_ROWS) as { to: number | null };
    if (to === null) {
      this.catching = { table: table + 1, last: 0 };
      return true;
    }
    if (table === 0)
      this.db
        .prepare(
          `INSERT OR IGNORE INTO registration_activity (token, used_at)
           SELECT token, ? FROM registrations WHERE rowid > ? AND rowid <= ?`,
        )
        .run(nowMs, last, to);
    else
      this.db
        .prepare(
          `DELETE FROM ${name} WHERE rowid > ? AND rowid <= ? AND token NOT IN (SELECT token FROM registrations)`,
        )
        .run(last, to);
    this.catching = { table, last: to };
    return true;
  }

  /** Notes that this version serves the file. */
  noteAlive(nowMs: number): void {
    this.db.prepare('UPDATE relay_state SET alive_at = ?').run(nowMs);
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
   * Deletes at most CHUNK registrations unused for `ttlMs`, or for `unknownTtlMs` when none was delivered to them and
   * no allowed instance uses their server key; returns how many. To be called again until it returns 0. Never sooner
   * than that after `freshFrom`.
   */
  expire(nowMs: number, ttlMs: number, unknownTtlMs: number = UNKNOWN_KEY_TTL_MS): number {
    let rows: Array<{ token: string }> = [];
    if (this.freshFrom <= nowMs - ttlMs)
      rows = this.db
        .prepare('SELECT token FROM registration_activity WHERE used_at < ? ORDER BY used_at LIMIT ?')
        .all(nowMs - ttlMs, CHUNK) as Array<{ token: string }>;
    if (rows.length === 0 && this.freshFrom <= nowMs - unknownTtlMs) {
      rows = this.db
        .prepare(
          `SELECT u.token FROM registration_unproven AS u WHERE u.since < ?1
             AND u.server_key NOT IN (SELECT server_key FROM instance_keys)
             AND EXISTS (SELECT 1 FROM registration_activity AS a WHERE a.token = u.token AND a.used_at < ?1)
           ORDER BY u.since LIMIT ?2`,
        )
        .all(nowMs - unknownTtlMs, CHUNK) as Array<{ token: string }>;
    }
    // Now and then `makeRoom` starts over: the clock may have been set back.
    if (rows.length === 0) this.room = { since: 0, flood: null };
    return this.deleteAll(rows);
  }

  /**
   * Frees a few places in a full relay (at most CHUNK), and returns how many. First the oldest registrations nothing
   * can reach: never delivered to, of a server key no allowed instance uses. With none left, the oldest undelivered
   * ones of the server key that has the most of them, when it has so many that it is a flood: the other instances'
   * phones are not touched. A registration that got a push never goes.
   */
  makeRoom(maxTotal: number = DEFAULT_MAX_REGISTRATIONS): number {
    // Traces without a registration (another version) free nothing: on to the next ones.
    for (let i = 0; i < 10; i++) {
      const freed = this.makeSomeRoom(maxTotal);
      if (freed !== 0) return freed ?? 0;
    }
    return 0;
  }

  /** One try of `makeRoom`; null when nothing can give way. */
  private makeSomeRoom(maxTotal: number): number | null {
    const share = Math.floor(maxTotal * FLOOD_SHARE);
    const chunk = Math.min(CHUNK, Math.max(1, share));
    const unknown = this.db
      .prepare(
        `SELECT token, since FROM registration_unproven
         WHERE since >= ? AND server_key NOT IN (SELECT server_key FROM instance_keys) ORDER BY since LIMIT ?`,
      )
      .all(this.room.since, chunk) as Array<{ token: string; since: number }>;
    if (unknown[0]) {
      this.room.since = unknown[0].since;
      return this.deleteAll(unknown);
    }
    // A known key stays known and new registrations are newer: what was read now need not be read again.
    const last = this.db.prepare('SELECT max(since) AS since FROM registration_unproven').get() as {
      since: number | null;
    };
    this.room.since = last.since ?? this.room.since;

    if (!this.room.flood) {
      const most = this.db
        .prepare(
          `SELECT server_key AS key, count(*) AS n FROM registration_unproven
           GROUP BY server_key ORDER BY n DESC LIMIT 1`,
        )
        .get() as { key: string; n: number } | undefined;
      if (!most || most.n <= share) return null;
      this.room.flood = { key: most.key, left: Math.min(most.n - share, Math.max(1, share)) };
    }
    const { key, left } = this.room.flood;
    const freed = this.deleteAll(
      this.db
        .prepare('SELECT token FROM registration_unproven WHERE server_key = ? ORDER BY since LIMIT ?')
        .all(key, Math.min(chunk, left)) as Array<{ token: string }>,
    );
    this.room.flood = freed > 0 && left > freed ? { key, left: left - freed } : null;
    return freed;
  }

  private deleteAll(rows: Array<{ token: string }>): number {
    if (rows.length === 0) return 0;
    this.db.exec('BEGIN');
    try {
      let n = 0;
      for (const table of ['registration_activity', 'registration_unproven', 'registrations']) {
        const drop = this.db.prepare(`DELETE FROM ${table} WHERE token = ?`);
        n = 0;
        for (const r of rows) n += Number(drop.run(r.token).changes);
      }
      this.db.exec('COMMIT');
      this.total -= n;
      return n;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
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
        .prepare('UPDATE registration_unproven SET since = max(since, ?) WHERE token = ?')
        .run(nowMs, existing.token);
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
    this.db
      .prepare('INSERT INTO registration_unproven (token, server_key, since) VALUES (?, ?, ?)')
      .run(token, input.serverKey, nowMs);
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

  close(nowMs: number = Date.now()): void {
    try {
      this.noteAlive(nowMs);
    } catch {
      // Only the date of the next start is lost.
    }
    this.db.close();
  }
}
