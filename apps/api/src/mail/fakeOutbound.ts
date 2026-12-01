// A fake network for tests: DNS from a table, answers by URL, every connection recorded. Nothing here
// opens a socket.
import type { Outbound, ResolvedAddress, TransportRequest } from './outbound.ts';

export type FakeReply = { status: number; headers?: Record<string, string>; body?: Uint8Array };

export type FakeNet = {
  outbound: Outbound;
  /** Every connection made, in order. */
  requests: TransportRequest[];
  dns: Map<string, string[]>;
  replies: Map<string, FakeReply | ((req: TransportRequest) => FakeReply | Promise<FakeReply>)>;
};

export function fakeOutbound(): FakeNet {
  const net: FakeNet = {
    requests: [],
    dns: new Map(),
    replies: new Map(),
    outbound: {
      resolve: async (host) => {
        const found = net.dns.get(host);
        if (!found) throw new Error('ENOTFOUND');
        return found.map((address): ResolvedAddress => ({ address, family: address.includes(':') ? 6 : 4 }));
      },
      transport: async (req) => {
        net.requests.push(req);
        const r = net.replies.get(req.url.toString());
        if (!r) throw new Error('ECONNREFUSED');
        const reply = typeof r === 'function' ? await r(req) : r;
        const body = reply.body ?? new Uint8Array();
        return {
          status: reply.status,
          headers: new Headers(reply.headers ?? {}),
          body: (async function* () {
            yield body;
          })(),
          cancel: () => {},
        };
      },
    },
  };
  return net;
}

/** The smallest valid PNG header bytes the proxy recognizes. */
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
