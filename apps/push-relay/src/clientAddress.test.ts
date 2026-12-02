import { describe, expect, it } from 'vitest';
import { clientAddress } from './clientAddress.ts';

describe('clientAddress', () => {
  it('ignores X-Forwarded-For unless the relay sits behind a trusted proxy', () => {
    expect(clientAddress({ forwardedFor: '198.51.100.9', remote: '203.0.113.5', trustProxy: false })).toBe(
      '203.0.113.5',
    );
  });

  it('takes the entry the proxy appended, not one the client wrote', () => {
    // The client sent "X-Forwarded-For: 1.2.3.4"; the proxy appended the address it saw.
    const forwardedFor = '1.2.3.4, 203.0.113.5';
    expect(clientAddress({ forwardedFor, remote: '10.0.0.2', trustProxy: true })).toBe('203.0.113.5');
  });

  it('cannot be rotated by changing the forged entries', () => {
    const keys = new Set(
      ['1.1.1.1', '2.2.2.2', '3.3.3.3'].map((forged) =>
        clientAddress({ forwardedFor: `${forged}, 203.0.113.5`, remote: '10.0.0.2', trustProxy: true }),
      ),
    );
    expect(keys.size).toBe(1);
  });

  it('falls back to the socket address', () => {
    expect(clientAddress({ forwardedFor: undefined, remote: '203.0.113.5', trustProxy: true })).toBe(
      '203.0.113.5',
    );
    expect(clientAddress({ forwardedFor: ' , ', remote: undefined, trustProxy: true })).toBe('unknown');
  });
});

describe('clientAddress over IPv6', () => {
  const key = (remote: string) => clientAddress({ forwardedFor: undefined, remote, trustProxy: false });

  it('counts a whole /64 as one client: one host owns all of it', () => {
    expect(key('2001:db8:1:2::1')).toBe(key('2001:db8:1:2:ffff:ffff:ffff:ffff'));
    expect(key('2001:db8:1:2::1')).toBe(key('2001:0db8:0001:0002:0:0:0:abcd'));
  });

  it('keeps two /64s apart', () => {
    expect(key('2001:db8:1:2::1')).not.toBe(key('2001:db8:1:3::1'));
  });

  it('reads an IPv4-mapped address as the IPv4 address', () => {
    expect(key('::ffff:203.0.113.5')).toBe('203.0.113.5');
  });
});
