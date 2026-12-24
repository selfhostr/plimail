// The one way to open an IMAP connection (SPEC.md rules 3-11).
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isBlockedAddress, isMetadataAddress, type Logger, netMeter, plainTextAllowed } from '@plimail/core';
import type { ImapFlow, ImapFlowOptions } from 'imapflow';
import type { Timings } from './constants.ts';
import {
  extractImapError,
  imapErrorForLog,
  isConnectionRefusal,
  startTlsMissing,
  TimeoutError,
} from './errors.ts';
import { limitMemory } from './memory.ts';
import { isOAuthAccount, oauthLogin, type TokenProvider } from './oauth.ts';
import { withTimeout } from './pool.ts';
import type { ProviderProfile } from './profiles.ts';
import { KeyedFairSlots } from './semaphore.ts';
import { TokenGate } from './tokenGate.ts';
import type { ClientFactory, ConnKind, HostPolicy, HostPolicySource, ImapCredentials } from './types.ts';

export type Address = { address: string; family: number };
export type Lookup = (host: string) => Promise<Address[]>;

const defaultLookup: Lookup = (host) => dnsLookup(host, { all: true, verbatim: true });

/**
 * IDLE settings of the persistent connection. `maxIdleTime` says how long one IDLE lasts;
 * `autoIdleDelay` says whether one starts at all: with a delay not strictly below the fastest sync
 * interval, every tick cancels the arming timer and IDLE never runs while mail still arrives by
 * polling, so nothing looks wrong.
 */
export function idleOptions(profile: ProviderProfile, t: Timings): Partial<ImapFlowOptions> {
  if (t.autoIdleDelayMs >= t.minSyncIntervalMs) {
    throw new Error(
      `autoIdleDelay (${t.autoIdleDelayMs} ms) must be below the fastest sync interval (${t.minSyncIntervalMs} ms) or IDLE never starts`,
    );
  }
  return {
    disableAutoIdle: false,
    autoIdleDelay: t.autoIdleDelayMs,
    maxIdleTime: profile.idleKeepaliveMs ?? t.defaultIdleKeepaliveMs,
  };
}

const MiB = 1024 * 1024;

/**
 * Caps on what one server response may make the client buffer. imapflow's defaults are 1 GiB per
 * literal and 2 GiB per response, so a hostile or broken server could exhaust the shared process with
 * a few connections. A literal is at most one whole message (fetchRaw); the largest providers accept
 * 150 MB. A line without its literals holds at most a SEARCH answer for a huge folder. What a whole command,
 * and all the connections of a user, may hold is limited in memory.ts.
 */
export const IMAP_RESPONSE_LIMITS = {
  maxLiteralSize: 256 * MiB,
  maxLineLength: 64 * MiB,
  maxResponseSize: 320 * MiB,
} as const;

/** One server to wait for: a port a firewall drops must not take the places of the one that answers. */
export const serverKey = (creds: Pick<ImapCredentials, 'host' | 'port'>): string =>
  `${creds.host.toLowerCase()}:${creds.port}`;

export type OpenOptions = {
  timeoutMs?: number;
  /** Who the OAuth token is asked for; without it an OAuth login uses the stored token and never refreshes. */
  accountId?: string;
};

export class Connector {
  /** Handshakes under way per server (see serverKey), a user never having them all. */
  readonly admission: KeyedFairSlots;
  private readonly factory: ClientFactory;
  private readonly t: Timings;
  private readonly policy: HostPolicySource;
  private readonly lookup: Lookup;
  private readonly log: Logger | undefined;
  private readonly tokens: TokenGate | undefined;

  constructor(deps: {
    factory: ClientFactory;
    timings: Timings;
    policy?: HostPolicySource;
    lookup?: Lookup;
    logger?: Logger;
    tokens?: TokenProvider;
  }) {
    this.factory = deps.factory;
    this.t = deps.timings;
    this.policy = deps.policy ?? {};
    this.lookup = deps.lookup ?? defaultLookup;
    this.log = deps.logger;
    this.tokens = deps.tokens ? new TokenGate(deps.tokens) : undefined;
    const total = deps.timings.connectConcurrencyPerHost;
    this.admission = new KeyedFairSlots({ total, perOwner: Math.max(1, total - 1) });
  }

  /** The account's OAuth token was refreshed within the last `ms` (rule 77's "fresh token"). */
  tokenRefreshedWithin(accountId: string, ms: number): boolean {
    return this.tokens?.refreshedWithin(accountId, ms) ?? false;
  }

  /** Resolves only to an authenticated client; anything else is force-closed before it throws. */
  async open(
    creds: ImapCredentials,
    kind: ConnKind,
    profile: ProviderProfile,
    opts: OpenOptions = {},
  ): Promise<ImapFlow> {
    const policy = typeof this.policy === 'function' ? await this.policy() : this.policy;
    const addresses = await this.resolve(creds.host, policy);
    if (!isOAuthAccount(creds)) return this.connectAny(creds, kind, profile, addresses, opts, policy);
    return oauthLogin(
      creds,
      { tokens: this.tokens, accountId: opts.accountId, log: this.log },
      (accessToken) => this.connectAny({ ...creds, accessToken }, kind, profile, addresses, opts, policy),
    );
  }

