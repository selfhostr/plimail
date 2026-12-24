// A ManageSieve session for a mail account (specs/api/sieve.md#connection). The server is the account's IMAP
// host on port 4190 and the login is the account's IMAP login, decrypted here and sent only to that host,
// over TLS unless the administrator allows plain text, to a private address only when the administrator
// allows it. Sessions of one account run one after the other, so two saves cannot interleave their read and
// write of the script, and a refused login is not tried again with the same password for 10 minutes.
import { isIP } from 'node:net';
import { type Database, decrypt, FairSlots, type Logger, SlotTimeoutError } from '@plimail/core';
import {
  type Address,
  MANAGESIEVE_PORT,
  type ManageSieveOptions,
  type ManageSieveSession,
  SieveError,
  withManageSieve,
} from '@plimail/sieve';
import { sql } from 'kysely';
import type { HostResolver } from '../accounts/hosts.ts';
import type { AccountRow, ConnectionSettings } from '../accounts/store.ts';
import { createKeyedSerializer } from '../accounts/support.ts';
import { SieveReadOnlyError, sieveReadOnly } from './readOnly.ts';

/** What a session needs from the account row. */
export type SieveAccount = Pick<
  AccountRow,
  | 'id'
  | 'user_id'
  | 'email_address'
  | 'imap_host'
  | 'smtp_host'
  | 'auth_user'
  | 'auth_pass'
  | 'oauth_provider'
  | 'imap_skip_tls_verify'
>;

/**
 * The session the routes get: the client's own, except that the commands that change the server throw
 * `SieveReadOnlyError` while writes are off, before anything is sent. It is the real class behind a proxy,
 * so @plimail/sieve's helpers (`saveFilters`, which may also add an include to the user's active script)
 * go through the same lock.
 */
export type SieveSession = ManageSieveSession;

/** The ManageSieve commands that change what the server stores or runs. */
export const SIEVE_WRITE_COMMANDS: ReadonlySet<string> = new Set([
  'putScript',
  'setActive',
  'deleteScript',
  'renameScript',
]);

/** The account itself cannot be used for Sieve; nothing was sent anywhere. */
export class SieveAccountError extends Error {
  readonly code: 'oauth_unsupported' | 'no_password' | 'host_refused';
  constructor(code: SieveAccountError['code'], message: string) {
    super(message);
    this.name = 'SieveAccountError';
    this.code = code;
  }
}

/** Test and deployment knobs: production uses the defaults. */
export type SieveConnectOptions = {
  port?: number;
  timeoutMs?: number;
  /** Extra trusted CA certificates (tests). */
  ca?: ManageSieveOptions['ca'];
};

/**
 * Sessions at once, and of one user: each holds a pooled database connection for its lock (pgAccountLock), so a user
 * whose server is slow keeps one of them, never all.
 */
export const SIEVE_SESSIONS = { total: 3, perOwner: 1 };
/** How long a session waits for its place. */
const SIEVE_WAIT_MS = 60_000;

export const SIEVE_AUTH_BACKOFF_MS = 10 * 60 * 1000;

const norm = (h: string | null | undefined) => (h ?? '').trim().toLowerCase().replace(/\.+$/, '');

/** The account's password may only go to one of its own mail hosts. */
export function isAccountMailHost(
  account: Pick<AccountRow, 'imap_host' | 'smtp_host'>,
  host: string,
): boolean {
  const target = norm(host);
  return target !== '' && [account.imap_host, account.smtp_host].some((h) => norm(h) === target);
}

function guarded(session: ManageSieveSession, readOnly: () => boolean): ManageSieveSession {
  return new Proxy(session, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (typeof prop === 'string' && SIEVE_WRITE_COMMANDS.has(prop)) {
        return (...args: unknown[]) =>
          readOnly() ? Promise.reject(new SieveReadOnlyError()) : value.apply(target, args);
      }
      return value.bind(target);
    },
  });
}

export type AccountSieve = {
  run<T>(account: SieveAccount, fn: (session: SieveSession) => Promise<T>): Promise<T>;
};

