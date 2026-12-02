// The `/ws` connection: connect, ping every 25 s, reconnect with backoff, and invalidate every cached query
// after a reconnect, because the server does not replay the events missed while the socket was down.
// No DOM import: the WebSocket constructor and the timers are injected, so the same code runs in React Native.
import { WsServerEvent } from '@plimail/contract';

export const PING_INTERVAL_MS = 25_000;
export const BACKOFF_MIN_MS = 1_000;
export const BACKOFF_MAX_MS = 30_000;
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
  /** Called after every reconnect (not the first connect): refetch everything that is cached. */
  invalidateAll: () => void;
  onStatus?: (status: WsStatus) => void;
  /** A frame that is not valid JSON or not a known event. Logged, never applied. */
  onInvalidFrame?: (raw: unknown, reason: string) => void;
  /** Jitter source, `Math.random` by default. */
  random?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
};

export type WsManager = {
  start(): void;
  /** Reconnect now if the socket is down (tab visible again, back online). */
  revive(): void;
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

  let socket: WebSocketLike | null = null;
  let status: WsStatus = 'idle';
  let attempt = 0;
  let everOpened = false;
  let pingTimer: unknown = null;
  let retryTimer: unknown = null;

  function setStatus(next: WsStatus) {
    if (status === next) return;
    status = next;
    options.onStatus?.(next);
  }

  function clearTimers() {
    if (pingTimer !== null) clearI(pingTimer);
    if (retryTimer !== null) clearT(retryTimer);
    pingTimer = null;
    retryTimer = null;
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
      options.onInvalidFrame?.(raw, 'not a known event');
      return;
    }
    options.onEvent(parsed.data);
  }

  function scheduleReconnect() {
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
      const reconnected = everOpened;
      everOpened = true;
      attempt = 0;
      setStatus('open');
      pingTimer = setI(() => {
        if (ws.readyState === OPEN) ws.send(JSON.stringify({ type: 'ping' }));
      }, PING_INTERVAL_MS);
      if (reconnected) options.invalidateAll();
    };
    ws.onmessage = (ev) => {
      if (socket === ws) onMessage(ev.data);
    };
    ws.onerror = () => {
      // A close event always follows; reconnecting is decided there.
    };
    ws.onclose = (ev) => {
      if (socket !== ws) return;
      socket = null;
      clearTimers();
      if (status === 'stopped') return;
      if (WS_STOP_CODES.includes(ev.code)) {
        setStatus('stopped');
        return;
      }
      scheduleReconnect();
    };
  }

  return {
    start() {
      if (status !== 'idle') return;
      connect();
    },
    revive() {
      if (status !== 'reconnecting' || socket) return;
      clearTimers();
      attempt = 0;
      connect();
    },
    stop() {
      setStatus('stopped');
      clearTimers();
      const ws = socket;
      socket = null;
      ws?.close(1000, 'logout');
    },
    get status() {
      return status;
    },
  };
}
