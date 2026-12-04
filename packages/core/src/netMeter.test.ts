import { afterEach, describe, expect, it, vi } from 'vitest';
import { NetMeter } from './netMeter.ts';

describe('NetMeter', () => {
  afterEach(() => vi.useRealTimers());

  it('adds up per kind and per scope, and a reset starts a new window', () => {
    let t = 1000;
    const m = new NetMeter(() => t);
    m.count('imap', 'mail.example.org/a1', 'connect');
    m.count('imap', 'mail.example.org/a1', 'STATUS', 3);
    m.count('imap', 'mail.example.org/a2', 'STATUS');
    m.count('dav', 'dav.example.org', 'PROPFIND');
    t = 61_000;
    const s = m.summary(true);
    expect(s.windowMs).toBe(60_000);
    expect(s.totals.imap).toEqual({ connect: 1, STATUS: 4 });
    expect(s.scopes.imap?.['mail.example.org/a1']).toEqual({ connect: 1, STATUS: 3 });
    expect(s.totals.dav).toEqual({ PROPFIND: 1 });
    expect(m.summary().totals).toEqual({});
  });

  it('lists the busiest scopes and adds up the rest', () => {
    const m = new NetMeter();
    for (let i = 0; i < 30; i++) m.count('https', `h${i}.example`, 'GET', i + 1);
    const scopes = m.summary().scopes.https ?? {};
    expect(Object.keys(scopes)).toHaveLength(26);
    expect(scopes['h29.example']).toEqual({ GET: 30 });
    expect(scopes['others (5)']).toEqual({ GET: 1 + 2 + 3 + 4 + 5 });
  });

  it('logs only windows that counted something', () => {
    vi.useFakeTimers();
    const info = vi.fn();
    const m = new NetMeter();
    m.start({ info } as never, 60_000);
    vi.advanceTimersByTime(60_000);
    expect(info).not.toHaveBeenCalled();
    m.count('smtp', 'smtp.example.org', 'session');
    vi.advanceTimersByTime(60_000);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]?.[0].net.totals.smtp).toEqual({ session: 1 });
    m.stop();
  });
});
