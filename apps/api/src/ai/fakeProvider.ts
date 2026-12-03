// Tests only: a fake AI provider on a local HTTP server (127.0.0.1, random port), and an Outbound that
// sends the guarded requests to it whatever host they name. No test ever reaches a real provider: the
// vendor names resolve to a documentation address from `dns`, and the socket goes to the local server.
import { createServer, type IncomingMessage, request, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Outbound, ResolvedAddress } from '../mail/outbound.ts';

export type SeenRequest = { host: string; path: string; headers: IncomingMessage['headers']; body: string };

export type FakeHandler = (req: SeenRequest, res: ServerResponse) => void | Promise<void>;

export type FakeProvider = {
  /** `http://127.0.0.1:<port>`: an operator URL for the trusted path. */
  origin: string;
  requests: SeenRequest[];
  handler: FakeHandler;
  /** Guarded requests: DNS from `dns` (a public address by default), the socket to this server. */
  outbound: Outbound;
  dns: Map<string, string[]>;
  close(): Promise<void>;
};

/** A public address the guard accepts (`example.com`'s former one): nothing connects to it. */
export const PUBLIC_TEST_ADDRESS = '93.184.216.34';

export async function startFakeProvider(): Promise<FakeProvider> {
  const fake = {
    requests: [] as SeenRequest[],
    handler: ((_req, res) => {
      res.writeHead(500).end();
    }) as FakeHandler,
    dns: new Map<string, string[]>(),
  } as FakeProvider;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const seen: SeenRequest = {
        host: String(req.headers['x-original-host'] ?? req.headers.host ?? ''),
        path: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      fake.requests.push(seen);
      Promise.resolve(fake.handler(seen, res)).catch(() => res.destroy());
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  fake.origin = `http://127.0.0.1:${port}`;
  fake.outbound = {
    resolve: async (host) => {
      const found = fake.dns.get(host) ?? [PUBLIC_TEST_ADDRESS];
      return found.map((address): ResolvedAddress => ({ address, family: address.includes(':') ? 6 : 4 }));
    },
    transport: (req) =>
      new Promise((resolve, reject) => {
        const r = request(
          {
            host: '127.0.0.1',
            port,
            method: req.method,
            path: `${req.url.pathname}${req.url.search}`,
            headers: { ...req.headers, 'x-original-host': req.url.host },
            signal: req.signal,
          },
          (res) => {
            const headers = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
              if (typeof v === 'string') headers.set(k, v);
            }
            resolve({
              status: res.statusCode ?? 0,
              headers,
              body: res as AsyncIterable<Uint8Array>,
              cancel: () => res.destroy(),
            });
          },
        );
        r.on('error', reject);
        r.end(req.body);
      }),
  };
  fake.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return fake;
}

/** Writes a JSON answer. */
export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
}

/** Writes server-sent events, one `data:` per payload (strings as is, objects as JSON). */
export function sendSse(res: ServerResponse, events: Array<{ event?: string; data: unknown }>) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) {
    const data = typeof e.data === 'string' ? e.data : JSON.stringify(e.data);
    res.write(`${e.event ? `event: ${e.event}\n` : ''}data: ${data}\n\n`);
  }
  res.end();
}

/** An OpenAI-style completion. */
export const openaiAnswer = (text: string) => ({
  choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
});

/** An OpenAI-style stream of `pieces`. */
export const openaiStream = (pieces: string[]) => [
  ...pieces.map((p) => ({ data: { choices: [{ index: 0, delta: { content: p } }] } })),
  { data: '[DONE]' },
];

/** An Anthropic Messages stream of `pieces`. */
export const anthropicStream = (pieces: string[]) => [
  { event: 'message_start', data: { type: 'message_start', message: { id: 'msg_1' } } },
  { event: 'content_block_start', data: { type: 'content_block_start', index: 0 } },
  ...pieces.map((p) => ({
    event: 'content_block_delta',
    data: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p } },
  })),
  { event: 'message_delta', data: { type: 'message_delta', delta: { stop_reason: 'end_turn' } } },
  { event: 'message_stop', data: { type: 'message_stop' } },
];
