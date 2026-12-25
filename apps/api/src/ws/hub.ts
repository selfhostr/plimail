// The `/ws` hub (specs/ws.md, INV-22): authenticates the upgrade with the session cookie, pushes
// per-user events, answers pings, and closes the sockets of a session that ends or locks.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  type EngineEvent,
  WS_ACTIVITY_WINDOW_MS,
  WS_MAX_CLIENT_FRAME_BYTES,
  WsActivity,
  WsCloseCode,
  WsCloseReason,
  type WsServerEvent,
  WsTyping,
} from '@plimail/contract';
import type { EventBus, Logger } from '@plimail/core';
import { type WebSocket, WebSocketServer } from 'ws';
import { sessionEpochOf } from '../auth/sessionEpoch.ts';
import type { UserDirectory } from '../env.ts';
import {
  readCookie,
  SESSION_COOKIE,
  type SessionData,
  type SessionStore,
  sessionIdFromCookieHeader,
} from '../session.ts';
import { engineEventToWs, type FolderCountsCoalescer } from './mapEvent.ts';

export type EventMapper = (
  userId: string,
  event: EngineEvent,
) => WsServerEvent | null | Promise<WsServerEvent | null>;

export type WsHubOptions = {
  sessions: SessionStore;
  sessionSecret: string;
  /** `APP_URL`; browser upgrades from another origin are refused. */
  appUrl: string | null;
  production: boolean;
  log: Logger;
  /** Turns an engine event into the frame the frontend expects. Default: engineEventToWs. */
  mapEvent?: EventMapper;
  /** Called once a socket is authenticated: (re)start the user's accounts. Errors are logged only. */
  onConnect?: (userId: string) => Promise<void>;
  /** Delay that coalesces `folder_counts` per user and account (specs/ws.md G3). */
  folderCountsDelayMs?: number;
  /**
   * The user rows, to refuse a session revoked by a password change or reset (auth/sessionEpoch.ts).
   * Without it only the session row is checked.
   */
  users?: Pick<UserDirectory, 'find'>;
  /** How often open sockets re-check their session (expired, ended, revoked, locked). Default 60 s. */
  recheckEveryMs?: number;
  /** Open sockets per user; past it a new one is closed `1008 Too many connections`. Default 10. */
  maxSocketsPerUser?: number;
  /**
   * Device tokens (auth/deviceTokens.ts), for the native apps' sockets: `verify` the token of an upgrade,
   * `check` an open socket's device again. Without it a bearer upgrade is refused.
   */
  devices?: DeviceVerifier;
  /**
   * Sees every event sent to a user, whatever produced it (the engine through the bus, or the API after its own
   * calls). Used to tell the phone's notifications to look again. Never throws into `send`.
   */
  onSend?: (userId: string, event: WsServerEvent) => void;
};

/** A user's first socket on this process opened (`online` true), or their last one closed (false). */
export type PresenceListener = (userId: string, online: boolean) => void;

/** A device a token proves: who it acts for, the epoch it signed in under and when that token ends. */
export type WsDevice = { id: string; userId: string; epoch: number; expiresAt?: number };

export interface DeviceVerifier {
  /** Also records the use (time only: the address of an upgrade is the proxy's). */
  verify(token: string): Promise<WsDevice | null>;
  check(id: string): Promise<WsDevice | null>;
}

/** A subprotocol a client may offer; the only one the server ever echoes. */
export const WS_BEARER_PROTOCOL = 'plimail.bearer';
/**
 * The old way to carry a token in a subprotocol. No longer accepted (proxies log that header): an upgrade that
 * offers it counts as a bearer upgrade without a valid token, so it is refused and never falls back to the cookie.
 */
const WS_TOKEN_PROTOCOL = 'plimail.token.';

/** Sockets one user may hold at once (all tabs and devices); the next upgrade is closed. */
export const WS_MAX_SOCKETS_PER_USER = 10;

