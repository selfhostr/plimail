import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKOFF_MAX_MS,
  backoffDelay,
  createWsManager,
  PING_INTERVAL_MS,
  PROBE_TIMEOUT_MS,
  STALE_AFTER_MS,
  type WebSocketLike,
  type WsManagerOptions,
} from './ws.ts';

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
  drop(code = 1006, reason = '') {
    this.readyState = 3;
    this.onclose?.({ code, reason });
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

function setup(over: Partial<WsManagerOptions> = {}) {
  const onEvent = vi.fn();
  const invalidateAll = vi.fn();
  const onInvalidFrame = vi.fn();
  const onSessionRefused = vi.fn();
  const statuses: string[] = [];
  const manager = createWsManager({
    url: 'ws://app/ws',
    createSocket: (url) => new FakeSocket(url),
    onEvent,
    invalidateAll,
    onInvalidFrame,
    onSessionRefused,
    onStatus: (s) => statuses.push(s),
    random: () => 1,
    ...over,
  });
  return { manager, onEvent, invalidateAll, onInvalidFrame, onSessionRefused, statuses };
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

  describe('values a later server added', () => {
    const later = [
      { type: 'notification', id: 'n1', kind: 'later_kind' },
      { type: 'chat', kind: 'later_kind', conversationId: 'c1' },
      { type: 'accounts_changed', kind: 'later_kind' },
      { type: 'account_error', accountId: 'a1', error: 'refused', code: 'later_code' },
      { type: 'chat', kind: 'presence', presence: { userId: 'u1', status: 'later_status', source: 'auto' } },
    ];
    const receive = (frames: unknown[], over?: Partial<WsManagerOptions>) => {
      const s = setup(over);
      s.manager.start();
      last().open();
      for (const f of frames) last().receive(f);
      return s;
    };

    it('are refused by default, as in our own tests', () => {
      const { onEvent, onInvalidFrame } = receive(later);
      expect(onEvent).not.toHaveBeenCalled();
      expect(onInvalidFrame).toHaveBeenCalledTimes(later.length);
    });

    it('leave the event applied in the shipped client', () => {
      const { onEvent, onInvalidFrame } = receive(later, { unknownValues: 'apply' });
      expect(onEvent.mock.calls.map(([e]) => e)).toEqual(later);
      expect(onInvalidFrame).not.toHaveBeenCalled();
    });

    it('do not let through an unknown type, a missing field or a wrong one', () => {
      const wrong = [
        { type: 'later_type' },
        { type: 'notification', id: 'n1' },
        { type: 'notification', kind: 'later_kind' },
        { type: 'notification', id: 'n1', kind: 3 },
        { type: 'account_error', accountId: 1, error: 'refused', code: 'later_code' },
      ];
      const { onEvent, onInvalidFrame } = receive(wrong, { unknownValues: 'apply' });
      expect(onEvent).not.toHaveBeenCalled();
      expect(onInvalidFrame).toHaveBeenCalledTimes(wrong.length);
    });
  });

  it('reconnects with growing backoff and invalidates every query once the server accepts again', () => {
    const { manager, invalidateAll, statuses } = setup();
    manager.start();
    last().open();
    last().receive({ type: 'connected' });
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
    last().receive({ type: 'connected' });
    expect(invalidateAll).toHaveBeenCalledTimes(1);
    expect(statuses).toEqual(['connecting', 'open', 'reconnecting', 'open']);

    last().drop(); // the backoff starts again from 1 s after the server accepted the session
    vi.advanceTimersByTime(1000);
    last().open();
    last().receive({ type: 'connected' });
    expect(invalidateAll).toHaveBeenCalledTimes(2);
  });

  it("catches up on the server's connected frame, not on open: events before it are not sent to the socket", () => {
    const { manager, invalidateAll, onEvent } = setup();
    manager.start();
    last().open();
    last().receive({ type: 'connected' });
    last().drop();
    vi.advanceTimersByTime(1000);
    last().open();
    // The server is still checking the session: a refetch now could miss what happens until `connected`.
    expect(invalidateAll).not.toHaveBeenCalled();
    last().receive({ type: 'connected' });
    expect(invalidateAll).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenLastCalledWith({ type: 'connected' });
  });

  it('catches up when the first connection only succeeds after failed attempts', () => {
    const { manager, invalidateAll } = setup();
    manager.start();
    last().drop(); // the server is restarting while the page loads its data
    vi.advanceTimersByTime(1000);
    last().open();
    last().receive({ type: 'connected' });
    expect(invalidateAll).toHaveBeenCalledTimes(1);
  });

  it('does not catch up on the first connect when nothing failed', () => {
    const { manager, invalidateAll } = setup();
    manager.start();
    last().open();
    last().receive({ type: 'connected' });
    expect(invalidateAll).not.toHaveBeenCalled();
  });

  it('keeps backing off when the server opens sockets then refuses the session', () => {
    const { manager, invalidateAll } = setup();
    manager.start();
    for (const wait of [1000, 2000, 4000, 8000]) {
      last().open();
      last().drop(1008); // locked or signed out: refused after the upgrade
      const before = FakeSocket.all.length;
      vi.advanceTimersByTime(wait - 1);
      expect(FakeSocket.all).toHaveLength(before);
      vi.advanceTimersByTime(1);
      expect(FakeSocket.all).toHaveLength(before + 1);
    }
    expect(invalidateAll).not.toHaveBeenCalled();
  });

  it('says at once that the session was ended or locked elsewhere, and only then', () => {
    const { manager, onSessionRefused } = setup();
    manager.start();
    const close = (code: number, reason: string) => {
      last().open();
      last().receive({ type: 'connected' });
      last().drop(code, reason);
      vi.advanceTimersByTime(1_000);
    };
    close(1006, '');
    close(1001, 'restart');
    close(1008, 'Forbidden');
    expect(onSessionRefused).not.toHaveBeenCalled();
    close(1008, 'Unauthorized');
    expect(onSessionRefused).toHaveBeenCalledTimes(1);
    close(1008, 'Locked');
    expect(onSessionRefused).toHaveBeenCalledTimes(2);
  });

  it('replaces an open socket that has received nothing for 75 s, and catches up', () => {
    const { manager, invalidateAll } = setup();
    manager.start();
    const dead = last();
    dead.open();
    dead.receive({ type: 'connected' });
    vi.advanceTimersByTime(STALE_AFTER_MS - 1);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(PING_INTERVAL_MS);
    expect(FakeSocket.all).toHaveLength(2);
    expect(dead.closed?.code).toBe(4000);
    dead.drop(); // its close event comes late, if ever: it must not start a third socket
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(2);
    last().open();
    last().receive({ type: 'connected' });
    expect(invalidateAll).toHaveBeenCalledTimes(1);
  });

  it('keeps an open socket that answers its pings', () => {
    const { manager } = setup();
    manager.start();
    last().open();
    last().receive({ type: 'connected' });
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(PING_INTERVAL_MS);
      last().receive({ type: 'pong' });
    }
    expect(FakeSocket.all).toHaveLength(1);
    expect(manager.status).toBe('open');
  });

  it('revive() pings an open socket and replaces it when no answer comes within 8 s', () => {
    const { manager } = setup();
    manager.start();
    const s = last();
    s.open();
    s.receive({ type: 'connected' });
    manager.revive();
    expect(s.sent).toEqual(['{"type":"ping"}']);
    s.receive({ type: 'pong' });
    vi.advanceTimersByTime(PROBE_TIMEOUT_MS);
    expect(FakeSocket.all).toHaveLength(1);

    manager.revive(); // back from sleep: the socket says open but the connection is gone
    vi.advanceTimersByTime(PROBE_TIMEOUT_MS - 1);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(2);
    expect(s.closed?.code).toBe(4000);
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

  it('sends a client frame only on a socket the server accepted', () => {
    const { manager, onEvent } = setup();
    const frame = { type: 'activity', visible: true, conversationId: null } as const;
    expect(manager.send(frame)).toBe(false);
    manager.start();
    expect(manager.send(frame)).toBe(false);
    last().open();
    // Open is not enough: the server checks the session after the upgrade.
    expect(manager.send(frame)).toBe(false);
    expect(last().sent).toEqual([]);
    last().receive({ type: 'connected' });
    // The event reaches the page after the socket is ready, so the page can answer it at once.
    expect(onEvent).toHaveBeenCalledWith({ type: 'connected' });
    expect(manager.send(frame)).toBe(true);
    expect(last().sent).toEqual([JSON.stringify(frame)]);
    last().drop();
    expect(manager.send(frame)).toBe(false);
    vi.advanceTimersByTime(1000);
    last().open();
    expect(manager.send(frame)).toBe(false);
    last().receive({ type: 'connected' });
    expect(manager.send(frame)).toBe(true);
  });
});
