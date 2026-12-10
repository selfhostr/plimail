import { describe, expect, it } from 'vitest';
import { logPostQuantumTls, postQuantumKeyExchangeAvailable } from './tlsPostQuantum.ts';

describe('post-quantum TLS key exchange', () => {
  // Fails when a Node or OpenSSL upgrade (or a different base image) drops X25519MLKEM768.
  it('is offered by the OpenSSL this runtime ships', () => {
    expect(postQuantumKeyExchangeAvailable()).toBe(true);
  });

  it('logs info when available', () => {
    const out: string[] = [];
    logPostQuantumTls(
      { info: (_o, m) => void out.push(`info ${m}`), warn: (_o, m) => void out.push(`warn ${m}`) },
      true,
    );
    expect(out).toEqual(['info tls post-quantum key exchange available']);
  });

  it('warns when missing', () => {
    const out: string[] = [];
    logPostQuantumTls(
      { info: (_o, m) => void out.push(`info ${m}`), warn: (_o, m) => void out.push(`warn ${m}`) },
      false,
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^warn tls post-quantum key exchange available: false/);
  });
});
