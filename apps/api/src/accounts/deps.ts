// Everything the accounts routes depend on besides the engine and the bus, gathered so that tests inject
// a Map store, a fake DNS and a fake fetch (no network, no database) and production injects the real ones.
import { promises as dnsPromises } from 'node:dns';
import { envFlag } from '../config.ts';
import type { DiscoveryDns } from './autodiscover.ts';
import type { HostResolver } from './hosts.ts';
import { type AccountProber, createAccountProber } from './probe.ts';
import { type FetchText, fetchTextSafe } from './safeFetch.ts';
import type { AccountStore } from './store.ts';
import { ConnectionPolicy, RateLimiter } from './support.ts';

export type AccountsDeps = {
  store: AccountStore;
  /** `ENCRYPTION_KEY`: 64 hex characters. Without a valid one, saving a password fails (never in clear). */
  encryptionKey: string;
  /** `ALLOW_NONSTANDARD_PORTS=true` (anyPortFromEnv): any port is accepted, like `allow_nonstandard_ports`. */
  allowAnyPort: boolean;
  policy: ConnectionPolicy;
  resolveHost: HostResolver;
  discoveryDns: DiscoveryDns;
  fetchText: FetchText;
  rateLimiter: RateLimiter;
  /** `reconnect?wait=1`: how long to wait, and how often to look at the engine. */
  reconnect: { waitMs: number; pollMs: number };
  /** `accounts.test`: one IMAP login and one SMTP AUTH on settings that are not saved. */
  prober: AccountProber;
  /** `accounts.test`: the whole test is bounded by this (both servers are tried in parallel). */
  testTimeoutMs: number;
  /**
   * Address verification reads its own code back from the account's INBOX (accounts/autoVerify.ts): how many
   * times to look and how long to wait between looks. `attempts: 0` turns it off (manual code only).
   * `track` receives each background run (tests await them).
   */
  autoVerify: {
    attempts: number;
    pollMs: number;
    sleep: (ms: number) => Promise<void>;
    track?: (run: Promise<unknown>) => void;
  };
};

/**
 * `ALLOW_NONSTANDARD_PORTS` (exactly `1` or `true`). Not `ALLOW_PRIVATE_IMAP_HOSTS`: allowing private hosts
 * does not open every port on them.
 */
export const anyPortFromEnv = (env: Record<string, string | undefined>): boolean =>
  envFlag(env.ALLOW_NONSTANDARD_PORTS);

/** A host's A and AAAA records, falling back to the system resolver (which also reads /etc/hosts). */
export const resolveHostSystem: HostResolver = async (host) => {
  const [v4, v6] = await Promise.all([
    dnsPromises.resolve4(host).catch(() => [] as string[]),
    dnsPromises.resolve6(host).catch(() => [] as string[]),
  ]);
  if (v4.length || v6.length) return [...v4, ...v6];
  const looked = await dnsPromises.lookup(host, { all: true, verbatim: true }).catch(() => []);
  return looked.map((a) => a.address);
};

export function systemDiscoveryDns(): DiscoveryDns {
  const r = new dnsPromises.Resolver({ timeout: 3000, tries: 2 });
  return {
    resolveSrv: (n) => r.resolveSrv(n),
    resolveMx: (n) => r.resolveMx(n),
    resolveTxt: (n) => r.resolveTxt(n),
    resolve4: (n) => r.resolve4(n),
    resolve6: (n) => r.resolve6(n),
    resolveCname: (n) => r.resolveCname(n),
  };
}

export function createAccountsDeps(opts: {
  store: AccountStore;
  encryptionKey: string;
  allowAnyPort?: boolean;
}): AccountsDeps {
  return {
    store: opts.store,
    encryptionKey: opts.encryptionKey,
    allowAnyPort: opts.allowAnyPort ?? false,
    policy: new ConnectionPolicy(() => opts.store.connectionSettings()),
    resolveHost: resolveHostSystem,
    discoveryDns: systemDiscoveryDns(),
    fetchText: fetchTextSafe,
    rateLimiter: new RateLimiter(),
    reconnect: { waitMs: 20_000, pollMs: 250 },
    prober: createAccountProber(),
    testTimeoutMs: 20_000,
    autoVerify: { attempts: 15, pollMs: 8_000, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
  };
}
