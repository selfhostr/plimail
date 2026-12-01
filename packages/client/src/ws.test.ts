import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWsClient, type WebSocketLike, type WsClientOptions } from './ws.ts';

class FakeSocket implements WebSocketLike {
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: WebSocketLike['onopen'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onerror: WebSocketLike['onerror'] = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
    this.readyState = 3;
  }
  // server side
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  push(frame: unknown) {
    this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) });
  }
  drop(code = 1006, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

let sockets: FakeSocket[];
const last = () => sockets.at(-1) as FakeSocket;
const warn = vi.fn();

function client(opts: Partial<WsClientOptions> = {}) {
  return createWsClient({
    url: 'ws://x/ws',
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    random: () => 0,
    log: { warn },
    ...opts,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  warn.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('ws client: events', () => {
  it('delivers parsed events to typed and catch-all listeners', () => {
    const ws = client();
    const flags = vi.fn();
    const all = vi.fn();
    ws.on('message_flags', flags);
    ws.onEvent(all);
    ws.start();
    last().open();
    last().push({ type: 'message_flags', accountId: 'a', changes: [{ id: 'm', is_read: true }] });
    last().push({ type: 'folders_synced', accountId: 'a' });
    expect(flags).toHaveBeenCalledTimes(1);
    expect(flags.mock.calls[0]?.[0].changes[0].is_read).toBe(true);
    expect(all.mock.calls.map((c) => c[0].type)).toEqual(['message_flags', 'folders_synced']);
  });

  it('drops and logs frames that are not JSON or do not match the contract', () => {
    const ws = client();
    const all = vi.fn();
    ws.onEvent(all);
    ws.start();
    last().open();
    last().push('not json');
    last().push({ type: 'unknown_event' });
    last().push({ type: 'folder_counts' }); // accountId missing
    last().push({ type: 'pong' });
    expect(all.mock.calls.map((c) => c[0].type)).toEqual(['pong']);
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it('keeps delivering when a listener throws', () => {
    const ws = client();
    const after = vi.fn();
    ws.onEvent(() => {
      throw new Error('bad listener');
    });
    ws.onEvent(after);
    ws.start();
    last().open();
    last().push({ type: 'pong' });
    expect(after).toHaveBeenCalled();
  });

  it('unsubscribes', () => {
    const ws = client();
    const fn = vi.fn();
    const off = ws.on('pong', fn);
    ws.start();
    last().open();
    off();
    last().push({ type: 'pong' });
    expect(fn).not.toHaveBeenCalled();
  });
});

describe('ws client: heartbeat', () => {
  it('pings every interval and replaces a socket that stays silent', () => {
    const ws = client({ pingIntervalMs: 25_000, idleTimeoutMs: 75_000 });
    ws.start();
    last().open();
    vi.advanceTimersByTime(25_000);
    expect(last().sent).toEqual(['{"type":"ping"}']);
    vi.advanceTimersByTime(50_000);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(25_000);
    expect(sockets).toHaveLength(2);
    expect(sockets[0]?.closed).not.toBeNull();
  });

  it('keeps a socket that answers', () => {
    const ws = client({ pingIntervalMs: 25_000, idleTimeoutMs: 75_000 });
    ws.start();
    last().open();
    for (let i = 0; i < 8; i++) {
      vi.advanceTimersByTime(25_000);
      last().push({ type: 'pong' });
    }
    expect(sockets).toHaveLength(1);
  });

  it('revive probes an open socket and replaces it when nothing answers', () => {
    const ws = client({ reviveTimeoutMs: 8_000 });
    ws.start();
    last().open();
    ws.revive();
    expect(last().sent).toEqual(['{"type":"ping"}']);
    last().push({ type: 'pong' });
    vi.advanceTimersByTime(8_000);
    expect(sockets).toHaveLength(1);
    ws.revive();
    vi.advanceTimersByTime(8_000);
    expect(sockets).toHaveLength(2);
  });

  it('drops a socket stuck connecting', () => {
    const ws = client({ connectTimeoutMs: 15_000 });
    ws.start();
    vi.advanceTimersByTime(15_000);
    expect(ws.state().status).toBe('waiting');
  });
});

describe('ws client: reconnect', () => {
  it('backs off exponentially with jitter, capped, and resets after a stable connection', () => {
    let r = 0.5;
    const ws = client({ random: () => r, jitter: 0.3 });
    ws.start();
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const before = sockets.length;
      last().drop();
      let t = 0;
      while (sockets.length === before) {
        vi.advanceTimersByTime(1);
        t++;
      }
      waits.push(t);
    }
    // 1, 2, 4, 8, 16, 30, 30 s, each plus 15 %
    expect(waits).toEqual([1150, 2300, 4600, 9200, 18400, 34500, 34500]);
    r = 0;
    last().open();
    vi.advanceTimersByTime(10_000);
    last().drop();
    expect(ws.state().attempt).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(sockets).toHaveLength(9);
  });

  it('does not reset the backoff for a socket closed right after opening', () => {
    const ws = client();
    ws.start();
    last().drop();
    vi.advanceTimersByTime(1_000);
    last().open();
    last().drop();
    expect(ws.state().attempt).toBe(2);
  });

  it('signals reconnected on every open after the first, never on the first', () => {
    const ws = client();
    const reconnected = vi.fn();
    ws.onReconnected(reconnected);
    ws.start();
    last().open();
    expect(reconnected).not.toHaveBeenCalled();
    last().drop(1001, 'Shutting down');
    vi.advanceTimersByTime(1_000);
    last().open();
    expect(reconnected).toHaveBeenCalledTimes(1);
  });

  it('signals reconnected on a first open that came after failed attempts', () => {
    const ws = client();
    const reconnected = vi.fn();
    ws.onReconnected(reconnected);
    ws.start();
    last().drop();
    vi.advanceTimersByTime(1_000);
    last().open();
    expect(reconnected).toHaveBeenCalledTimes(1);
  });

  it('revive reconnects at once instead of waiting for the backoff', () => {
    const ws = client({ backoffBaseMs: 30_000 });
    ws.start();
    last().drop();
    expect(ws.state().status).toBe('waiting');
    ws.revive();
    expect(sockets).toHaveLength(2);
  });

  it('keeps retrying after 1008 (logout, lock) but stops for good on 4001 and 4003', () => {
    const ws = client();
    ws.start();
    last().drop(1008, 'Unauthorized');
    expect(ws.state()).toMatchObject({
      status: 'waiting',
      lastClose: { code: 1008, reason: 'Unauthorized' },
    });
    vi.advanceTimersByTime(1_000);
    last().drop(4003, 'Forbidden');
    expect(ws.state().status).toBe('stopped');
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(2);
  });

  it('stop closes the socket and never reconnects; start begins again', () => {
    const ws = client();
    ws.start();
    last().open();
    const first = last();
    ws.stop();
    expect(first.closed).toEqual({ code: 1000, reason: 'client stop' });
    first.drop(1000);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
    ws.start();
    expect(sockets).toHaveLength(2);
  });

  it('reports state with the time the connection went down', () => {
    let t = 1_000;
    const ws = client({ now: () => t });
    const states: string[] = [];
    ws.onState((s) => states.push(`${s.status}:${s.downSince}`));
    ws.start();
    last().open();
    t = 5_000;
    last().drop();
    expect(states).toEqual(['idle:null', 'connecting:1000', 'open:null', 'waiting:5000']);
  });
});