/** The device token of an upgrade: `Authorization: Bearer` only. */
export function upgradeBearer(req: IncomingMessage): { present: boolean; token: string | null } {
  const auth = req.headers.authorization;
  if (auth && /^Bearer(?:\s|$)/i.test(auth.trimStart())) {
    const m = /^\s*Bearer[ ]+(\S+)\s*$/i.exec(auth);
    return { present: true, token: m ? (m[1] as string) : null };
  }
  const offered = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
  const carried = offered.find((p) => p.startsWith(WS_TOKEN_PROTOCOL));
  if (carried !== undefined) return { present: true, token: null };
  return { present: false, token: null };
}

/** Why a session cannot hold a socket, or null when it can. */
type Refusal = typeof WsCloseReason.unauthorized | typeof WsCloseReason.locked;

/** `deviceId`: the socket of a native app, authenticated by a device token (`sessionId` is then `device:<id>`). */
type Client = {
  ws: WebSocket;
  userId: string;
  sessionId: string;
  deviceId?: string;
  /** When the token this socket was opened with ends. The device may go on with a newer one. */
  tokenEnd?: number;
  seenAt: number;
  /** The last `activity` with `visible: true` (specs/ws.md#activity); absent while hidden or never told. */
  activity?: { at: number; conversationId: string | null };
  /** The page shows the notifications itself: Web Push does not work in its browser (`activity.notify`). */
  notify?: boolean;
};

/** Why a user can see a chat message now: active on a visible page, or the conversation open on one. */
export type ChatAttention = 'active' | 'foreground';

/**
 * A socket that sent nothing for this long is taken for dead when its user is at the cap (the client pings
 * every 25 s; a laptop that slept or a phone that changed network leaves a half-open socket behind).
 */
export const WS_STALE_MS = 75_000;

/**
 * What may wait for one socket that does not read (a stalled network, a stopped client). Past it the socket is cut:
 * the client connects again and reads what it missed over REST, as after any reconnection.
 */
export const WS_MAX_UNSENT_BYTES = 1024 * 1024;

/**
 * Frames one socket may send in a window, whatever they hold. A client sends a ping every 25 to 30 s, an activity when
 * the page changes and a typing signal every few seconds.
 */
export const WS_FRAME_LIMIT = { max: 100, windowMs: 10_000 };

/** The path and the query of a request target as sent. It never throws, whatever the client wrote. */
function targetOf(req: IncomingMessage): { path: string; query: URLSearchParams } {
  const target = req.url ?? '/';
  const at = target.indexOf('?');
  return at < 0
    ? { path: target, query: new URLSearchParams() }
    : { path: target.slice(0, at), query: new URLSearchParams(target.slice(at + 1)) };
}

/** A session that ended (`sessionId`), or every session of a user but one (`userId`, `exceptSessionId`). */
export type SessionEnd = { sessionId: string } | { userId: string; exceptSessionId?: string };

/** An end as a socket still being accepted reads it, with the reason to close it for. */
type LateEnd = { end: SessionEnd; reason: Refusal };
const endsSession = (end: SessionEnd, sessionId: string, userId: string): boolean =>
  'sessionId' in end
    ? end.sessionId === sessionId
    : end.userId === userId && end.exceptSessionId !== sessionId;

export class WsHub {
  readonly wss: WebSocketServer;
  private readonly clients = new Set<Client>();
  /** The sockets being accepted: what ended since each one began, its session read before that being no longer true. */
  private readonly accepting = new Set<LateEnd[]>();
  private readonly opts: WsHubOptions;
  private readonly allowedOrigin: string | null;
  private readonly coalescer: FolderCountsCoalescer;
  private unsubscribe: (() => void) | null = null;
  private recheckTimer: NodeJS.Timeout | null = null;
  private readonly presenceListeners = new Set<PresenceListener>();
  /** What a `typing` frame of a socket does (chat/typing.ts), set by the chat; ignored until then. */
  onTyping: ((userId: string, signal: WsTyping) => void) | null = null;

