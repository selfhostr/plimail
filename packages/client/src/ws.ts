// The `/ws` connection: connect, ping every 25 s, reconnect with backoff, and invalidate every cached query
// after a reconnect, because the server does not replay the events missed while the socket was down.
// The server's `connected` frame, not the socket's open, is what counts as connected: the server checks the
// session after the upgrade, may still refuse it (1008), and only sends events from that frame on.
// No DOM import: the WebSocket constructor and the timers are injected, so the same code runs in React Native.
import { type WsClientMessage, WsServerEvent } from '@plimail/contract';
import { onlyUnknownValues } from './unknownValue.ts';

export const PING_INTERVAL_MS = 25_000;
export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 30_000;
/** An open socket that received nothing for this long is dead (a sleep, a NAT that forgot it): replace it. */
export const STALE_AFTER_MS = 75_000;
/** After a wake-up or going back online, an open socket must answer a ping within this. */
export const PROBE_TIMEOUT_MS = 8_000;
/** Close codes after which reconnecting cannot help (the old front's contract; specs/ws.md). */
export const WS_STOP_CODES: readonly number[] = [4001, 4003];

/** The part of the WebSocket API the manager uses. */
export type WebSocketLike = {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
};

export type WsStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'stopped';

export type WsManagerOptions = {
  url: string;
  createSocket?: (url: string) => WebSocketLike;
  /** Each valid server event. The cache reducer (`applyEvent`) plugs in here. */
  onEvent: (event: WsServerEvent) => void;
  /**
   * Called when the server accepts a socket after one was lost or refused (not on the first connect when
   * nothing failed): refetch everything that is cached.
   */
  invalidateAll: () => void;
  onStatus?: (status: WsStatus) => void;
  /**
   * The server closed or refused the socket for its session (1008 « Unauthorized » or « Locked »): it was ended or locked
   * elsewhere. The app asks who is there again, instead of waiting for a click; reconnecting goes on meanwhile.
   */
  onSessionRefused?: () => void;
  /** A frame that is not valid JSON or not a known event. Logged, never applied. */
  onInvalidFrame?: (raw: unknown, reason: string) => void;
  /**
   * An event of a known type that holds a value a later server added (a new `kind`): `refuse` it as an invalid frame
   * (the default: dev and tests), or `apply` it (production), so that what it is about is read again all the same.
   */
  unknownValues?: 'refuse' | 'apply';
  /** Jitter source, `Math.random` by default. */
  random?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
  /** Clock of the liveness check, `Date.now` by default. */
  now?: () => number;
};

export type WsManager = {
  start(): void;
  /**
   * Tab visible again or back online: reconnect now if the socket is down, and check that an open one is
   * still alive (a ping that must be answered within 8 s).
   */
  revive(): void;
  /**
   * Sends a client frame (an activity signal) and says whether it left: only on a socket the server accepted
   * (its `connected` frame came), never on one that is still opening or already lost.
   */
  send(message: WsClientMessage): boolean;
  /** Close for good (logout). */
  stop(): void;
  readonly status: WsStatus;
};

const OPEN = 1;

/** Delay before reconnect attempt `attempt` (0-based): doubles from 1 s up to 30 s, with up to 50 % jitter. */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** attempt);
  return Math.round(base / 2 + (base / 2) * random());
}

