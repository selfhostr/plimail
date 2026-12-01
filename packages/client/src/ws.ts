// The `/ws` connection (specs/ws.md): connect, ping, reconnect with backoff and jitter, parse every frame
// against the contract, and tell the app when it must refetch. No DOM or React Native API: the app passes
// the socket factory and calls `revive()` on `visibilitychange` / `online` / app foreground.
import { WsServerEvent, type WsServerEventType } from '@plimail/contract';

/** What the client needs of a WebSocket; the browser's, React Native's and the `ws` package's all fit. */
export type WebSocketLike = {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
};

const OPEN = 1;

/** Close codes after which the client gives up (specs/ws.md: never sent by the server today). */
export const WS_FINAL_CLOSE_CODES: ReadonlySet<number> = new Set([4001, 4003]);

export type WsStatus = 'idle' | 'connecting' | 'open' | 'waiting' | 'stopped';

export type WsState = {
  status: WsStatus;
  /** When the connection was last lost (or first attempted) without an open since; null while open. */
  downSince: number | null;
  /** Failed attempts since the last stable connection. */
  attempt: number;
  /** The last close, for the UI and logs. */
  lastClose: { code: number; reason: string } | null;
};

export type WsLogger = { warn(message: string, details?: Record<string, unknown>): void };

export type WsClientOptions = {
  url: string | (() => string);
  /** Default: `new WebSocket(url)` from the global scope. */
  createSocket?: (url: string) => WebSocketLike;
  /** Ping period. Default 25 s. */
  pingIntervalMs?: number;
  /** No inbound frame for this long: the socket is replaced. Default 75 s. */
  idleTimeoutMs?: number;
  /** After `revive()` on an open socket, how long to wait for any frame. Default 8 s. */
  reviveTimeoutMs?: number;
  /** A socket stuck connecting this long is dropped. Default 15 s. */
  connectTimeoutMs?: number;
  /** Backoff: `min(base * 2^attempt, max)` plus up to `jitter` of it. Defaults 1 s, 30 s, 0.3. */
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  jitter?: number;
  /** The attempt counter resets after a socket stayed open this long. Default 10 s. */
  stableAfterMs?: number;
  random?: () => number;
  now?: () => number;
  log?: WsLogger;
};

export type EventOf<T extends WsServerEventType> = Extract<WsServerEvent, { type: T }>;

export type WsClient = {
  start(): void;
  /** Logout or teardown: closes the socket and never reconnects until `start()`. */
  stop(): void;
  /** The app is visible or online again: probe an open socket, or reconnect now instead of waiting. */
  revive(): void;
  on<T extends WsServerEventType>(type: T, listener: (event: EventOf<T>) => void): () => void;
  onEvent(listener: (event: WsServerEvent) => void): () => void;
  /**
   * After any reconnect: events sent while down are not replayed, so the app must refetch everything it
   * shows (`invalidateAll`). Also fires on the first open when earlier attempts failed, since queries
   * loaded meanwhile may have missed events.
   */
  onReconnected(listener: () => void): () => void;
  onState(listener: (state: WsState) => void): () => void;
  state(): WsState;
};

