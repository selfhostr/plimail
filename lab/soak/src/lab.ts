// The soak stack (compose.yml): addresses, raw IMAP sessions, Toxiproxy, and what the process holds open.
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import type { Database } from '@plimail/core';
import { ImapFlow } from 'imapflow';
import type { FolderState } from './checks.ts';

/** Where a soak stack listens. The scale stack (compose.scale.yml) uses its own ports and 50 proxies. */
export type StackPorts = {
  imap: number;
  toxiproxy: number;
  proxyBase: number;
  postgres: number;
  accounts: number;
};

export const STACKS: Record<'default' | 'scale', StackPorts> = {
  default: { imap: 1153, toxiproxy: 8484, proxyBase: 11601, postgres: 5444, accounts: 10 },
  scale: { imap: 2153, toxiproxy: 9484, proxyBase: 12601, postgres: 6444, accounts: 50 },
};

export const soak = {
  host: '127.0.0.1',
  imapPort: 1153,
  toxiproxyApi: 'http://127.0.0.1:8484',
  postgresUrl: 'postgres://plimail:plimail@127.0.0.1:5444/plimail',
  password: 'test',
  maxAccounts: 10,
  proxyBase: 11601,
  user: (i: number) => `soak${String(i + 1).padStart(2, '0')}`,
  /** Each account goes through its own proxy, so a fault hits one account and not its neighbours. */
  proxy: (i: number) => ({ name: `soak${String(i + 1).padStart(2, '0')}`, port: soak.proxyBase + i }),
};

/** Points the soak at a stack; called once, before anything connects. */
export function useStack(p: StackPorts): void {
  soak.imapPort = p.imap;
  soak.toxiproxyApi = `http://127.0.0.1:${p.toxiproxy}`;
  soak.postgresUrl = `postgres://plimail:plimail@127.0.0.1:${p.postgres}/plimail`;
  soak.maxAccounts = p.accounts;
  soak.proxyBase = p.proxyBase;
}

/** A session straight to Dovecot, past Toxiproxy: the other device, or the soak's own checker. */
export async function directClient(user: string): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: soak.host,
    port: soak.imapPort,
    secure: false,
    doSTARTTLS: false,
    auth: { user, pass: soak.password },
    logger: false,
  });
  client.on('error', () => {});
  await client.connect();
  return client;
}

async function toxi(path: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(soak.toxiproxyApi + path, {
    ...init,
    headers: { 'content-type': 'application/json' },
  });
  if (!res.ok)
    throw new Error(`toxiproxy ${init?.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? undefined : res.json();
}

export type FaultKind = 'cut' | 'latency' | 'hang';

export async function inject(proxy: string, kind: FaultKind, latencyMs = 0): Promise<void> {
  if (kind === 'cut') {
    await toxi(`/proxies/${proxy}`, { method: 'POST', body: JSON.stringify({ enabled: false }) });
    return;
  }
  for (const stream of ['downstream', 'upstream']) {
    const toxic =
      kind === 'latency'
        ? {
            name: `latency_${stream}`,
            type: 'latency',
            stream,
            attributes: { latency: latencyMs, jitter: 0 },
          }
        : { name: `hang_${stream}`, type: 'timeout', stream, attributes: { timeout: 0 } };
    await toxi(`/proxies/${proxy}/toxics`, { method: 'POST', body: JSON.stringify(toxic) });
  }
}

/** Creates the account's proxy when the stack's config file does not list it (the scale stack has none). */
export async function ensureProxy(i: number): Promise<void> {
  const p = soak.proxy(i);
  const res = await fetch(`${soak.toxiproxyApi}/proxies/${p.name}`);
  if (res.ok) return;
  await toxi('/proxies', {
    method: 'POST',
    body: JSON.stringify({ name: p.name, listen: `[::]:${p.port}`, upstream: 'dovecot:143', enabled: true }),
  });
}

export async function heal(proxy: string): Promise<void> {
  const toxics = (await toxi(`/proxies/${proxy}/toxics`)) as { name: string }[];
  for (const t of toxics) await toxi(`/proxies/${proxy}/toxics/${t.name}`, { method: 'DELETE' });
  await toxi(`/proxies/${proxy}`, { method: 'POST', body: JSON.stringify({ enabled: true }) });
}

/** UIDs, \Seen and \Flagged of every selectable folder, as Dovecot has them now. */
export async function serverState(client: ImapFlow): Promise<Map<string, FolderState>> {
  const out = new Map<string, FolderState>();
  for (const box of await client.list()) {
    if (box.flags.has('\\Noselect') || box.flags.has('\\NonExistent')) continue;
    const lock = await client.getMailboxLock(box.path);
    try {
      const uids: number[] = [];
      const seen: number[] = [];
      const flagged: number[] = [];
      if (client.mailbox && client.mailbox.exists > 0) {
        for await (const m of client.fetch('1:*', { uid: true, flags: true })) {
          uids.push(m.uid);
          if (m.flags?.has('\\Seen')) seen.push(m.uid);
          if (m.flags?.has('\\Flagged')) flagged.push(m.uid);
        }
      }
      out.set(box.path, { uids, seen, flagged });
    } finally {
      lock.release();
    }
  }
  return out;
}

/** The same, from the engine's rows. */
export async function cacheState(db: Database, accountId: string): Promise<Map<string, FolderState>> {
  const rows = await db
    .selectFrom('messages')
    .select(['folder', 'uid', 'is_read', 'is_starred'])
    .where('account_id', '=', accountId)
    .execute();
  const out = new Map<string, FolderState>();
  for (const r of rows) {
    let f = out.get(r.folder);
    if (!f) {
      f = { uids: [], seen: [], flagged: [] };
      out.set(r.folder, f);
    }
    const uid = Number(r.uid);
    f.uids.push(uid);
    if (r.is_read) f.seen.push(uid);
    if (r.is_starred) f.flagged.push(uid);
  }
  return out;
}

/**
 * Open sockets of this process, from /proc: all of them, and those connected to a soak proxy port per
 * account index (the engine's IMAP sessions; the soak's own sessions go straight to Dovecot).
 */
export function socketCounts(accounts: number): { total: number; engine: number[] } | null {
  try {
    const inodes = new Set<string>();
    for (const fd of readdirSync('/proc/self/fd')) {
      try {
        const m = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/self/fd/${fd}`));
        if (m?.[1]) inodes.add(m[1]);
      } catch {
        // closed while listing
      }
    }
    const engine = Array.from({ length: accounts }, () => 0);
    for (const file of ['/proc/self/net/tcp', '/proc/self/net/tcp6']) {
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n').slice(1)) {
        const cols = line.trim().split(/\s+/);
        const remote = cols[2];
        const inode = cols[9];
        if (!remote || !inode || !inodes.has(inode)) continue;
        const port = Number.parseInt(remote.split(':')[1] ?? '', 16);
        const i = port - soak.proxy(0).port;
        if (i >= 0 && i < accounts) engine[i] = (engine[i] ?? 0) + 1;
      }
    }
    return { total: inodes.size, engine };
  } catch {
    return null;
  }
}
