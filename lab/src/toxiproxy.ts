import { randomBytes } from 'node:crypto';
import { lab } from './constants.ts';

async function api(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(lab.toxiproxyApi + path, {
    ...init,
    headers: { 'content-type': 'application/json' },
  });
  if (!res.ok)
    throw new Error(`toxiproxy ${init?.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? undefined : res.json();
}

const proxyPath = (name: string) => `/proxies/${name}`;

async function addToxic(name: string, toxic: object): Promise<void> {
  await api(`${proxyPath(name)}/toxics`, { method: 'POST', body: JSON.stringify(toxic) });
}

/** Cut the connection: existing sockets are dropped, new ones are refused, until `heal`. */
export async function cut(name = 'imap'): Promise<void> {
  await api(proxyPath(name), { method: 'POST', body: JSON.stringify({ enabled: false }) });
}

/** Delay every chunk by `ms` in both directions. */
export async function latency(ms: number, name = 'imap', jitter = 0): Promise<void> {
  for (const stream of ['downstream', 'upstream']) {
    await addToxic(name, {
      name: `latency_${stream}`,
      type: 'latency',
      stream,
      attributes: { latency: ms, jitter },
    });
  }
}

/** Let no more than `kbPerSecond` KB/s through, in both directions. */
export async function bandwidth(kbPerSecond: number, name = 'imap'): Promise<void> {
  for (const stream of ['downstream', 'upstream']) {
    await addToxic(name, {
      name: `bandwidth_${stream}`,
      type: 'bandwidth',
      stream,
      attributes: { rate: kbPerSecond },
    });
  }
}

/** Freeze: the socket stays open but no byte goes through, the way a dead NAT entry does. */
export async function hang(name = 'imap'): Promise<void> {
  for (const stream of ['downstream', 'upstream']) {
    await addToxic(name, { name: `hang_${stream}`, type: 'timeout', stream, attributes: { timeout: 0 } });
  }
}

/** Remove every toxic and re-enable the proxy. Call it after each test. */
export async function heal(name = 'imap'): Promise<void> {
  const toxics = (await api(`${proxyPath(name)}/toxics`)) as { name: string }[];
  for (const t of toxics) await api(`${proxyPath(name)}/toxics/${t.name}`, { method: 'DELETE' });
  await api(proxyPath(name), { method: 'POST', body: JSON.stringify({ enabled: true }) });
}

/** A proxy a test file made for itself: its own name and port, so nobody else's toxics touch it. */
export interface LabProxy {
  readonly name: string;
  /** Host port that leads to Dovecot through this proxy. */
  readonly port: number;
  cut(): Promise<void>;
  hang(): Promise<void>;
  latency(ms: number, jitter?: number): Promise<void>;
  bandwidth(kbPerSecond: number): Promise<void>;
  heal(): Promise<void>;
  /** Delete the proxy. Safe to call twice; call it in `afterAll`, which runs even when a test failed. */
  remove(): Promise<void>;
}

/**
 * Create a proxy to Dovecot under a unique name, on a free port of the published range. The shared `imap`
 * proxy (port 1144) is for hand use: a test that changes it breaks every other run in parallel. `upstream`: another
 * server of the lab, as Toxiproxy's container sees it.
 */
export async function createProxy(prefix = 'imap', upstream: string = lab.proxyUpstream): Promise<LabProxy> {
  const { from, to } = lab.proxyPorts;
  for (let attempt = 0; attempt < 40; attempt++) {
    const name = `${prefix}-${process.pid}-${randomBytes(4).toString('hex')}`;
    const port = from + Math.floor(Math.random() * (to - from + 1));
    const res = await fetch(`${lab.toxiproxyApi}/proxies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, listen: `[::]:${port}`, upstream, enabled: true }),
    });
    if (res.ok) {
      return {
        name,
        port,
        cut: () => cut(name),
        hang: () => hang(name),
        latency: (ms, jitter) => latency(ms, name, jitter),
        bandwidth: (kbPerSecond) => bandwidth(kbPerSecond, name),
        heal: () => heal(name),
        remove: async () => {
          const del = await fetch(`${lab.toxiproxyApi}/proxies/${name}`, { method: 'DELETE' });
          if (!del.ok && del.status !== 404) throw new Error(`toxiproxy DELETE ${name}: ${del.status}`);
        },
      };
    }
    // another run took that port: try another one
    if (res.status !== 409 && res.status !== 500) {
      throw new Error(`toxiproxy POST /proxies: ${res.status} ${await res.text()}`);
    }
  }
  throw new Error(`no free proxy port in ${from}-${to}`);
}
