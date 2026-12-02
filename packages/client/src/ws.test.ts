import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKOFF_MAX_MS, backoffDelay, createWsManager, PING_INTERVAL_MS, type WebSocketLike } from './ws.ts';

class FakeSocket implements WebSocketLike {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closed: { code?: number; reason?: string } | null = null;
  onopen: WebSocketLike['onopen'] = null;
  onclose: WebSocketLike['onclose'] = null;
  onmessage: WebSocketLike['onmessage'] = null;
  onerror: WebSocketLike['onerror'] = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.closed = { code, reason };
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code, reason: '' });
  }
  receive(data: unknown) {
    this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) });
  }
}

function last(): FakeSocket {
  const s = FakeSocket.all.at(-1);
  if (!s) throw new Error('no socket');
  return s;
}

function setup() {
  const onEvent = vi.fn();
  const invalidateAll = vi.fn();
  const onInvalidFrame = vi.fn();
  const statuses: string[] = [];
  const manager = createWsManager({
    url: 'ws://app/ws',
    createSocket: (url) => new FakeSocket(url),
    onEvent,
    invalidateAll,
    onInvalidFrame,
    onStatus: (s) => statuses.push(s),
    random: () => 1,
  });
  return { manager, onEvent, invalidateAll, onInvalidFrame, statuses };
}

beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('backoffDelay', () => {
  it('doubles from 1 s and caps at 30 s, jitter keeping half to all of it', () => {
    expect(backoffDelay(0, () => 1)).toBe(1000);
    expect(backoffDelay(0, () => 0)).toBe(500);
    expect(backoffDelay(3, () => 1)).toBe(8000);
    expect(backoffDelay(10, () => 1)).toBe(BACKOFF_MAX_MS);
    expect(backoffDelay(10, () => 0)).toBe(BACKOFF_MAX_MS / 2);
  });
});

describe('createWsManager', () => {
  it('connects once and pings every 25 s while open', () => {
    const { manager } = setup();
    manager.start();
    manager.start();
    expect(FakeSocket.all).toHaveLength(1);
    last().open();
    expect(manager.status).toBe('open');
    vi.advanceTimersByTime(PING_INTERVAL_MS - 1);
    expect(last().sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(last().sent).toEqual(['{"type":"ping"}']);
    vi.advanceTimersByTime(PING_INTERVAL_MS);
    expect(last().sent).toHaveLength(2);
  });

  it('applies valid events and logs, without applying, invalid frames', () => {
    const { manager, onEvent, onInvalidFrame } = setup();
    manager.start();
    last().open();
    last().receive({ type: 'folder_counts', accountId: 'a1' });
    last().receive('not json');
    last().receive({ type: 'no_such_event' });
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledWith({ type: 'folder_counts', accountId: 'a1' });
    expect(onInvalidFrame).toHaveBeenCalledTimes(2);
  });

  it('reconnects with growing backoff and invalidates every query after the reconnect, not before', () => {
    const { manager, invalidateAll, statuses } = setup();
    manager.start();
    last().open();
    expect(invalidateAll).not.toHaveBeenCalled();

    last().drop();
    expect(manager.status).toBe('reconnecting');
    vi.advanceTimersByTime(999);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(2);

    last().drop(); // the first retry fails: the next one waits 2 s
    vi.advanceTimersByTime(1999);
    expect(FakeSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(3);
    expect(invalidateAll).not.toHaveBeenCalled();

    last().open();
    expect(invalidateAll).toHaveBeenCalledTimes(1);
    expect(statuses).toEqual(['connecting', 'open', 'reconnecting', 'open']);

    last().drop(); // the backoff starts again from 1 s after a successful open
    vi.advanceTimersByTime(1000);
    last().open();
    expect(invalidateAll).toHaveBeenCalledTimes(2);
  });

  it('stops pinging once the socket is gone', () => {
    const { manager } = setup();
    manager.start();
    const first = last();
    first.open();
    first.drop();
    vi.advanceTimersByTime(PING_INTERVAL_MS * 2);
    expect(first.sent).toEqual([]);
  });

  it('does not reconnect after 4001 or 4003', () => {
    for (const code of [4001, 4003]) {
      FakeSocket.all = [];
      const { manager } = setup();
      manager.start();
      last().open();
      last().drop(code);
      vi.advanceTimersByTime(60_000);
      expect(FakeSocket.all).toHaveLength(1);
      expect(manager.status).toBe('stopped');
    }
  });

  it('revive() reconnects at once while waiting for a retry', () => {
    const { manager } = setup();
    manager.start();
    last().open();
    last().drop();
    manager.revive();
    expect(FakeSocket.all).toHaveLength(2);
    manager.revive(); // already connecting: no second socket
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('stop() closes the socket and never reconnects', () => {
    const { manager } = setup();
    manager.start();
    const s = last();
    s.open();
    manager.stop();
    expect(s.closed?.code).toBe(1000);
    s.drop(1000);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
    expect(manager.status).toBe('stopped');
  });

  it('retries when the socket cannot even be created', () => {
    let fail = true;
    const manager = createWsManager({
      url: 'ws://app/ws',
      createSocket: (url) => {
        if (fail) throw new Error('bad url');
        return new FakeSocket(url);
      },
      onEvent: () => {},
      invalidateAll: () => {},
      random: () => 1,
    });
    manager.start();
    expect(manager.status).toBe('reconnecting');
    fail = false;
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(1);
  });
});
