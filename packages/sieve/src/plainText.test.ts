import { createServer } from 'node:net';
import { expect, it, vi } from 'vitest';

// The test server can only listen on loopback: here loopback counts as a public address.
vi.mock('@plimail/core', async (original) => ({
  ...(await original<typeof import('@plimail/core')>()),
  plainTextAllowed: (p: { allowInsecureTls?: boolean }, a: { skipTlsVerify?: boolean }) =>
    p.allowInsecureTls === true && a.skipTlsVerify === true,
}));

import { openManageSieve } from './client.ts';

it('refuses plain text to a public server when only the admin allows insecure TLS', async () => {
  const got: string[] = [];
  const server = createServer((s) => {
    s.on('data', (d) => got.push(String(d)));
    s.on('error', () => {});
    s.write('"SIEVE" "fileinto"\r\n"SASL" "PLAIN"\r\n"VERSION" "1.0"\r\nOK "ready"\r\n');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await expect(
      openManageSieve({
        host: '127.0.0.1',
        port: (server.address() as { port: number }).port,
        user: 'u',
        pass: 'p',
        policy: { allowPrivateHosts: true, allowInsecureTls: true },
        timeoutMs: 2000,
      }),
    ).rejects.toMatchObject({ code: 'no_starttls' });
    expect(got).toEqual([]);
  } finally {
    server.close();
  }
});
