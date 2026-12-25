// Cookie sessions as the old backend's express-session set them (specs/api/auth.md#session):
// cookie `connect.sid` = `s:<id>.<HMAC-SHA256(id) base64 without padding>`, URL-encoded, 7 days rolling,
// no cookie until something is written to the session. Storage is behind SessionStore: PgSessionStore
// (pgSessionStore.ts) in the app, MemorySessionStore in the tests.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import type { ApiTokenAuth } from './auth/apiTokens.ts';

export const SESSION_COOKIE = 'connect.sid';
export const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * The other signed-in sessions of this browser (multi-session, specs/api/auth.md#browser-sessions): a list of
 * signed session ids in the `connect.sid` format, comma-separated, URL-encoded. `connect.sid` stays the one
 * session every request acts for.
 */
export const BUNDLE_COOKIE = 'plimail.sessions';
/** At most this many ids are read from the bundle cookie; the rest are ignored. */
export const BUNDLE_MAX_IDS = 10;

/** What a session may hold. Field names are the old backend's, see the table in specs/api/auth.md#session-data. */
export type SessionData = {
  userId?: string;
  username?: string;
  isAdmin?: boolean;
  locked?: boolean;
  /** Bumped by every unlock (absent = 0). A save made from an older generation never changes `locked`. */
  lockGen?: number;
  pendingUserId?: string;
  [key: string]: unknown;
};

export type StoredSession = { data: SessionData; expiresAt: Date };

/** A live session of a user as `listUser` returns it (auth.sessions). */
export type UserSession = { id: string; data: SessionData; createdAt: Date; expiresAt: Date };

/** `unlock`: this write may clear `locked` (only `auth.unlock`, through `Session.unlock()`). */
export type UpdateOptions = { unlock?: boolean };

/** Session persistence. `get` returns null for an unknown or expired id. */
export interface SessionStore {
  get(id: string): Promise<StoredSession | null>;
  /** Stores a new session under a fresh id. `data.userId` is what `destroyUser` matches on. */
  create(id: string, data: SessionData, expiresAt: Date): Promise<void>;
  /**
   * Rewrites an existing session. Never creates one: a session deleted meanwhile (logout, revocation by
   * `destroyUser`) stays deleted even when a request that loaded it before saves after. False then.
   * Never lowers `sessionEpoch` either (a request that loaded it before a password change in the same
   * session), and never clears a stored `locked: true` (a request that loaded it before `auth.lock`)
   * unless `opts.unlock` says this write is the unlock itself. The unlock bumps `lockGen`; a write whose
   * `lockGen` is not the stored one (loaded before that unlock) leaves `locked` as stored, so it cannot
   * re-lock the session either.
   */
  update(id: string, data: SessionData, expiresAt: Date, opts?: UpdateOptions): Promise<boolean>;
  /** Moves the expiry of an unchanged session (rolling cookie). */
  touch(id: string, expiresAt: Date): Promise<void>;
  /** True when it removed a row: of two requests ending the same id, only one gets true. */
  destroy(id: string): Promise<boolean>;
  /** Ends every session of a user except `exceptId`; returns the ids it removed, to close their sockets. */
  destroyUser(userId: string, exceptId?: string): Promise<string[]>;
  /** The unexpired sessions whose `data.userId` is this user. */
  listUser(userId: string): Promise<UserSession[]>;
  /** The ids of the unexpired sessions of these users that are not locked, by user (none: no entry). */
  unlockedIds(userIds: readonly string[]): Promise<Map<string, string[]>>;
}

export class MemorySessionStore implements SessionStore {
  readonly sessions = new Map<string, StoredSession>();
  private readonly created = new Map<string, Date>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  async get(id: string): Promise<StoredSession | null> {
    const s = this.sessions.get(id);
    if (!s) return null;
    if (s.expiresAt.getTime() <= this.now()) {
      this.sessions.delete(id);
      return null;
    }
    return { data: structuredClone(s.data), expiresAt: s.expiresAt };
  }

  async create(id: string, data: SessionData, expiresAt: Date): Promise<void> {
    this.sessions.set(id, { data: structuredClone(data), expiresAt });
    this.created.set(id, new Date(this.now()));
  }

  async update(id: string, data: SessionData, expiresAt: Date, opts: UpdateOptions = {}): Promise<boolean> {
    const stored = this.sessions.get(id);
    if (!stored) return false;
    const copy = structuredClone(data);
    // Never unlocks but on purpose, and never re-locks after an unlock it did not see, as PgSessionStore.
    const storedGen = stored.data.lockGen ?? 0;
    if (opts.unlock) {
      copy.lockGen = storedGen + 1;
    } else if ((copy.lockGen ?? 0) !== storedGen) {
      // Loaded before an unlock (or a newer generation): the stored lock state wins.
      if (storedGen > 0) copy.lockGen = storedGen;
      else delete copy.lockGen;
      if (stored.data.locked === undefined) delete copy.locked;
      else copy.locked = stored.data.locked;
    } else if (stored.data.locked === true) {
      copy.locked = true;
    }
    // Never lowers `sessionEpoch`, as PgSessionStore.
    const before = stored.data.sessionEpoch;
    if (
      typeof before === 'number' &&
      before > (typeof copy.sessionEpoch === 'number' ? copy.sessionEpoch : -1)
    ) {
      copy.sessionEpoch = before;
    }
    this.sessions.set(id, { data: copy, expiresAt });
    return true;
  }

  async touch(id: string, expiresAt: Date): Promise<void> {
    const s = this.sessions.get(id);
    if (s) s.expiresAt = expiresAt;
  }

  async destroy(id: string): Promise<boolean> {
    return this.sessions.delete(id);
  }

  async destroyUser(userId: string, exceptId?: string): Promise<string[]> {
    const removed: string[] = [];
    for (const [id, s] of this.sessions) {
      if (s.data.userId === userId && id !== exceptId) {
        this.sessions.delete(id);
        removed.push(id);
      }
    }
    return removed;
  }

  async listUser(userId: string): Promise<UserSession[]> {
    const out: UserSession[] = [];
    for (const [id, s] of this.sessions) {
      if (s.data.userId !== userId || s.expiresAt.getTime() <= this.now()) continue;
      const createdAt = this.created.get(id) ?? new Date(s.expiresAt.getTime() - SESSION_IDLE_MS);
      out.push({ id, data: structuredClone(s.data), createdAt, expiresAt: s.expiresAt });
    }
    return out;
  }

  async unlockedIds(userIds: readonly string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    for (const userId of userIds) {
      const ids = (await this.listUser(userId)).filter((s) => !s.data.locked).map((s) => s.id);
      if (ids.length > 0) out.set(userId, ids);
    }
    return out;
  }
}

// ── Cookie value ────────────────────────────────────────────────────────────

function sign(id: string, secret: string): string {
  return createHmac('sha256', secret).update(id).digest('base64').replace(/=+$/, '');
}

/** The cookie value before URL encoding: `s:<id>.<signature>`. */
export function signSessionId(id: string, secret: string): string {
  return `s:${id}.${sign(id, secret)}`;
}

/** Returns the session id of a raw (URL-decoded) cookie value, or null when it is unsigned or forged. */
export function unsignSessionId(value: string, secret: string): string | null {
  if (!value.startsWith('s:')) return null;
  const dot = value.lastIndexOf('.');
  if (dot < 3) return null;
  const id = value.slice(2, dot);
  const given = Buffer.from(value.slice(dot + 1));
  const expected = Buffer.from(sign(id, secret));
  return given.length === expected.length && timingSafeEqual(given, expected) ? id : null;
}

/** Reads one cookie from a `Cookie` header. The first occurrence wins, as in the `cookie` package. */
export function readCookie(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue;
    let v = part.slice(eq + 1).trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  }
  return null;
}

