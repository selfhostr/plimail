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

/**
 * A proxy of the test's own on `port` (the compose file publishes 1150-1199): cutting it leaves the shared
 * `imap` proxy and every other test alone. Delete it when done.
 */
export async function createProxy(name: string, port: number, upstream = 'dovecot:143'): Promise<void> {
  await api('/proxies', {
    method: 'POST',
    body: JSON.stringify({ name, listen: `[::]:${port}`, upstream, enabled: true }),
  });
}

export async function deleteProxy(name: string): Promise<void> {
  await api(proxyPath(name), { method: 'DELETE' });
}
