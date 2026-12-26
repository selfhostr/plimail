// The one-click request (RFC 8058) against a local server, through the guard and the real transport: only the
// address the guard checked is rewritten to the loopback one.
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { httpsTransport, type Outbound } from './outbound.ts';
import { dkimCoversUnsubscribe, unsubscribe } from './unsubscribe.ts';

type Seen = { method: string; path: string; headers: IncomingHttpHeaders; body: string };

let server: Server;
let seen: Seen[] = [];
let respond: (path: string, res: ServerResponse) => void = () => {};

const outbound: Outbound = {
  resolve: async () => [{ address: '93.184.216.34', family: 4 }],
  transport: (req) => {
    const { port } = server.address() as AddressInfo;
    const url = new URL(`http://127.0.0.1:${port}${req.url.pathname}`);
    return httpsTransport({ ...req, url, address: { address: '127.0.0.1', family: 4 } });
  },
};

const HEADER = '<https://list.example/u>, <mailto:leave@list.example>';
const POST = 'List-Unsubscribe=One-Click';
const FAILED = {
  kind: 'fallback',
  url: 'https://list.example/u',
  mailto: 'mailto:leave@list.example',
  failed: true,
};
const run = () => unsubscribe(outbound, HEADER, POST);

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      seen.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
      respond(req.url ?? '', res);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  seen = [];
});

describe('one-click unsubscribe', () => {
  it('is done on a 2xx, with one POST that says nothing about the person', async () => {
    respond = (_, res) => res.writeHead(202).end();
    expect(await run()).toEqual({ kind: 'one-click' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', body: POST });
    expect(Object.keys(seen[0]?.headers ?? {}).sort()).toEqual([
      'connection',
      'content-length',
      'content-type',
      'host',
      'user-agent',
    ]);
  });

  it.each([301, 302, 303, 307, 308])('follows no %i redirect', async (status) => {
    respond = (path, res) =>
      path === '/u' ? res.writeHead(status, { location: '/next' }).end() : res.writeHead(200).end();
    expect(await run()).toEqual(FAILED);
    expect(seen.map((r) => r.path)).toEqual(['/u']);
  });

  it.each([400, 404, 500])('is not done on a %i', async (status) => {
    respond = (_, res) => res.writeHead(status).end();
    expect(await run()).toEqual(FAILED);
  });

  it('never reads a huge answer', async () => {
    let written = 0;
    respond = (_, res) => {
      res.writeHead(200);
      const chunk = Buffer.alloc(64 * 1024);
      const more = () => {
        while (!res.destroyed && res.write(chunk)) written += chunk.length;
      };
      res.on('drain', more);
      more();
    };
    expect(await run()).toEqual({ kind: 'one-click' });
    expect(written).toBeLessThan(64 * 1024 * 1024);
  });

  it('gives up on a server that does not answer', async () => {
    respond = () => {};
    const started = Date.now();
    expect(await run()).toEqual(FAILED);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it('sends nothing to a private address, and gives the mail instead', async () => {
    const inside: Outbound = { ...outbound, resolve: async () => [{ address: '10.0.0.9', family: 4 }] };
    expect(await unsubscribe(inside, HEADER, POST)).toEqual({ ...FAILED, url: null });
    expect(await unsubscribe(inside, '<https://list.example/u>', POST)).toEqual({
      kind: 'error',
      error: 'Unsubscribe URL not allowed',
    });
    expect(seen).toHaveLength(0);
  });

  it('connects to the address it checked, whatever the name answers next', async () => {
    let lookups = 0;
    const to: string[] = [];
    const rebinding: Outbound = {
      resolve: async () => [{ address: lookups++ === 0 ? '93.184.216.34' : '127.0.0.1', family: 4 }],
      transport: async (req) => {
        to.push(req.address.address);
        return outbound.transport(req);
      },
    };
    respond = (_, res) => res.writeHead(200).end();
    expect(await unsubscribe(rebinding, HEADER, POST)).toEqual({ kind: 'one-click' });
    expect([lookups, to]).toEqual([1, ['93.184.216.34']]);
  });

  it('sends nothing for a plain http link, an over-long one, or a mail that may not', async () => {
    const long = `<https://list.example/${'a'.repeat(2000)}>`;
    expect(await unsubscribe(outbound, '<http://list.example/u>', POST)).toMatchObject({ url: null });
    expect(await unsubscribe(outbound, long, POST)).toMatchObject({ failed: true });
    expect(await unsubscribe(outbound, HEADER, POST, { mayPost: async () => false })).toMatchObject({
      failed: false,
    });
    expect(seen).toHaveLength(0);
  });
});

describe('dkimCoversUnsubscribe', () => {
  const covers = (h: string) => dkimCoversUnsubscribe(new TextEncoder().encode(`${h}\r\nSubject: x\r\n\r\n`));
  it('wants one signature naming both headers', () => {
    expect(
      covers('DKIM-Signature: v=1; d=list.example; h=From:List-Unsubscribe:\r\n List-Unsubscribe-Post; b=x'),
    ).toBe(true);
    expect(covers('DKIM-Signature: v=1; h=from:list-unsubscribe; b=x')).toBe(false);
    expect(
      covers('DKIM-Signature: h=list-unsubscribe; b=x\r\nDKIM-Signature: h=list-unsubscribe-post; b=y'),
    ).toBe(false);
    expect(covers('X-Note: h=list-unsubscribe:list-unsubscribe-post')).toBe(false);
  });
});