export function createWsClient(options: WsClientOptions): WsClient {
  const pingIntervalMs = options.pingIntervalMs ?? 25_000;
  const idleTimeoutMs = options.idleTimeoutMs ?? 75_000;
  const reviveTimeoutMs = options.reviveTimeoutMs ?? 8_000;
  const connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
  const base = options.backoffBaseMs ?? 1_000;
  const max = options.backoffMaxMs ?? 30_000;
  const jitter = options.jitter ?? 0.3;
  const stableAfterMs = options.stableAfterMs ?? 10_000;
  const random = options.random ?? Math.random;
  const now = options.now ?? Date.now;
  const log: WsLogger = options.log ?? { warn: (m, d) => console.warn(`[ws] ${m}`, d ?? '') };
  const createSocket =
    options.createSocket ??
    ((url: string) => {
      const Ctor = (globalThis as { WebSocket?: new (url: string) => unknown }).WebSocket;
      if (!Ctor) throw new Error('no WebSocket available: pass options.createSocket');
      return new Ctor(url) as WebSocketLike;
    });

  const typed = new Map<string, Set<(event: never) => void>>();
  const any = new Set<(event: WsServerEvent) => void>();
  const reconnected = new Set<() => void>();
  const stateListeners = new Set<(state: WsState) => void>();

  let socket: WebSocketLike | null = null;
  let state: WsState = { status: 'idle', downSince: null, attempt: 0, lastClose: null };
  let openedOnce = false;
  let failedSinceOpen = false;
  let lastActivity = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let stableTimer: ReturnType<typeof setTimeout> | undefined;
  let probeTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;

  function setState(patch: Partial<WsState>): void {
    state = { ...state, ...patch };
    for (const fn of stateListeners) guard(() => fn(state), 'state listener');
  }

  function guard(fn: () => void, what: string): void {
    try {
      fn();
    } catch (err) {
      log.warn(`${what} threw`, { error: (err as Error)?.message ?? String(err) });
    }
  }

  function clearTimers(): void {
    clearTimeout(retryTimer);
    clearTimeout(connectTimer);
    clearTimeout(stableTimer);
    clearTimeout(probeTimer);
    clearInterval(pingTimer);
    retryTimer = connectTimer = stableTimer = probeTimer = pingTimer = undefined;
  }

  /** Forgets the current socket without letting its close handler schedule anything. */
  function discard(code?: number, reason?: string): void {
    const s = socket;
    socket = null;
    clearTimers();
    if (!s) return;
    s.onopen = s.onmessage = s.onclose = s.onerror = null;
    try {
      s.close(code, reason);
    } catch {
      // already closed or never opened: nothing to release
    }
  }

  function connect(): void {
    discard();
    if (state.status === 'stopped') return;
    const url = typeof options.url === 'function' ? options.url() : options.url;
    setState({ status: 'connecting', downSince: state.downSince ?? now() });
    let s: WebSocketLike;
    try {
      s = createSocket(url);
    } catch (err) {
      log.warn('socket creation failed', { error: (err as Error)?.message ?? String(err) });
      scheduleRetry();
      return;
    }
    socket = s;
    connectTimer = setTimeout(() => {
      log.warn('connect timed out', { afterMs: connectTimeoutMs });
      failed({ code: 0, reason: 'connect timeout' });
    }, connectTimeoutMs);
    s.onopen = () => opened();
    s.onmessage = (ev) => received(ev.data);
    s.onclose = (ev) => failed({ code: ev.code, reason: ev.reason });
    // `error` is always followed by `close`; reconnecting happens there.
    s.onerror = () => {};
  }

  function opened(): void {
    clearTimeout(connectTimer);
    lastActivity = now();
    const missed = openedOnce || failedSinceOpen;
    openedOnce = true;
    failedSinceOpen = false;
    setState({ status: 'open', downSince: null });
    stableTimer = setTimeout(() => setState({ attempt: 0 }), stableAfterMs);
    pingTimer = setInterval(heartbeat, pingIntervalMs);
    if (missed) for (const fn of reconnected) guard(fn, 'reconnected listener');
  }

  function heartbeat(): void {
    if (!socket || socket.readyState !== OPEN) return;
    if (now() - lastActivity > idleTimeoutMs) {
      log.warn('no frame received, replacing the socket', { idleMs: now() - lastActivity });
      failed({ code: 0, reason: 'idle timeout' }, true);
      return;
    }
    ping();
  }

  function ping(): void {
    try {
      socket?.send(JSON.stringify({ type: 'ping' }));
    } catch (err) {
      log.warn('ping failed', { error: (err as Error)?.message ?? String(err) });
    }
  }

  function received(data: unknown): void {
    lastActivity = now();
    clearTimeout(probeTimer);
    probeTimer = undefined;
    let json: unknown;
    try {
      json = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      log.warn('dropped a frame that is not JSON', { frame: preview(data) });
      return;
    }
    const parsed = WsServerEvent.safeParse(json);
    if (!parsed.success) {
      log.warn('dropped a frame that does not match the contract', {
        type: (json as { type?: unknown })?.type,
        issues: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }
    const event = parsed.data;
    for (const fn of typed.get(event.type) ?? []) guard(() => fn(event as never), `${event.type} listener`);
    for (const fn of any) guard(() => fn(event), 'event listener');
  }

  /** The socket is gone (closed, timed out, idle). `immediately` skips the backoff (idle or failed probe). */
  function failed(close: { code: number; reason: string }, immediately = false): void {
    const wasOpen = state.status === 'open';
    discard(wasOpen ? 4000 : undefined, close.reason);
    if (state.status === 'stopped') return;
    failedSinceOpen = true;
    const lost = { lastClose: close, downSince: state.downSince ?? now() };
    if (WS_FINAL_CLOSE_CODES.has(close.code)) {
      log.warn('server refused the socket for good, not reconnecting', close);
      setState({ ...lost, status: 'stopped' });
      return;
    }
    if (immediately) {
      state = { ...state, ...lost };
      connect();
    } else {
      scheduleRetry(lost);
    }
  }

  function scheduleRetry(extra: Partial<WsState> = {}): void {
    const attempt = state.attempt;
    const delay = Math.min(base * 2 ** attempt, max);
    const wait = Math.round(delay * (1 + random() * jitter));
    setState({ ...extra, status: 'waiting', attempt: attempt + 1 });
    retryTimer = setTimeout(connect, wait);
  }

  function subscribe<F>(set: Set<F>, fn: F): () => void {
    set.add(fn);
    return () => set.delete(fn);
  }

  return {
    start() {
      if (state.status !== 'idle' && state.status !== 'stopped') return;
      setState({ status: 'idle', attempt: 0, downSince: null });
      connect();
    },
    stop() {
      setState({ status: 'stopped' });
      discard(1000, 'client stop');
    },
    revive() {
      if (state.status === 'waiting') {
        clearTimeout(retryTimer);
        connect();
      } else if (state.status === 'open' && socket) {
        if (probeTimer !== undefined) return;
        ping();
        probeTimer = setTimeout(() => {
          probeTimer = undefined;
          log.warn('no answer to the revive ping, replacing the socket', { afterMs: reviveTimeoutMs });
          failed({ code: 0, reason: 'revive timeout' }, true);
        }, reviveTimeoutMs);
      }
    },
    on(type, listener) {
      let set = typed.get(type);
      if (!set) {
        set = new Set();
        typed.set(type, set);
      }
      return subscribe(set, listener as (event: never) => void);
    },
    onEvent: (fn) => subscribe(any, fn),
    onReconnected: (fn) => subscribe(reconnected, fn),
    onState: (fn) => subscribe(stateListeners, fn),
    state: () => state,
  };
}

function preview(data: unknown): string {
  const s = typeof data === 'string' ? data : Object.prototype.toString.call(data);
  return s.length > 120 ? `${s.slice(0, 120)}…` : s;
}
