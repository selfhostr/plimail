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