  constructor(opts: WsHubOptions) {
    this.opts = opts;
    this.allowedOrigin = parseOrigin(opts.appUrl);
    // The client only ever sends a ping, an activity or a typing signal, in one frame; anything bigger or fragmented closes the socket.
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: WS_MAX_CLIENT_FRAME_BYTES,
      maxFragments: 1,
      // Only ever echo `plimail.bearer`: the subprotocol that carries the token is never sent back.
      handleProtocols: (protocols) => (protocols.has(WS_BEARER_PROTOCOL) ? WS_BEARER_PROTOCOL : false),
    });
    this.coalescer = new Map();
    // INV-21: an unhandled `error` on the server would take the process down; log it and carry on.
    this.wss.on('error', (err) => {
      opts.log.error({ err }, 'websocket server error');
    });
  }

  /** Sockets open for a user (tests, health). */
  count(userId?: string): number {
    let n = 0;
    for (const c of this.clients) if (userId === undefined || c.userId === userId) n++;
    return n;
  }

  /** Handles upgrades on `path` of the HTTP server; any other upgrade path is refused. */
  attach(server: Server, path = '/ws'): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      // Nothing may throw here: this runs before any sign-in, outside every handler, and Node took its own error listener
      // off the socket. So the request target, which can be anything, is cut and compared, never parsed as a URL.
      socket.on('error', () => socket.destroy());
      if (targetOf(req).path !== path) {
        socket.once('finish', () => socket.destroy());
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        const ends: LateEnd[] = [];
        this.accepting.add(ends);
        this.accept(ws, req, ends)
          .catch((err: unknown) => {
            this.opts.log.error({ err }, 'websocket upgrade failed');
            ws.terminate();
          })
          .finally(() => this.accepting.delete(ends));
      });
    });
    if (!this.recheckTimer) {
      this.recheckTimer = setInterval(() => void this.recheck(), this.opts.recheckEveryMs ?? 60_000);
      this.recheckTimer.unref?.();
    }
  }

  /**
   * Closes the sockets whose session is no longer valid: expired after the idle timeout, deleted,
   * revoked, or locked by another request. A socket is only checked on upgrade otherwise.
   */
  async recheck(): Promise<void> {
    const bySession = new Map<string, Client[]>();
    for (const c of this.clients) bySession.set(c.sessionId, [...(bySession.get(c.sessionId) ?? []), c]);
    for (const [sessionId, clients] of bySession) {
      let refusal: Refusal | null;
      const deviceId = clients[0]?.deviceId;
      try {
        refusal = await this.refusal(
          deviceId
            ? await this.deviceData(deviceId)
            : ((await this.opts.sessions.get(sessionId))?.data ?? null),
        );
      } catch (err) {
        // A store hiccup keeps the sockets; the next round checks again.
        this.opts.log.warn({ err }, 'websocket session re-check failed');
        continue;
      }
      if (refusal) {
        for (const c of clients) c.ws.close(WsCloseCode.policy, refusal);
        continue;
      }
      // The device is still signed in, the token of this socket is over: not a refusal (1008 says the session ended).
      // The app connects again, with the token it has now.
      for (const c of clients)
        if (c.tokenEnd !== undefined && c.tokenEnd <= Date.now())
          c.ws.close(WsCloseCode.restart, WsCloseReason.restarting);
    }
  }

  /** An open device socket's device as session data, or null when it no longer signs in. */
  private async deviceData(id: string): Promise<SessionData | null> {
    const device = this.opts.devices ? await this.opts.devices.check(id) : null;
    return device ? { userId: device.userId, sessionEpoch: device.epoch } : null;
  }

  private async refusal(data: SessionData | null): Promise<Refusal | null> {
    const userId = data?.userId;
    if (!data || !userId) return WsCloseReason.unauthorized;
    if (this.opts.users) {
      const user = await this.opts.users.find(userId);
      if (!user || user.sessionEpoch !== sessionEpochOf(data)) return WsCloseReason.unauthorized;
    }
    if (data.locked) return WsCloseReason.locked;
    return null;
  }

  /** Relays the bus to the sockets of each event's user. */
  relay(bus: EventBus): void {
    this.unsubscribe?.();
    const map = this.opts.mapEvent ?? ((_u: string, e: EngineEvent) => engineEventToWs(e));
    const delay = this.opts.folderCountsDelayMs ?? 1000;
    this.unsubscribe = bus.subscribe((userId, event) => {
      if (event.type === 'folder_counts') {
        const key = `${userId}\u0000${event.accountId}`;
        if (this.coalescer.has(key)) return;
        const timer = setTimeout(() => {
          this.coalescer.delete(key);
          this.send(userId, { type: 'folder_counts', accountId: event.accountId });
        }, delay);
        timer.unref?.();
        this.coalescer.set(key, timer);
        return;
      }
      Promise.resolve()
        .then(() => map(userId, event))
        .then((frame) => {
          if (frame) this.send(userId, frame);
        })
        .catch((err: unknown) => this.opts.log.error({ err, type: event.type }, 'ws event mapping failed'));
    });
  }

  /** The only way a frame leaves: a socket whose client stopped reading is cut instead of piling frames up here. */
  private write(ws: WebSocket, userId: string, frame: string): boolean {
    if (ws.readyState !== ws.OPEN) return false;
    if (ws.bufferedAmount > WS_MAX_UNSENT_BYTES) {
      this.opts.log.warn({ userId, unsent: ws.bufferedAmount }, 'websocket cut: its client reads nothing');
      ws.terminate();
      return false;
    }
    ws.send(frame);
    return true;
  }

  /** Sends one event to every open socket of the user (every tab, every device). */
  send(userId: string, event: WsServerEvent): void {
    try {
      this.opts.onSend?.(userId, event);
    } catch (err) {
      this.opts.log.error({ err, type: event.type }, 'websocket send observer failed');
    }
    const frame = JSON.stringify(event);
    for (const c of this.clients) {
      if (c.userId === userId) this.write(c.ws, userId, frame);
    }
  }

  /** Whether one of the user's open pages shows the notifications itself (`sendPush`). */
  wantsPush(userId: string): boolean {
    for (const c of this.clients)
      if (c.userId === userId && c.notify && c.ws.readyState === c.ws.OPEN) return true;
    return false;
  }

  /**
   * The Web Push payload `payload` to the user's pages that show the notifications themselves (specs/ws.md#push), and
   * to no other socket. Returns how many browsers (sessions) it reached.
   */
  sendPush(userId: string, payload: Record<string, unknown>): number {
    const sessions = new Set<string>();
    const event: WsServerEvent = { type: 'push', id: randomUUID(), payload };
    const frame = JSON.stringify(event);
    for (const c of this.clients) {
      if (c.userId !== userId || !c.notify) continue;
      if (this.write(c.ws, userId, frame)) sessions.add(c.sessionId);
    }
    return sessions.size;
  }

  /** Whether the user holds an open socket on this process (the chat's presence dot). */
  isOnline(userId: string): boolean {
    for (const c of this.clients) if (c.userId === userId && c.ws.readyState === c.ws.OPEN) return true;
    return false;
  }

  /**
   * Whether the user can see a new message of `conversationId` now, over all their open sockets on this process
   * (specs/ws.md#activity), from the visible sockets with an activity within WS_ACTIVITY_WINDOW_MS:
   * `foreground` when one has the conversation open, `active` when they all show something else, null otherwise (no socket, only hidden ones, or clients that never sent `activity`).
   */
  chatAttention(userId: string, conversationId: string, now = Date.now()): ChatAttention | null {
    let active = false;
    for (const c of this.clients) {
      const a = c.activity;
      if (c.userId !== userId || !a || c.ws.readyState !== c.ws.OPEN) continue;
      if (now - a.at >= WS_ACTIVITY_WINDOW_MS) continue;
      if (a.conversationId === conversationId) return 'foreground';
      active = true;
    }
    return active ? 'active' : null;
  }

  /** The users holding an open socket on this process (the chat's presence job). */
  onlineUsers(): string[] {
    const ids = new Set<string>();
    for (const c of this.clients) if (c.ws.readyState === c.ws.OPEN) ids.add(c.userId);
    return [...ids];
  }

  /**
   * Told when a user's first socket on this process is accepted (`true`) and when their last one closes
   * (`false`). A listener that throws is logged and the others still run. Returns the unsubscribe.
   */
  onPresence(listener: PresenceListener): () => void {
    this.presenceListeners.add(listener);
    return () => this.presenceListeners.delete(listener);
  }

  private presenceChanged(userId: string, online: boolean): void {
    for (const listener of this.presenceListeners) {
      try {
        listener(userId, online);
      } catch (err) {
        this.opts.log.error({ err }, 'websocket presence listener failed');
      }
    }
  }

  private readonly endListeners = new Set<(end: SessionEnd) => void>();

  /**
   * Called as each session ends or locks (every path that closes its sockets: logout, lock, expiry, revocation,
   * password change or reset, device revoked). The voice rooms end the call that belongs to it.
   */
  onSessionEnd(listener: (end: SessionEnd) => void): () => void {
    this.endListeners.add(listener);
    return () => this.endListeners.delete(listener);
  }

  private ended(end: SessionEnd, reason: Refusal): void {
    for (const ends of this.accepting) ends.push({ end, reason });
    for (const listener of this.endListeners) {
      try {
        listener(end);
      } catch (err) {
        this.opts.log.error({ err }, 'session end listener failed');
      }
    }
  }

  /** Logout (`Unauthorized`) or lock (`Locked`): the sockets of one session, on the next tick. */
  closeSession(sessionId: string, reason: 'Unauthorized' | 'Locked'): void {
    this.ended({ sessionId }, reason);
    setImmediate(() => {
      for (const c of this.clients) if (c.sessionId === sessionId) c.ws.close(WsCloseCode.policy, reason);
    });
  }

  /** All sessions of a user ended (password change, reset): their sockets, except `exceptSessionId`'s. */
  closeUser(userId: string, exceptSessionId?: string): void {
    this.ended({ userId, exceptSessionId }, WsCloseReason.unauthorized);
    setImmediate(() => {
      for (const c of this.clients) {
        if (c.userId === userId && c.sessionId !== exceptSessionId) {
          c.ws.close(WsCloseCode.policy, WsCloseReason.unauthorized);
        }
      }
    });
  }

  /** Shutdown (1001) or restart (1012). A client that does not answer in time is cut off. */
  closeAll(code: number, reason: string, terminateAfterMs = 2000): void {
    this.unsubscribe?.();
    if (this.recheckTimer) clearInterval(this.recheckTimer);
    this.recheckTimer = null;
    for (const t of this.coalescer.values()) clearTimeout(t);
    this.coalescer.clear();
    for (const ws of this.wss.clients) ws.close(code, reason);
    const timer = setTimeout(() => {
      for (const ws of this.wss.clients) ws.terminate();
    }, terminateAfterMs);
    timer.unref?.();
  }

  private async accept(ws: WebSocket, req: IncomingMessage, ends: readonly LateEnd[]): Promise<void> {
    const { log } = this.opts;
    // Transport errors can come while the session is looked up; never let one crash the process.
    ws.on('error', (err) => {
      log.warn({ err: err.message }, 'websocket transport error');
      ws.terminate();
    });

    const origin = req.headers.origin;
    if (origin && !this.originAllowed(origin)) {
      ws.close(WsCloseCode.policy, WsCloseReason.forbidden);
      return;
    }

    // A device token (native app) or the session cookie (browser), never both (specs/api/auth.md#device-tokens).
    const bearer = upgradeBearer(req);
    if (bearer.present && readCookie(req.headers.cookie, SESSION_COOKIE) !== null) {
      ws.close(WsCloseCode.policy, WsCloseReason.unauthorized);
      return;
    }
    let sessionId: string | null = null;
    let deviceId: string | undefined;
    let tokenEnd: number | undefined;
    let data: SessionData | null;
    let refusal: Refusal | null;
    try {
      if (bearer.present) {
        const device =
          bearer.token && this.opts.devices ? await this.opts.devices.verify(bearer.token) : null;
        if (device) {
          deviceId = device.id;
          tokenEnd = device.expiresAt;
          sessionId = `device:${device.id}`;
        }
        data = device ? { userId: device.userId, sessionEpoch: device.epoch } : null;
      } else {
        sessionId = sessionIdFromCookieHeader(req.headers.cookie, this.opts.sessionSecret);
        data = sessionId ? ((await this.opts.sessions.get(sessionId))?.data ?? null) : null;
      }
      refusal = await this.refusal(data);
    } catch (err) {
      log.error({ err }, 'websocket session lookup failed');
      if (ws.readyState === ws.OPEN) ws.close(WsCloseCode.internalError, WsCloseReason.sessionUnavailable);
      return;
    }
    if (ws.readyState !== ws.OPEN) return;
    const userId = data?.userId;
    if (!sessionId || !userId || refusal) {
      ws.close(WsCloseCode.policy, refusal ?? WsCloseReason.unauthorized);
      return;
    }
    // Ended or locked while it was looked up: what was read above is no longer true. Nothing is awaited from here on, so
    // a later end finds the socket among `clients`.
    for (const { end, reason } of ends) {
      if (!endsSession(end, sessionId, userId)) continue;
      ws.close(WsCloseCode.policy, reason);
      return;
    }

    // `?uid=`: the user the page shows. Another user's session (switched meanwhile in another tab) is refused.
    const expected = targetOf(req).query.get('uid');
    if (expected && expected !== userId) {
      ws.close(WsCloseCode.policy, WsCloseReason.unauthorized);
      return;
    }

    const cap = this.opts.maxSocketsPerUser ?? WS_MAX_SOCKETS_PER_USER;
    let held = 0;
    const now = Date.now();
    for (const other of this.clients) if (other.userId === userId) held++;
    if (held >= cap) {
      // Half-open sockets of this user (silent past WS_STALE_MS) give their place before a live one is refused.
      for (const other of [...this.clients]) {
        if (other.userId !== userId || now - other.seenAt < WS_STALE_MS) continue;
        this.clients.delete(other);
        other.ws.terminate();
        held--;
      }
    }
    if (held >= cap) {
      log.warn({ userId, held }, 'websocket refused: too many sockets for this user');
      ws.close(WsCloseCode.policy, WsCloseReason.tooManyConnections);
      return;
    }

    const client: Client = deviceId
      ? { ws, userId, sessionId, deviceId, seenAt: now, ...(tokenEnd !== undefined && { tokenEnd }) }
      : { ws, userId, sessionId, seenAt: now };
    const first = !this.isOnline(userId);
    this.clients.add(client);
    ws.on('close', () => {
      this.clients.delete(client);
      if (!this.isOnline(userId)) this.presenceChanged(userId, false);
    });
    this.write(ws, userId, JSON.stringify({ type: 'connected' }));
    let windowEnds = 0;
    let frames = 0;
    /** Counts a frame; false once the socket sent too many of them (it is then closing). */
    const counted = (): boolean => {
      if (ws.readyState !== ws.OPEN) return false;
      const at = Date.now();
      if (at >= windowEnds) {
        windowEnds = at + WS_FRAME_LIMIT.windowMs;
        frames = 0;
      }
      frames += 1;
      if (frames <= WS_FRAME_LIMIT.max) return true;
      log.warn({ userId }, 'websocket closed: too many frames');
      ws.close(WsCloseCode.policy, WsCloseReason.tooManyFrames);
      return false;
    };
    // Attached only now, so frames sent during the lookup or to a refused socket are never parsed.
    ws.on('message', (raw, isBinary) => {
      if (!counted()) return;
      client.seenAt = Date.now();
      if (isBinary) return;
      try {
        const msg = JSON.parse(raw.toString()) as { type?: unknown } | null;
        if (msg?.type === 'ping') this.write(ws, userId, JSON.stringify({ type: 'pong' }));
        else if (msg?.type === 'activity') {
          // In memory, per socket: no answer and no database write (specs/ws.md#activity).
          const parsed = WsActivity.safeParse(msg);
          if (!parsed.success) return;
          client.notify = parsed.data.notify === true;
          if (parsed.data.visible) {
            client.activity = { at: client.seenAt, conversationId: parsed.data.conversationId ?? null };
          } else delete client.activity;
        } else if (msg?.type === 'typing') {
          const parsed = WsTyping.safeParse(msg);
          if (parsed.success) this.onTyping?.(userId, parsed.data);
        }
      } catch {
        // anything that is not JSON is ignored
      }
    });
    if (first) this.presenceChanged(userId, true);
    this.opts.onConnect?.(userId).catch((err: unknown) => log.error({ err }, 'account reconnect failed'));
  }

  private originAllowed(origin: string): boolean {
    if (this.allowedOrigin) return origin === this.allowedOrigin;
    // Without APP_URL only development accepts browser connections.
    return !this.opts.production;
  }
}

function parseOrigin(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}
