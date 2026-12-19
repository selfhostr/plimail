import type { Config, Database, EventBus, Logger } from '@plimail/core';
import {
  BODY_INDEX_MAX_BYTES,
  BODY_INDEX_PACE_MS,
  BODY_INDEX_PER_POLL_BODIES,
  BODY_INDEX_PER_POLL_MS,
  type BodyIndexTuning,
} from '../body/indexer.ts';
import { defaultTimings, type Timings } from '../conn/constants.ts';
import { parseIdleProbeSeconds } from '../conn/idleProbe.ts';
import {
  ConnectionManager,
  parseMaxPersistentPerHost,
  parseSyncIntervalFloorSeconds,
} from '../conn/manager.ts';
import type { TokenProvider } from '../conn/oauth.ts';
import { parseSharedConnections, SharedConnections } from '../conn/shared.ts';
import { STALENESS_CHECK_MS } from '../conn/staleness.ts';
import type { ClientFactory, HostPolicySource } from '../conn/types.ts';
import type { RuleForwarder, RuleProblem } from '../rules/index.ts';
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
  type PartWindow,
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
export { createSyncSelectionStore, type SyncSelectionStore } from './syncSelection.ts';

export type CreateMailEngineOptions = {
  db: Database;
  config: Pick<Config, 'encryptionKey'>;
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
  /**
   * Read for `IMAP_MAX_PERSISTENT_PER_HOST`, `IMAP_SYNC_INTERVAL_FLOOR_SECONDS`, `IMAP_IDLE_PROBE_SECONDS`,
   * `IMAP_SHARED_CONNECTIONS` and `IMAP_READ_ONLY`. Defaults to `process.env`.
   */
  env?: Record<string, string | undefined>;
  /** Connection timings; tests shrink them. `idleProbeMs` given here wins over `IMAP_IDLE_PROBE_SECONDS`. */
  timings?: Partial<Timings>;
  /** Backfill pacing for every account instead of the provider profile's. */
  backfill?: BackfillTuning;
  /** Sends the forwards of inbox rules (the SMTP side). Without it a forward fails and its message stays put. */
  ruleForwarder?: RuleForwarder;
  /** A stored inbox rule could not do its work: the API turns it into a notification for the user. */
  onRuleProblem?: (problem: RuleProblem) => void;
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
  /** Builds every imapflow client (tests count the logins); imapflow itself by default. */
  createClient?: ClientFactory;
};

/** Logged at boot when IMAP_READ_ONLY is on; deploy/shadow/start.sh refuses to run without it. */
export const IMAP_READ_ONLY_BOOT_LINE = 'IMAP_READ_ONLY: the mail engine will not change any mailbox';

/**
 * Whether IMAP_READ_ONLY is on. Fails closed, like SMTP_DISABLED and CALDAV_READ_ONLY: any value but
 * empty, `0` or `false` (any case, surrounding spaces ignored) keeps every mailbox untouched, so a typo
 * such as `yes` or `TRUE` cannot let a shadow run write to real accounts.
 */
export function imapReadOnly(env: Record<string, string | undefined>): boolean {
  const v = env.IMAP_READ_ONLY?.trim().toLowerCase();
  return v !== undefined && v !== '' && v !== '0' && v !== 'false';
}

/**
 * The background body indexer's settings from the environment, or nothing when PLIMAIL_BODY_INDEX turns it
 * off (0, false, no, off). PLIMAIL_BODY_INDEX_PACE_MS (milliseconds between two bodies of an account, at
 * least 200) and PLIMAIL_BODY_INDEX_MAX_BYTES (text parts plus inline images, at least 64 KiB). A poll-only
 * account fills its bodies during its polls: PLIMAIL_BODY_INDEX_POLL_BODIES (bodies per poll, 0 turns that
 * off) and PLIMAIL_BODY_INDEX_POLL_MS (milliseconds per poll, 1000 to 30000: the poll has 60 s in all). A
 * value that is not a whole number keeps the default.
 */