export function createAccountSieve(opts: {
  encryptionKey: string;
  log: Logger;
  /** The administrator's connection settings (private hosts, plain text and skipped certificate checks). */
  settings: () => Promise<ConnectionSettings>;
  resolveHost: HostResolver;
  connect?: SieveConnectOptions;
  now?: () => number;
  readOnly?: () => boolean;
  /**
   * Holds a lock for the account across processes around each session (appSieve: a Postgres advisory lock),
   * so two API replicas never interleave their read and write of the account's scripts.
   */
  lock?: <T>(accountId: string, fn: () => Promise<T>) => Promise<T>;
}): AccountSieve {
  const now = opts.now ?? Date.now;
  const readOnly = opts.readOnly ?? (() => sieveReadOnly());
  const serialize = createKeyedSerializer();
  const slots = new FairSlots(SIEVE_SESSIONS);
  /** Account id -> the stored (encrypted) password the server refused, and when. */
  const refused = new Map<string, { pass: string; at: number }>();
  const lookup = async (host: string): Promise<Address[]> =>
    (await opts.resolveHost(host)).map((address) => ({ address, family: isIP(address) || 4 }));

  return {
    async run(account, fn) {
      if (account.oauth_provider) {
        throw new SieveAccountError(
          'oauth_unsupported',
          'Server filters need an account that signs in with a password',
        );
      }
      const stored = account.auth_pass;
      if (!stored) throw new SieveAccountError('no_password', 'This account has no stored password');
      const host = account.imap_host?.trim() ?? '';
      if (!host || !isAccountMailHost(account, host)) {
        throw new SieveAccountError('host_refused', "The account's password is only sent to its own servers");
      }
      const locked = opts.lock ?? (<T>(_id: string, fn: () => Promise<T>) => fn());
      const session = () =>
        locked(account.id, async () => {
          const failed = refused.get(account.id);
          if (failed && failed.pass === stored && now() - failed.at < SIEVE_AUTH_BACKOFF_MS) {
            throw new SieveError(
              'auth_failed',
              'The server refused the login a moment ago; not trying again yet',
            );
          }
          const pass = decrypt(stored, opts.encryptionKey, opts.log);
          if (!pass) throw new SieveAccountError('no_password', 'The stored password could not be read');
          const settings = await opts.settings();
          const options: ManageSieveOptions = {
            host,
            port: opts.connect?.port ?? MANAGESIEVE_PORT,
            user: account.auth_user || account.email_address,
            pass,
            policy: {
              allowInsecureTls: settings.allowInsecureTls,
              allowPrivateHosts: settings.allowPrivateHosts,
            },
            skipTlsVerify: account.imap_skip_tls_verify,
            lookup,
            ...(opts.connect?.timeoutMs ? { timeoutMs: opts.connect.timeoutMs } : {}),
            ...(opts.connect?.ca ? { ca: opts.connect.ca } : {}),
          };
          try {
            return await withManageSieve(options, (session) => fn(guarded(session, readOnly)));
          } catch (err) {
            if (err instanceof SieveError && err.code === 'auth_failed') {
              refused.set(account.id, { pass: stored, at: now() });
            }
            throw err;
          }
        });
      return serialize(account.id, async () => {
        try {
          return await slots.run(account.user_id, session, SIEVE_WAIT_MS);
        } catch (err) {
          if (err instanceof SlotTimeoutError)
            throw new SieveError('timeout', 'Too many server filter sessions at the same time');
          throw err;
        }
      });
    },
  };
}

const shared = new WeakMap<object, AccountSieve>();

/**
 * The one AccountSieve of an app (its deps object): the server filters routes and the out-of-office reply
 * share it, so their sessions with one account still run one after the other.
 */
export function accountSieveOf(
  key: object,
  build: () => Parameters<typeof createAccountSieve>[0],
): AccountSieve {
  let sieve = shared.get(key);
  if (!sieve) {
    sieve = createAccountSieve(build());
    shared.set(key, sieve);
  }
  return sieve;
}

/** The app's AccountSieve, built from its deps on first use. */
export function appSieve(deps: {
  db?: Database;
  mailAccounts: {
    encryptionKey: string;
    policy: { get(): Promise<ConnectionSettings> };
    resolveHost: HostResolver;
  };
  log: Logger;
  sieve?: SieveConnectOptions | undefined;
}): AccountSieve {
  return accountSieveOf(deps, () => ({
    encryptionKey: deps.mailAccounts.encryptionKey,
    log: deps.log,
    settings: () => deps.mailAccounts.policy.get(),
    resolveHost: (host) => deps.mailAccounts.resolveHost(host),
    ...(deps.sieve ? { connect: deps.sieve } : {}),
    ...(deps.db ? { lock: pgAccountLock(deps.db) } : {}),
  }));
}

/** Key space of the Sieve session lock (the second key is the account). */
const SIEVE_LOCK = 7_361_206;

/**
 * A session-level Postgres advisory lock per account, held on one pooled connection for the whole ManageSieve
 * session and released on it (a process that dies releases it with its connection).
 */
export function pgAccountLock(db: Database) {
  return <T>(accountId: string, fn: () => Promise<T>): Promise<T> =>
    db.connection().execute(async (conn) => {
      await sql`SELECT pg_advisory_lock(${SIEVE_LOCK}, hashtext(${accountId}))`.execute(conn);
      try {
        return await fn();
      } finally {
        await sql`SELECT pg_advisory_unlock(${SIEVE_LOCK}, hashtext(${accountId}))`
          .execute(conn)
          .catch(() => {});
      }
    });
}