export function createWsManager(options: WsManagerOptions): WsManager {
  const createSocket =
    options.createSocket ??
    ((url: string) => {
      const Ctor = (globalThis as { WebSocket?: new (u: string) => WebSocketLike }).WebSocket;
      if (!Ctor) throw new Error('no WebSocket implementation');
      return new Ctor(url);
    });
  const setT = options.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearT = options.clearTimeout ?? ((h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>));
  const setI = options.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearI =
    options.clearInterval ?? ((h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>));
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;

  let socket: WebSocketLike | null = null;
  let status: WsStatus = 'idle';
  let attempt = 0;
  let everOpened = false;
  /** A socket was lost or refused since the last `connected`: what it would have carried must be refetched. */
  let behind = false;
  /** The current socket got the server's `connected` frame: the session is accepted and frames may go out. */
  let accepted = false;
  let lastFrameAt = 0;
  let pingTimer: unknown = null;
  let retryTimer: unknown = null;
  let probeTimer: unknown = null;

  function setStatus(next: WsStatus) {
    if (status === next) return;
    status = next;
    options.onStatus?.(next);
  }

  function clearTimers() {
    if (pingTimer !== null) clearI(pingTimer);
    if (retryTimer !== null) clearT(retryTimer);
    if (probeTimer !== null) clearT(probeTimer);
    pingTimer = null;
    retryTimer = null;
    probeTimer = null;
  }

  /** The socket still says open but nothing comes through: close it and open another at once. */
  function replace(ws: WebSocketLike) {
    if (socket !== ws) return;
    socket = null;
    accepted = false;
    clearTimers();
    ws.close(4000, 'no answer');
    behind = true;
    connect();
  }

  function onMessage(raw: unknown) {
    let json: unknown;
    try {
      json = JSON.parse(String(raw));
    } catch {
      options.onInvalidFrame?.(raw, 'not JSON');
      return;
    }
    const parsed = WsServerEvent.safeParse(json);
    if (!parsed.success) {
      // An unknown `type` is an issue of the event itself: nothing here knows what to do with it.
      const known = parsed.error.issues.every((issue) => issue.path.length > 0);
      if (options.unknownValues === 'apply' && known && onlyUnknownValues(json, parsed.error.issues)) {
        options.onEvent(json as WsServerEvent);
        return;
      }
      options.onInvalidFrame?.(raw, 'not a known event');
      return;
    }
    if (parsed.data.type === 'connected') {
      // Only an accepted session ends the backoff: a server that opens then refuses is retried slower each time.
      attempt = 0;
      accepted = true;
      const catchUp = behind;
      behind = false;
      options.onEvent(parsed.data);
      if (catchUp) options.invalidateAll();
      return;
    }
    options.onEvent(parsed.data);
  }

  function scheduleReconnect() {
    behind = true;
    setStatus('reconnecting');
    retryTimer = setT(
      () => {
        retryTimer = null;
        connect();
      },
      backoffDelay(attempt, random),
    );
    attempt += 1;
  }

  function connect() {
    if (status === 'stopped') return;
    setStatus(everOpened || attempt > 0 ? 'reconnecting' : 'connecting');
    let ws: WebSocketLike;
    try {
      ws = createSocket(options.url);
    } catch {
      scheduleReconnect();
      return;
    }
    socket = ws;
    ws.onopen = () => {
      if (socket !== ws) return;
      everOpened = true;
      lastFrameAt = now();
      setStatus('open');
      pingTimer = setI(() => {
        if (now() - lastFrameAt >= STALE_AFTER_MS) replace(ws);
        else if (ws.readyState === OPEN) ws.send(JSON.stringify({ type: 'ping' }));
      }, PING_INTERVAL_MS);
    };
    ws.onmessage = (ev) => {
      if (socket !== ws) return;
      lastFrameAt = now();
      if (probeTimer !== null) clearT(probeTimer);
      probeTimer = null;
      onMessage(ev.data);
    };
    ws.onerror = () => {
      // A close event always follows; reconnecting is decided there.
    };
    ws.onclose = (ev) => {
      if (socket !== ws) return;
      socket = null;
      accepted = false;
      clearTimers();
      if (status === 'stopped') return;
      if (WS_STOP_CODES.includes(ev.code)) {
        setStatus('stopped');
        return;
      }
      scheduleReconnect();
      if (ev.code === 1008 && (ev.reason === 'Unauthorized' || ev.reason === 'Locked'))
        options.onSessionRefused?.();
    };
  }

  return {
    start() {
      if (status !== 'idle') return;
      connect();
    },
    revive() {
      const ws = socket;
      if (status === 'open' && ws) {
        if (probeTimer !== null || ws.readyState !== OPEN) return;
        ws.send(JSON.stringify({ type: 'ping' }));
        probeTimer = setT(() => {
          probeTimer = null;
          replace(ws);
        }, PROBE_TIMEOUT_MS);
        return;
      }
      if (status !== 'reconnecting' || socket) return;
      clearTimers();
      attempt = 0;
      connect();
    },
    send(message) {
      const ws = socket;
      if (!ws || !accepted || ws.readyState !== OPEN) return false;
      ws.send(JSON.stringify(message));
      return true;
    },
    stop() {
      setStatus('stopped');
      clearTimers();
      const ws = socket;
      socket = null;
      accepted = false;
      ws?.close(1000, 'logout');
    },
    get status() {
      return status;
    },
  };
}