export function bodyIndexOption(env: Record<string, string | undefined>): { bodyIndex?: BodyIndexTuning } {
  const off = env.PLIMAIL_BODY_INDEX?.trim().toLowerCase();
  if (off === '0' || off === 'false' || off === 'no' || off === 'off') return {};
  const whole = (v: string | undefined, min: number, fallback: number, max = Number.MAX_SAFE_INTEGER) => {
    const n = v === undefined || v.trim() === '' ? Number.NaN : Number(v);
    return Number.isSafeInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    bodyIndex: {
      paceMs: whole(env.PLIMAIL_BODY_INDEX_PACE_MS, 200, BODY_INDEX_PACE_MS),
      maxBytes: whole(env.PLIMAIL_BODY_INDEX_MAX_BYTES, 64 * 1024, BODY_INDEX_MAX_BYTES),
      pollBodies: whole(env.PLIMAIL_BODY_INDEX_POLL_BODIES, 0, BODY_INDEX_PER_POLL_BODIES, 100),
      pollMs: whole(env.PLIMAIL_BODY_INDEX_POLL_MS, 1000, BODY_INDEX_PER_POLL_MS, 30_000),
    },
  };
}

/** The production engine: Postgres for accounts and cache, imapflow for the servers. */
export function createMailEngine(opts: CreateMailEngineOptions): ImapMailEngine {
  const env = opts.env ?? process.env;
  const readOnly = imapReadOnly(env);
  const syncIntervalFloorMs = parseSyncIntervalFloorSeconds(env.IMAP_SYNC_INTERVAL_FLOOR_SECONDS);
  if (readOnly) opts.log.warn(IMAP_READ_ONLY_BOOT_LINE);
  return new ImapMailEngine({
    db: opts.db,
    log: opts.log,
    store: createEngineStore(opts.db, opts.config.encryptionKey, opts.log),
    pending: createPendingPushStore(opts.db, { log: opts.log }),
    readOnly,
    bodyBackfill: env.PLIMAIL_BODY_BACKFILL === '1' || env.PLIMAIL_BODY_BACKFILL === 'true',
    ...bodyIndexOption(env),
    // The staleness probe logs in afresh each time: below the floor it would log in more often than the
    // floor allows the sync itself, on the servers the floor is there to spare.
    stalenessCheckMs: Math.max(STALENESS_CHECK_MS, syncIntervalFloorMs),
    ...(opts.bus ? { bus: opts.bus } : {}),
    ...(opts.backfill ? { backfill: opts.backfill } : {}),
    ...(opts.ruleForwarder ? { ruleForwarder: opts.ruleForwarder } : {}),
    ...(opts.onRuleProblem ? { onRuleProblem: opts.onRuleProblem } : {}),
    ...(opts.onNewMessages ? { onNewMessages: opts.onNewMessages } : {}),
    // One connection set per real mailbox: accounts of several users on the same mailbox, with the same
    // credentials, share it (conn/shared.ts). IMAP_SHARED_CONNECTIONS=0 gives every account its own again.
    connect: ({ credentials, tick }) =>
      new SharedConnections({
        credentials,
        tick,
        share: parseSharedConnections(env.IMAP_SHARED_CONNECTIONS),
        ...(opts.timings ? { timings: opts.timings } : {}),
        logger: opts.log,
        connect: (mailbox) =>
          new ConnectionManager({
            ...mailbox,
            policy: opts.policy,
            maxPersistentPerHost: parseMaxPersistentPerHost(env.IMAP_MAX_PERSISTENT_PER_HOST),
            syncIntervalFloorMs,
            timings: {
              idleProbeMs: parseIdleProbeSeconds(env.IMAP_IDLE_PROBE_SECONDS, defaultTimings.idleProbeMs),
              ...opts.timings,
            },
            ...(opts.tokens ? { tokens: opts.tokens } : {}),
            ...(opts.createClient ? { createClient: opts.createClient } : {}),
            readOnly,
            logger: opts.log,
          }),
      }),
  });
}
