import { createServer, type Server } from 'node:net';
import { ImapFlow } from 'imapflow';
import { afterEach, describe, expect, it } from 'vitest';
import { Connector, IMAP_RESPONSE_LIMITS } from './connect.ts';
import { defaultTimings } from './constants.ts';
import { TimeoutError } from './errors.ts';
import { profiles } from './profiles.ts';

// A hostile or broken server announces a literal far larger than any mail. imapflow's own defaults
// (1 GiB per literal, 2 GiB per response) would have it buffer that much per connection.
let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

function hostileServer(literalSize: number): Promise<number> {
  return new Promise((resolve) => {
    server = createServer((socket) => {
      socket.on('error', () => {});
      socket.write('* OK hostile IMAP ready\r\n');
      socket.on('data', (chunk) => {
        const tag = chunk.toString('latin1').split(' ')[0];
        // The literal never arrives: an unbounded client keeps waiting to buffer it.
        if (tag) socket.write(`* CAPABILITY {${literalSize}}\r\n`);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server?.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
}

describe('IMAP response limits', () => {
  it('refuses a literal larger than the cap as soon as it is announced', async () => {
    const port = await hostileServer(IMAP_RESPONSE_LIMITS.maxLiteralSize + 1);
    const connector = new Connector({
      factory: (o) => new ImapFlow(o),
      timings: { ...defaultTimings, connectTimeoutMs: 5_000 },
      policy: { allowPrivateHosts: true, allowInsecureTls: true },
    });
    const started = Date.now();
    const err = await connector
      .open({ host: '127.0.0.1', port, secure: false, user: 'u', pass: 'p' }, 'pool', profiles.generic)
      .then(
        () => null,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(TimeoutError);
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it('stays far below the gigabytes imapflow allows by default, above any real message', () => {
    expect(IMAP_RESPONSE_LIMITS.maxLiteralSize).toBeGreaterThanOrEqual(150 * 1024 * 1024);
    expect(IMAP_RESPONSE_LIMITS.maxLiteralSize).toBeLessThan(1024 * 1024 * 1024);
    expect(IMAP_RESPONSE_LIMITS.maxResponseSize).toBeGreaterThanOrEqual(IMAP_RESPONSE_LIMITS.maxLiteralSize);
    expect(IMAP_RESPONSE_LIMITS.maxResponseSize).toBeLessThan(1024 * 1024 * 1024);
  });
});