/** The verified session ids of the bundle cookie, in order, without duplicates; forged entries are skipped. */
export function bundleIdsFromCookieHeader(header: string | null | undefined, secret: string): string[] {
  const raw = readCookie(header, BUNDLE_COOKIE);
  if (!raw) return [];
  const ids: string[] = [];
  for (const part of raw.split(',').slice(0, BUNDLE_MAX_IDS)) {
    const id = unsignSessionId(part.trim(), secret);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Session id carried by a `Cookie` header, verified against the secret. */
export function sessionIdFromCookieHeader(header: string | null | undefined, secret: string): string | null {
  const raw = readCookie(header, SESSION_COOKIE);
  return raw === null ? null : unsignSessionId(raw, secret);
}

function newSessionId(): string {
  return randomBytes(24).toString('base64url');
}

// ── Per-request session ─────────────────────────────────────────────────────

/** The session of one request. Routes read and write `data`; the middleware saves it after the handler. */
export class Session {
  /** Null until the session is first saved. */
  id: string | null;
  data: SessionData;
  /** Ids to delete from the store when the request ends (regenerate, destroy). */
  readonly dropped: string[] = [];
  destroyed = false;
  /**
   * Set by `signOut()`: the user asked to end this sign-in (auth.logout, or the PIN failure that signs out),
   * as opposed to a guard that ends a session already dead by its epoch. A device token is revoked on it.
   */
  signedOut = false;
  /** Set by `unlock()`: the save may clear a `locked` the store holds. */
  unlocking = false;
  /** Run once the session is saved (or deleted) in the store, e.g. closing sockets after a lock. */
  readonly afterSave: Array<() => void> = [];
  /**
   * Ids in this browser's bundle cookie: another signed-in user of the same browser. A sign-in over one of
   * them (`regenerate`) or a switch away from it leaves it in the store; only a logout ends it.
   */
  private readonly retainedIds: Set<string>;
  /**
   * Set when a device token (`Authorization: Bearer`, auth/bearer.ts) authenticated the request: the device's
   * id. Such a session is never stored and sends no cookie; `id` is then `device:<deviceId>`.
   */
  deviceId: string | null = null;
  /** With `deviceId`: SHA-256 of the token of this request, which may be one the device replaced. */
  deviceTokenHash: string | null = null;
  /**
   * Set when a personal API token (`Authorization: Bearer plm_...`, auth/bearer.ts) authenticated the request.
   * Such a session is never stored and sends no cookie; `id` is then `api-token:<id>`. Only the routes of
   * auth/apiTokenAllowlist.ts answer it.
   */
  apiToken: ApiTokenAuth | null = null;
  private loaded: string;
  private existed: boolean;

  constructor(id: string | null, data: SessionData, retained: ReadonlySet<string> = new Set()) {
    this.id = id;
    this.data = data;
    this.existed = id !== null;
    this.loaded = JSON.stringify(data);
    this.retainedIds = new Set(retained);
  }

  get retained(): ReadonlySet<string> {
    return this.retainedIds;
  }

  /** Keeps `id` in the store when this request moves away from it (it goes into the bundle cookie). */
  retain(id: string): void {
    this.retainedIds.add(id);
  }

  get userId(): string | undefined {
    return this.data.userId;
  }

  /** New id and empty data, as express-session's regenerate. Call before storing `userId` at sign-in. */
  regenerate(): void {
    this.release();
    this.id = null;
    this.data = {};
    this.destroyed = false;
  }

  /**
   * Makes another stored session the one of this request (multi-session switch): the response sends its
   * cookie. The current one is dropped unless the bundle retains it.
   */
  adopt(id: string, data: SessionData): void {
    if (id !== this.id) this.release();
    this.id = id;
    this.data = data;
    this.existed = true;
    this.loaded = JSON.stringify(data);
    this.destroyed = false;
    this.unlocking = false;
    this.deviceId = null;
  }

  /** Leaves the current session without ending it (it stays in the store, for the bundle); no cookie for it. */
  detach(): void {
    this.id = null;
    this.data = {};
    this.destroyed = true;
  }

  private release(): void {
    if (this.id && !this.retainedIds.has(this.id)) this.dropped.push(this.id);
  }

  /**
   * Clears the screen lock. The only way to: a plain `data.locked = false` is not saved over a stored
   * `locked: true`, so a request that loaded the session before `auth.lock` cannot unlock it.
   */
  unlock(): void {
    this.data.locked = false;
    this.unlocking = true;
  }

  /** Ends the session. No cookie is sent for it; the route clears the cookie itself if it wants to. */
  destroy(): void {
    if (this.id) this.dropped.push(this.id);
    this.id = null;
    this.data = {};
    this.destroyed = true;
  }

  /** Ends the session because the user signs out: `destroy()`, and the device token too (auth/bearer.ts). */
  signOut(): void {
    this.destroy();
    this.signedOut = true;
  }

  /** True when the session must be written (new data, or changed data). */
  get dirty(): boolean {
    return JSON.stringify(this.data) !== this.loaded || (!this.existed && this.id === null);
  }

  /** True when there is something to keep: an existing session, or a new one with data in it. */
  get shouldPersist(): boolean {
    if (this.destroyed) return false;
    if (this.id !== null) return true;
    return Object.keys(this.data).length > 0;
  }
}

export type SessionOptions = {
  store: SessionStore;
  secret: string;
  /**
   * Whether the browser is on HTTPS; decides the `Secure` attribute. Null when nothing tells: a new session gets its
   * cookie without it, a session the browser holds already keeps the cookie it has.
   */
  isSecure: (c: Context) => boolean | null;
  now?: () => number;
  /** Restores of a backup (they end every session): a request that met one sends no cookie for a session now gone. */
  replacing?: SessionsReplacing;
};

/** Told by the restore of a backup when it starts to replace the sessions, and when it has. */
export class SessionsReplacing {
  /** Odd while a restore runs. */
  private turns = 0;

  async during<T>(work: () => Promise<T>): Promise<T> {
    this.turns += 1;
    try {
      return await work();
    } finally {
      this.turns += 1;
    }
  }

  /** A restore is writing: it holds the tables, and what waits for them may hold every connection. */
  get running(): boolean {
    return this.turns % 2 === 1;
  }

  /** Called as a request starts: whether a restore ran at any moment since. */
  watch(): () => boolean {
    const then = this.turns;
    return () => this.turns !== then || then % 2 === 1;
  }
}

export function serializeSessionCookie(id: string, secret: string, secure: boolean, now: number): string {
  const expires = new Date(now + SESSION_IDLE_MS);
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(signSessionId(id, secret))}`,
    'Path=/',
    `Expires=${expires.toUTCString()}`,
    'HttpOnly',
    ...(secure ? ['Secure'] : []),
    'SameSite=Lax',
  ].join('; ');
}

/** A `Set-Cookie` value that removes the session cookie (logout). */
export function clearSessionCookie(secure: boolean): string {
  return [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    ...(secure ? ['Secure'] : []),
    'SameSite=Lax',
  ].join('; ');
}

/** A `Set-Cookie` value for the bundle cookie; an empty list removes it. Same attributes as `connect.sid`. */
export function serializeBundleCookie(
  ids: readonly string[],
  secret: string,
  secure: boolean,
  now: number,
): string {
  const value = ids.map((id) => signSessionId(id, secret)).join(',');
  return [
    `${BUNDLE_COOKIE}=${ids.length ? encodeURIComponent(value) : ''}`,
    'Path=/',
    `Expires=${ids.length ? new Date(now + SESSION_IDLE_MS).toUTCString() : 'Thu, 01 Jan 1970 00:00:00 GMT'}`,
    'HttpOnly',
    ...(secure ? ['Secure'] : []),
    'SameSite=Lax',
  ].join('; ');
}

/** Loads the session before the handler, saves it after, and sends the rolling cookie. */
export function sessionMiddleware(
  opts: SessionOptions,
): MiddlewareHandler<{ Variables: { session: Session } }> {
  const now = opts.now ?? Date.now;
  return async (c, next) => {
    const metRestore = opts.replacing?.watch();
    const cookie = c.req.header('cookie');
    const id = sessionIdFromCookieHeader(cookie, opts.secret);
    const stored = id ? await opts.store.get(id) : null;
    const retained = new Set(bundleIdsFromCookieHeader(cookie, opts.secret));
    const session = stored && id ? new Session(id, stored.data, retained) : new Session(null, {}, retained);
    c.set('session', session);
    await next();

    try {
      await persist(c, session, metRestore);
    } finally {
      for (const hook of session.afterSave) hook();
    }
  };

  async function persist(c: Context, session: Session, metRestore?: () => boolean): Promise<void> {
    for (const old of session.dropped) await opts.store.destroy(old);
    if (!session.shouldPersist) return;
    const t = now();
    const expiresAt = new Date(t + SESSION_IDLE_MS);
    const secure = opts.isSecure(c);
    const held = session.id !== null;
    if (session.id === null) {
      session.id = newSessionId();
      await opts.store.create(session.id, session.data, expiresAt);
    } else if (session.dirty) {
      // Only an update: the session may have been revoked while this request ran. Then it stays gone
      // and no cookie goes out for it.
      if (!(await opts.store.update(session.id, session.data, expiresAt, { unlock: session.unlocking })))
        return;
    } else {
      await opts.store.touch(session.id, expiresAt);
      // It would take the place of the new session the restore has just given this browser.
      if (metRestore?.() && !(await opts.store.get(session.id))) return;
    }
    if (secure === null && held) return;
    c.res.headers.append('Set-Cookie', serializeSessionCookie(session.id, opts.secret, secure === true, t));
  }
}
