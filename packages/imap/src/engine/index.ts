import {
  type Config,
  type Database,
  type EventBus,
  encryptionKeyring,
  type KeyInput,
  type Logger,
} from '@plimail/core';
import type { Timings } from '../conn/constants.ts';
import { ConnectionManager, parseMaxPersistentPerHost } from '../conn/manager.ts';
import type { TokenProvider } from '../conn/oauth.ts';
import type { HostPolicySource } from '../conn/types.ts';
import type { RuleForwarder } from '../rules/index.ts';
import type { NewMessagesHook } from '../sync/exec/calendarParts.ts';
import type { BackfillTuning } from '../sync/exec/types.ts';
import { ImapMailEngine } from './engine.ts';
import { createPendingPushStore } from './pendingStore.ts';
import { createEngineStore } from './store.ts';

export {
  type ConnLike,
  CopyGoneError,
  CopyRefusedError,
  type EngineHealth,
  type EngineMarkAllReadOptions,
  type FetchBodyOptions,
  FlagsRefusedError,
  type HeadersWithFlags,
  ImapMailEngine,
  type ImapMailEngineDeps,
  type SyncOps,
} from './engine.ts';
export { MessageMismatchError, NotFoundError } from './errors.ts';
export { EngineEmitter, toEngineEvent } from './events.ts';
export { createPendingPushStore } from './pendingStore.ts';
export type { StalenessHealth } from './staleness.ts';
export {
  type AccountRow,
  createEngineStore,
  credentialsFromRow,
  type EngineStore,
  type LoadedAccount,
  type MessageAt,
} from './store.ts';

export type CreateMailEngineOptions = {
  db: Database;
  /**
   * Core's `Config` as is (`ENCRYPTION_KEY` and `ENCRYPTION_KEY_PREVIOUS`), or an explicit keyring in
   * `encryptionKey`: either way rows sealed before a rotation still decrypt.
   */
  config: EngineKeyConfig;
  log: Logger;
  /** When given, the engine publishes every event for the account's owner (then do not bridge it again). */
  bus?: EventBus;
  /**
   * The admin policy (SPEC rule 8): plain text and skipping certificate checks, private hosts. Applied
   * to every IMAP connection the engine opens (pool, IDLE, sync sessions, previews). A function is read
   * before every connect, so the caller owns caching and the env overrides. Required: `{}` is the safe
   * default (STARTTLS required, certificates checked, private hosts refused).
   */
  policy: HostPolicySource;
  /** Read for `IMAP_MAX_PERSISTENT_PER_HOST` and `IMAP_READ_ONLY`. Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Connection timings; tests shrink them. */
  timings?: Partial<Timings>;
  /** Backfill pacing for every account instead of the provider profile's. */
  backfill?: BackfillTuning;
  /** Sends the forwards of inbox rules (the SMTP side). Without it a forward fails and its message stays put. */
  ruleForwarder?: RuleForwarder;
  /**
   * New messages carrying `text/calendar` / `application/ics` parts, once per written batch and folder
   * (incremental syncs and backfill), parts read from BODYSTRUCTURE. Never awaited; a rejection is logged.
   */
  onNewMessages?: NewMessagesHook;
  /**
   * Access tokens of OAuth (Gmail, Microsoft 365) accounts, refreshed by the caller with the stored
   * refresh token. Without it OAuth accounts log in with the stored access token and never refresh.
   */
  tokens?: TokenProvider;
};

/** `Pick<Config, 'encryptionKey' | 'encryptionKeyPrevious'>`, or `{ encryptionKey: Keyring }`. */
export type EngineKeyConfig =
  | Pick<Config, 'encryptionKey' | 'encryptionKeyPrevious'>
  | { encryptionKey: KeyInput; encryptionKeyPrevious?: undefined };

/**
 * The keys the engine decrypts with. A bare key goes through core's `encryptionKeyring`, so passing the
 * whole `Config` keeps `ENCRYPTION_KEY_PREVIOUS` instead of silently dropping it; a keyring is kept as is.
 * Encryption (none in the engine today) would use the current key only.
 */
export function engineKeyring(config: EngineKeyConfig): KeyInput {
  const key = config.encryptionKey;
  if (typeof key !== 'string') return key;
  return encryptionKeyring({
    encryptionKey: key,
    ...(config.encryptionKeyPrevious ? { encryptionKeyPrevious: config.encryptionKeyPrevious } : {}),
  });
}

/** Fail-closed: a value set by mistake ("yes", "on", a typo) keeps the engine read-only. */
const readOnlyFlag = (v: string | undefined) => {
  const s = (v ?? '').trim().toLowerCase();
  return s !== '' && s !== '0' && s !== 'false';
};

/** The production engine: Postgres for accounts and cache, imapflow for the servers. */
export function createMailEngine(opts: CreateMailEngineOptions): ImapMailEngine {
  const env = opts.env ?? process.env;
  const readOnly = readOnlyFlag(env.IMAP_READ_ONLY);
  if (readOnly) opts.log.warn('IMAP_READ_ONLY: the mail engine will not change any mailbox');
  return new ImapMailEngine({
    db: opts.db,
    log: opts.log,
    store: createEngineStore(opts.db, engineKeyring(opts.config), opts.log),
    pending: createPendingPushStore(opts.db, { log: opts.log }),
    readOnly,
    ...(opts.bus ? { bus: opts.bus } : {}),
    ...(opts.backfill ? { backfill: opts.backfill } : {}),
    ...(opts.ruleForwarder ? { ruleForwarder: opts.ruleForwarder } : {}),
    ...(opts.onNewMessages ? { onNewMessages: opts.onNewMessages } : {}),
    connect: ({ credentials, tick }) =>
      new ConnectionManager({
        credentials,
        tick,
        policy: opts.policy,
        maxPersistentPerHost: parseMaxPersistentPerHost(env.IMAP_MAX_PERSISTENT_PER_HOST),
        ...(opts.timings ? { timings: opts.timings } : {}),
        ...(opts.tokens ? { tokens: opts.tokens } : {}),
        logger: opts.log,
      }),
  });
}
