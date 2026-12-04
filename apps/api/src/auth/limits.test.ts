import { describe, expect, it } from 'vitest';
import { consumeLoginAttempt, MemoryOnceGuard, MemoryRateLimiter, rateLimitAddress } from './limits.ts';

describe('rateLimitAddress', () => {
  it('keys IPv4 as is, IPv4-mapped as IPv4, IPv6 on its /64', () => {
    expect(rateLimitAddress('203.0.113.7')).toBe('203.0.113.7');
    expect(rateLimitAddress('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(rateLimitAddress('2001:db8:1:2:3:4:5:6')).toBe('2001:db8:1:2::/64');
    expect(rateLimitAddress('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(rateLimitAddress('fe80::1%eth0')).toBe('fe80:0:0:0::/64');
    expect(rateLimitAddress('')).toBe('unknown');
  });

  it('reads every spelling of an address the same way', () => {
    expect(rateLimitAddress('::ffff:cb00:7107')).toBe('203.0.113.7');
    expect(rateLimitAddress('0:0:0:0:0:FFFF:203.0.113.7')).toBe('203.0.113.7');
    expect(rateLimitAddress('2001:DB8:1:2::9')).toBe(rateLimitAddress('2001:db8:1:2:0:0:0:1'));
    expect(rateLimitAddress('64:ff9b::203.0.113.7')).toBe('64:ff9b:0:0::/64');
  });
});

describe('MemoryRateLimiter', () => {
  it('limits after max hits in the window, and starts over after it', () => {
    let t = 0;
    const l = new MemoryRateLimiter(() => t);
    for (let i = 0; i < 3; i++) expect(l.consume('k', 3, 1000).limited).toBe(false);
    expect(l.consume('k', 3, 1000)).toEqual({ limited: true, resetMs: 1000, count: 4 });
    t = 400;
    expect(l.consume('k', 3, 1000)).toEqual({ limited: true, resetMs: 600, count: 5 });
    t = 1000;
    expect(l.consume('k', 3, 1000).limited).toBe(false);
  });

  it('hands one hit back on release, all on reset', () => {
    const l = new MemoryRateLimiter(() => 0);
    l.consume('k', 1, 1000);
    l.release('k');
    expect(l.consume('k', 1, 1000).limited).toBe(false);
    expect(l.consume('k', 1, 1000).limited).toBe(true);
    l.reset('k');
    expect(l.consume('k', 1, 1000).limited).toBe(false);
  });
});

describe('MemoryOnceGuard', () => {
  it('lets a key through once per ttl', () => {
    let t = 0;
    const g = new MemoryOnceGuard(() => t);
    expect(g.first('a', 90_000)).toBe(true);
    expect(g.first('a', 90_000)).toBe(false);
    expect(g.first('b', 90_000)).toBe(true);
    t = 90_000;
    expect(g.first('a', 90_000)).toBe(true);
  });
});

describe('consumeLoginAttempt', () => {
  it('allows 10 per account and address, and a success clears that count', () => {
    const l = new MemoryRateLimiter(() => 0);
    for (let i = 0; i < 10; i++) expect(consumeLoginAttempt(l, 'bob', '198.51.100.1').limited).toBe(false);
    expect(consumeLoginAttempt(l, 'bob', '198.51.100.1').limited).toBe(true);
    expect(consumeLoginAttempt(l, 'bob', '198.51.100.2').limited).toBe(false);
    consumeLoginAttempt(l, 'bob', '198.51.100.2').succeeded();
    expect(consumeLoginAttempt(l, 'bob', '198.51.100.2').limited).toBe(false);
  });

  it('allows 30 an hour per account from anywhere', () => {
    const l = new MemoryRateLimiter(() => 0);
    for (let i = 0; i < 30; i++) consumeLoginAttempt(l, 'eve', `198.51.100.${i}`);
    const r = consumeLoginAttempt(l, 'eve', '198.51.100.200');
    expect(r.limited).toBe(true);
    expect(r.resetMs).toBe(60 * 60 * 1000);
  });
});
