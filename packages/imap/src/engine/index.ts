import type { Config, Database, EventBus, Logger } from '@plimail/core';
import type { Timings } from '../conn/constants.ts';
import { ConnectionManager, parseMaxPersistentPerHost } from '../conn/manager.ts';
import type { HostPolicySource } from '../conn/types.ts';
import type { RuleForwarder } from '../rules/index.ts';
import type { NewMessagesHook } from '../sync/exec/calendarParts.ts';
import type { BackfillTuning } from '../sync/exec/types.ts';
import { ImapMailEngine } from './engine.ts';
import { createEngineStore } from './store.ts';

export {
  type ConnLike,
  type EngineHealth,
  FlagsRefusedError,
  ImapMailEngine,
  type ImapMailEngineDeps,
  type SyncOps,
} from './engine.ts';
export { MessageMismatchError, NotFoundError } from './errors.ts';
export { EngineEmitter, toEngineEvent } from './events.ts';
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
  config: Pick<Config, 'encryptionKey'>;
  log: Logger;
  /** When given, the engine publishes every event for the account's owner (then do not bridge it again). */
  bus?: EventBus;
  /**
   * The admin policy (SPEC rule 8): plain text and skipping certificate checks, private hosts. A
   * function is read before every connect, so the caller owns caching and the env overrides.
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
};

const truthy = (v: string | undefined) => v === '1' || v === 'true';

/** The production engine: Postgres for accounts and cache, imapflow for the servers. */
export function createMailEngine(opts: CreateMailEngineOptions): ImapMailEngine {
  const env = opts.env ?? process.env;
  const readOnly = truthy(env.IMAP_READ_ONLY);
  if (readOnly) opts.log.warn('IMAP_READ_ONLY: the mail engine will not change any mailbox');
  return new ImapMailEngine({
    db: opts.db,
    log: opts.log,
    store: createEngineStore(opts.db, opts.config.encryptionKey, opts.log),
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
        logger: opts.log,
      }),
  });
}