  private async connectAny(
    creds: ImapCredentials,
    kind: ConnKind,
    profile: ProviderProfile,
    addresses: Address[],
    opts: OpenOptions,
    policy: HostPolicy,
  ): Promise<ImapFlow> {
    const first = addresses[0] as Address;
    try {
      return await this.attempt(creds, kind, profile, first.address, opts, policy);
    } catch (err) {
      const v4 = addresses.find((a) => a.family === 4);
      const bothFamilies = v4 && addresses.some((a) => a.family === 6);
      const refused = !(err instanceof TimeoutError) && isConnectionRefusal(extractImapError(err));
      // Broken IPv6 routes time out; a refusal, auth or certificate error would fail the same way on IPv4.
      if (bothFamilies && first.family === 6 && !refused && /timeout/i.test(extractImapError(err))) {
        this.log?.warn({ host: creds.host }, 'IMAP connect timed out over IPv6, retrying over IPv4');
        return this.attempt(creds, kind, profile, v4.address, opts, policy);
      }
      throw err;
    }
  }

  private async resolve(host: string, policy: HostPolicy): Promise<Address[]> {
    const literal = isIP(host);
    const addresses = literal
      ? [{ address: host, family: literal }]
      : await withTimeout(
          this.lookup(host),
          this.t.resolveTimeoutMs,
          `IMAP host resolution timeout after ${Math.round(this.t.resolveTimeoutMs / 1000)}s`,
        );
    if (addresses.length === 0) throw new Error(`IMAP host ${host} did not resolve`);
    if (!policy.allowPrivateHosts && addresses.some((a) => isBlockedAddress(a.address))) {
      throw new Error(`IMAP host ${host} resolves to a private address`);
    }
    if (addresses.some((a) => isMetadataAddress(a.address))) {
      throw new Error(`IMAP host ${host} is not a mail server address`);
    }
    return addresses;
  }

  private async attempt(
    creds: ImapCredentials,
    kind: ConnKind,
    profile: ProviderProfile,
    address: string,
    opts: OpenOptions,
    policy: HostPolicy,
  ): Promise<ImapFlow> {
    const oauth = isOAuthAccount(creds);
    // an OAuth account never falls back to a password login
    if (oauth && !creds.accessToken) throw new Error('OAuth login without an access token');
    const hostKey = creds.host.toLowerCase();
    const owner = creds.ownerId ?? opts.accountId ?? creds.user;
    const release = await this.admission.acquire(serverKey(creds), owner);
    const servername = isIP(creds.host) ? undefined : creds.host;
    const options: ImapFlowOptions = {
      host: address,
      port: creds.port,
      secure: creds.secure,
      // A non-TLS port must upgrade (imapflow's default is opportunistic); a provider's token never goes in clear.
      ...(!creds.secure && (oauth || !plainTextAllowed(policy, creds, [address]))
        ? { doSTARTTLS: true }
        : {}),
      ...(servername ? { servername } : {}),
      auth: oauth
        ? { user: creds.user, accessToken: creds.accessToken as string }
        : { user: creds.user, pass: creds.pass ?? '' },
      logger: false,
      ...IMAP_RESPONSE_LIMITS,
      socketTimeout: this.t.socketTimeoutMs,
      tls: {
        ...(servername ? { servername } : {}),
        rejectUnauthorized: oauth || !(policy.allowInsecureTls && creds.skipTlsVerify),
      },
      ...(profile.disableIMAP4rev2 ? { disableIMAP4rev2: true } : {}),
      ...(kind === 'persistent' ? idleOptions(profile, this.t) : { disableAutoIdle: true }),
    };
    const client = this.factory(options);
    limitMemory(client, owner);
    meterCommands(client, `${hostKey}/${opts.accountId?.slice(0, 8) ?? '-'}`, kind);
    // Registered before connect() and kept for the client's life: an unhandled 'error' event
    // takes the whole process down.
    client.on('error', (err: unknown) => {
      this.log?.warn({ host: creds.host, kind, err: imapErrorForLog(err) }, 'IMAP client error');
    });
    const ms = opts.timeoutMs ?? this.t.connectTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        client.connect(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new TimeoutError(`IMAP connect timeout after ${Math.round(ms / 1000)}s`)),
            ms,
          );
        }),
      ]);
      return client;
    } catch (err) {
      // also aborts a connect still in flight; never LOGOUT, it queues behind a wedged transport
      forceClose(client);
      throw startTlsMissing(err, creds.host);
    } finally {
      clearTimeout(timer);
      release();
    }
  }
}

/**
 * Counts the connection and every command it sends (LOGIN, SELECT, STATUS, UID FETCH, IDLE, NOOP...) in the
 * process-wide net meter. imapflow sends each command through its `exec`, its own internal ones included.
 */
function meterCommands(client: ImapFlow, scope: string, kind: ConnKind): void {
  netMeter.count('imap', scope, `connect:${kind}`);
  const target = client as unknown as { exec?: (command: string, ...rest: unknown[]) => unknown };
  const exec = target.exec;
  if (typeof exec !== 'function') return;
  target.exec = function meteredExec(this: unknown, command: string, ...rest: unknown[]) {
    netMeter.count('imap', scope, command);
    return exec.call(this, command, ...rest);
  };
}

/** Closes the socket without a LOGOUT. Never throws. */
export function forceClose(client: ImapFlow): void {
  try {
    client.close();
  } catch {
    // already closed
  }
}
