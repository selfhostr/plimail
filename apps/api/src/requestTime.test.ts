import { createServer, type Server } from 'node:http';
import { type AddressInfo, connect } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { liftRequestTime, limitRequestTime } from './requestTime.ts';

let server: Server;
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

/** A server that reads the body whole, then says its length. `/free` lifts the limit; `/early` answers at once. */
async function start(ms: number): Promise<number> {
  server = createServer((req, res) => {
    if (req.url === '/free') liftRequestTime(req);
    if (req.url === '/early') {
      res.end('early');
      return;
    }
    let n = 0;
    req.on('data', (d: Buffer) => {
      n += d.length;
    });
    req.on('end', () => res.end(`got ${n}`));
    req.on('error', () => {});
  });
  limitRequestTime(server, ms);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return (server.address() as AddressInfo).port;
}

/** Sends six bytes, one each `every` ms, and returns all that came back until the connection closed. */
function slowly(port: number, path: string, every: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    let got = '';
    socket.on('data', (d) => {
      got += d.toString();
      if (got.includes('got 6')) socket.end();
    });
    socket.on('error', () => {});
    socket.on('close', () => resolve(got));
    socket.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Length: 6\r\n\r\n`);
    let sent = 0;
    const timer = setInterval(() => {
      if (sent === 6 || socket.destroyed) return clearInterval(timer);
      sent++;
      socket.write('x');
    }, every);
  });
}

describe('the time a request may take to arrive', () => {
  it('cuts a body that comes too slowly, but on the route that lifted it', async () => {
    const port = await start(200);
    expect(server.requestTimeout).toBe(0);
    expect(server.headersTimeout).toBe(60_000);
    expect(await slowly(port, '/', 100)).toMatch(/^HTTP\/1\.1 408 /);
    expect(await slowly(port, '/free', 100)).toContain('got 6');
    expect(await slowly(port, '/', 5)).toContain('got 6');
  });

  it('also cuts the connection of a body still coming after its answer', async () => {
    const port = await start(200);
    const at = Date.now();
    expect(await slowly(port, '/early', 5_000)).toContain('early');
    expect(Date.now() - at).toBeLessThan(3_000);
  });
});
