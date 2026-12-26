// The real MailEngine (packages/contract/src/mailEngine.ts), assembled from the layers of this package:
// the connection manager owns the connections and the ticks, the sync layer fills Postgres, the status
// scheduler watches the other folders, the actions change mail with their identity checks, the body
// service reads and stores bodies. This file only wires them and keeps the contract's promises.
import type {
  AccountHealth,
  DraftQuery,
  EngineEvent,
  EngineEventOf,
  EngineEventType,
  FetchedPart,
  Flag,
  MailEngine,
  MessageRef,
  MoveResult,
  RefusalReason,
  RemoveDraftOutcome,
  RemoveOutcome,
  RemoveResult,
  StoredBody,
} from '@plimail/contract';
import type { Database, EventBus, Logger } from '@plimail/core';
import type { FetchMessageObject, ImapFlow, MessageStructureObject, SearchObject } from 'imapflow';
import { compareMessageIds, uidValidityChanged, verifyIdentity } from '../actions/identity.ts';
import {
  appendMessage,
  type CopyOutcome,
  type CopyTarget,
  copyMessages,
  deleteFolder,
  emptyFolder,
  ensureFolderPath,
  FlagPushQueue,
  type FlagPushTarget,
  guardedExpunge,
  holdDestinations,
  LOCAL_WINS_WINDOW_MS,
  type MarkAllReadOp,
  type MarkAllReadOptions,
  MarkAllReadQueue,
  type MarkAllReadResult,
  MoveGuards,
  type MoveHold,
  markAllRead,
  markAllReadOpOf,
  moveMessages,
  PendingJournal,
  type PendingPushStore,
  type PendingRow,
  removeMessages,
  renameFolder,
  type SetFlagsReport,
  type SetKeywordsReport,
  setFlags,
  setKeywords,
} from '../actions/index.ts';
import { type ActionLogger, fetchIdentities, groupBy, hasCapability, KeyedMutex } from '../actions/types.ts';
import {
  BODY_INDEX_QUIET_MS,
  BodyIndexer,
  type BodyIndexProgress,
  type BodyIndexTuning,
  type BodyService,
  BodyUidValidityError,
  backfillBodies,
  createBodyService,
  isTransientImapError,
  type ParseWarningCounts,
  prefetchRecentBodies,
  WARM_MAX_NEW_MESSAGES,
  warmNewBodies,
} from '../body/index.ts';
import { MovedRowCarry } from '../categories/carry.ts';
import type { MailCategory } from '../categories/classify.ts';
import { CategorySettingsCache, movedRowState, recategorize, setCategory } from '../categories/store.ts';
import type { FlagsPush } from '../conn/flagsPush.ts';
import type { IdleProbeHealth } from '../conn/idleProbe.ts';
import type { ConnectionManager } from '../conn/manager.ts';
import { type ProviderProfile, providerProfile } from '../conn/profiles.ts';
import { createInboxReader, type InboxReader, STALENESS_PROBE_TIMEOUT_MS } from '../conn/staleness.ts';
import type { ConnEvent, ConnState, CredentialsProvider, TickHandler } from '../conn/types.ts';
import { COUNT_REFRESH_EVENTS, type WsEvent, ws } from '../events/index.ts';
import {
  type FileReason,
  type PromotionEvidence,
  promotionEvidence,
  rememberFolder,
  screenPromotions,
} from '../promotions/index.ts';
import { backfillSenders, hasSenderBacklog } from '../readmodel/senderBackfill.ts';
import { ReadOnlyError, readOnlyClient, readOnlyWithClient } from '../readonly.ts';
import {
  applyRulesToNewMessages,
  type RuleForwarder,
  type RuleProblem,
  type RulesOptions,
  type RulesOutcome,
} from '../rules/index.ts';
import { type StatusFreshness, StatusFreshnessWatch } from '../status/freshness.ts';
import { createStatusStore, StatusScheduler, type StatusStore, type WithClient } from '../status/index.ts';
import { RecentlyGone } from '../sync/exec/gone.ts';
import type { BackfillTuning } from '../sync/exec/types.ts';
import {
  applyPushedFlags,
  type FlagResyncStore,
  type FolderSyncOptions,
  type FolderSyncResult,
  type NewMessagesHook,
  type StatusCadence,
  type SyncDeps,
  syncFolder,
  syncFolderList,
} from '../sync/index.ts';
import { MessageMismatchError, NotFoundError } from './errors.ts';
import { EngineEmitter, toEngineEvent } from './events.ts';
import { IncompleteSyncs } from './incompleteSyncs.ts';
import { SnippetScheduler, type SnippetSchedulerDeps } from './snippetScheduler.ts';
import { type StalenessHealth, StalenessWatch } from './staleness.ts';
import type { EngineStore } from './store.ts';
import {
  createSyncSelectionStore,
  isInboxPath,
  isMissingTable,
  type SyncSelectionStore,
} from './syncSelection.ts';

/**
 * The contract's health, plus what the INBOX staleness probe (rule 37) last saw and the connection
 * layer's verdict: `state`, the broken invariant in words (`problem`), and the age of the last good sync.
 */
export type EngineHealth = AccountHealth & {
  staleness: StalenessHealth;
  /** What the IDLE deafness probe (rule 37a) last saw: misses mean the server does not push new mail. */
  idleProbe: IdleProbeHealth;
  state: ConnState;
  problem: string | null;
  lastSyncAgeMs: number;
  /** Mail of this account parsed with warnings since start, per kind: a rise means a degradation nobody sees. */
  parseWarnings: ParseWarningCounts;
  /** Parse-warning logs dropped by the per-minute cap since start, all accounts. */
  parseWarningLogsSuppressed: number;
  /** The stable code of `lastError` (`AccountErrorCode`), null with it. */
  lastErrorCode: string | null;
  /** ISO time of the latest failure behind `lastError`, null with it. */
  lastErrorAt: string | null;
};

/** A setFlags with refused refs: their UID may name another message, so they were never touched. */
export class FlagsRefusedError extends MessageMismatchError {
  readonly report: SetFlagsReport;
  constructor(report: SetFlagsReport) {
    const [first] = report.refused;
    super(first?.reason ?? 'mismatch', `${report.refused.length} ref(s) refused: flags not stored on them`);
    this.report = report;
  }
}

/** A copy with refused refs: their UID may name another message, so they were never copied. */
export class CopyRefusedError extends MessageMismatchError {
  readonly report: CopyOutcome;
  constructor(report: CopyOutcome) {
    const refused = report.failed.filter((f) => f.reason !== 'stale');
    const [first] = refused;
    const code: RefusalReason = first && first.reason !== 'stale' ? first.reason : 'mismatch';
    super(code, `${refused.length} ref(s) refused: not copied`);
    this.report = report;
  }
}

/** A copy whose refs (some or all) no longer exist on the server; the others were copied. */
export class CopyGoneError extends NotFoundError {
  readonly report: CopyOutcome;
  constructor(report: CopyOutcome) {
    super(`${report.failed.length} ref(s) gone: not copied`);
    this.report = report;
  }
}

/** Count refresh for a change the unread counter shows (rule 70, prompt). */
const PROMPT = { prompt: true } as const;
/** Folders per account whose server count a flag change reads again on its own session (rest: prompt refresh). */
export const OBSERVED_FOLDERS_PER_ACTION = 3;
/**
 * The longest shutdown waits for engine work under way (a sync tick, a background sync, a body warm) to end
 * its database writes before it closes the connections; the caller closes its pool right after.
 */
export const SHUTDOWN_SETTLE_MS = 3_000;
/**
 * The body index pass of a poll-only account ends this long after its poll started at the latest, so the
 * poll stays well inside its wall clock (`pollTickTimeoutMs`, 60 s); with less than POLL_INDEX_MIN_MS left
 * it does not start.
 */
export const POLL_INDEX_UNTIL_MS = 40_000;
export const POLL_INDEX_MIN_MS = 1_000;
/** How many appended or found UIDs the engine remembers the UIDVALIDITY of, for removeDraft. */
const ISSUED_UIDS_LIMIT = 1000;
/** The parts of one message read into memory at once: no provider accepts a larger mail. */
const MAX_PARTS_BYTES = 150 * 1024 * 1024;

/** The part of the connection manager the engine uses; tests hand in a fake. */
export type ConnLike = Pick<
  ConnectionManager,
  | 'start'
  | 'stop'
  | 'shutdown'
  | 'withClient'
  | 'withFreshLogin'
  | 'health'
  | 'on'
  | 'forgetAccountError'
  | 'joinableConnect'
  | 'probeState'
  | 'recycleStale'
> &
  // optional: the fakes of the tests do not tick on demand
  Partial<Pick<ConnectionManager, 'syncNow'>>;

/** The sync entry points; tests hand in fakes. */
export type SyncOps = {
  syncFolder: typeof syncFolder;
  syncFolderList: typeof syncFolderList;
  /** Without it a flag push resyncs the folder. */
  applyPushedFlags?: typeof applyPushedFlags;
};

export type ImapMailEngineDeps = {
  db: Database;
  log: Logger;
  store: EngineStore;
  /** Builds the connection manager around the engine's credentials provider and sync tick. */
  connect: (opts: { credentials: CredentialsProvider; tick: TickHandler }) => ConnLike;
  /** When given, every event is also published on the bus for the account's owner. */
  bus?: EventBus;
  /** IMAP_READ_ONLY: nothing that would change a mailbox reaches the server. */
  readOnly?: boolean;
  sync?: SyncOps;
  statusStore?: StatusStore;
  /** Overrides the provider profile's backfill pacing (the lab runs it without pauses). */
  backfill?: BackfillTuning;
  /** Warm the body cache of new unread INBOX mail after a sync that inserted rows. Default true. */
  prefetchBodies?: boolean;
  /** Slowly store the bodies that are missing (PLIMAIL_BODY_BACKFILL=1). Default false. */
  bodyBackfill?: boolean;
  /**
   * The background body indexer (body/indexer.ts), with its pace and size cap; off when absent (the
   * tests). The production engine turns it on unless PLIMAIL_BODY_INDEX=0. It replaces bodyBackfill.
   */
  bodyIndex?: BodyIndexTuning;
  /** Test seams of the snippet indexer's scheduling. */
  snippets?: Partial<Pick<SnippetSchedulerDeps, 'index' | 'backlog' | 'now' | 'sweepMs'>>;
  /** Sends the forwards of inbox rules. Without it a forward rule fails, and its message stays in INBOX. */
  ruleForwarder?: RuleForwarder;
  /** A stored rule could not do its work (refused regex, failed move, no forward sender). */
  onRuleProblem?: (problem: RuleProblem) => void;
  /** New messages carrying invitation parts, per written batch and folder (initial syncs too); never awaited. */
  onNewMessages?: NewMessagesHook;
  /** Tests hand in their own. */
  bodies?: BodyService;
  inboxReader?: InboxReader;
  /** The staleness probe's period, rule 37 says 180 s. */
  stalenessCheckMs?: number;
  /** Tests shorten it; SHUTDOWN_SETTLE_MS otherwise. */
  shutdownSettleMs?: number;
  /**
   * Where flag changes and mark all read the server has not confirmed yet are kept, so a restart replays
   * them (`pending_flag_pushes`). Without it they live in memory only.
   */
  pending?: PendingPushStore;
  /** The folders the user chose not to sync (`folder_sync_exclusions`). Default: read from `db`. */
  syncSelection?: SyncSelectionStore;
};

/**
 * `markAllRead` of the engine: the ceiling and its UIDVALIDITY, both or neither (then both are read from the
 * cache in one query); skipped UIDs come from the cache. `marker` ends once the server took the change or it
 * was given up, which may be after the call failed and the operation was queued.
 */
export type EngineMarkAllReadOptions = (
  | { uidCeiling: number; uidValidity: number }
  | { uidCeiling?: never; uidValidity?: never }
) &
  Pick<MarkAllReadOptions, 'retryDelaysMs' | 'chunkRetryDelayMs' | 'onProgress' | 'marker'>;

export type FetchBodyOptions = { background?: boolean };

/** `fetchHeaders(ref, { withFlags: true })`: the header block and the server's flags, as one FETCH answers them. */
export type HeadersWithFlags = { headers: Uint8Array; flags: string[] };

/** Contract methods that change a mailbox, refused in read-only mode. */
type Mutation =
  | 'setFlags'
  | 'move'
  | 'remove'
  | 'removeDraft'
  | 'emptyFolder'
  | 'append'
  | 'copy'
  | 'createFolder'
  | 'renameFolder'
  | 'deleteFolder'
  | 'markAllRead';

const FLAG_MARKERS: Record<string, 'read' | 'star'> = { '\\Seen': 'read', '\\Flagged': 'star' };

/** Whether the message a queued flag change was made on is still the one the cache names there. */
function targetChanged(
  at: FlagPushTarget,
  now: { uidValidity?: number | null | undefined; messageId: string | null },
): 'uidvalidity_changed' | 'mismatch' | null {
  const uidValidity = now.uidValidity ?? null;
  if (at.uidValidity !== null && uidValidity !== null && at.uidValidity !== uidValidity)
    return 'uidvalidity_changed';
  return compareMessageIds(at.messageId, now.messageId) === false ? 'mismatch' : null;
}

/** imapflow answers `false` for a message the server did not return. */
const found = (m: FetchMessageObject | false): FetchMessageObject | undefined =>
  m === false ? undefined : m;

type Verdict<T> = { ok: true; value: T } | { ok: false; error: Error };
/** A sync's deps, and the connection the inbox rules of its new INBOX mail move with. */
type EngineSyncDeps = SyncDeps & { rulesWithClient: WithClient };

export class ImapMailEngine implements MailEngine {
  private readonly db: Database;
  private readonly log: Logger;
  private readonly store: EngineStore;
  private readonly conn: ConnLike;
  private readonly bus: EventBus | undefined;
  private readonly sync: SyncOps;
  private readonly readOnly: boolean;
  private readonly backfill: BackfillTuning | undefined;
  private readonly prefetchBodies: boolean;
  private readonly bodyBackfill: boolean;
  private readonly backfilling = new Map<string, AbortController>();
  private readonly bodyIndexer: BodyIndexer | null;
  /** Syncs of each account under way (ticks, folder syncs): the body indexer waits for them. */
  private readonly syncing = new Map<string, number>();
  private readonly ruleForwarder: RuleForwarder | undefined;
  private readonly onRuleProblem: ((problem: RuleProblem) => void) | undefined;
  private readonly onNewMessages: NewMessagesHook | undefined;
  private readonly emitter: EngineEmitter;
  private readonly withClient: WithClient;
  /** A one-off login, for a read whose pooled session dropped under it. */
  private readonly withFreshLogin: WithClient;
  private readonly deps: EngineSyncDeps;
  private readonly bodies: BodyService;
  private readonly scheduler: StatusScheduler;
  private readonly flagQueue: FlagPushQueue;
  private readonly markQueue: MarkAllReadQueue;
  private readonly pendingStore: PendingPushStore | undefined;
  private readonly journal: PendingJournal | undefined;
  /** I6: UIDs a move has in flight, which the folder sync neither deletes nor inserts. */
  private readonly moveGuards: MoveGuards;
  private readonly staleness: StalenessWatch;
  private readonly freshness: StatusFreshnessWatch;
  private readonly actionLog: ActionLogger;
  private readonly snippets: SnippetScheduler;
  /** The same scheduler, pacing and back-off, for `messages.sender_verified` of the mail already there. */
  private readonly senderChecks: SnippetScheduler;
  /** Account error writes and their events, in order per account. */
  private readonly errorOrder = new KeyedMutex();
  /** Per-account categorization switch and social domains, for the sync's classifier. */
  private readonly categorySettings: CategorySettingsCache;
  /** What only Plimail knew about rows a move dropped, until the destination's sync files them again. */
  private readonly carry = new MovedRowCarry();
  private readonly gone = new RecentlyGone();
  private readonly incomplete: IncompleteSyncs;
  /** Where the flag resync of each folder without a usable modseq stands (SPEC 42.8). */
  private readonly flagResync: FlagResyncStore = new Map();

  private readonly started = new Set<string>();
  private readonly owners = new Map<string, string>();
  private readonly profiles = new Map<string, ProviderProfile>();
  private readonly hosts = new Map<string, string>();
  /** Folders the status scheduler asked for, synced by the next drain of the account. */
  private readonly pending = new Map<string, Set<string>>();
  private readonly drains = new Map<string, Promise<void>>();
  private readonly prefetching = new Set<string>();
  /** Engine work nobody awaits (sync ticks, background syncs, body warms): shutdown lets it end. */
  private readonly inflight = new Set<Promise<unknown>>();
  /** Set by shutdown: no new tick or background work starts. */
  private closing = false;
  private readonly shutdownSettleMs: number;
  private readonly reindexes = new Map<string, Promise<void>>();
  /** Accounts whose first INBOX fill already started the walk of the other folders (once per process). */
  private readonly walked = new Set<string>();
  private backgroundStarted = false;
  /** UIDVALIDITY of the UIDs `append` and `findUidByMessageId` handed out: removeDraft takes a bare UID. */
  private readonly issuedUids = new Map<string, number>();
  private readonly selection: SyncSelectionStore;
  /** Per account, the folders the user chose not to sync; INBOX is never in it. */
  private readonly excluded = new Map<string, Set<string>>();
  /**
   * One read of the choice at a time per account, in call order: each read starts after the previous one
   * applied, so a slow read of an older choice never overwrites a newer one (two saves in a row, a save
   * during the start).
   */
  private readonly selectionOrder = new KeyedMutex();

  constructor(deps: ImapMailEngineDeps) {
    this.db = deps.db;
    this.log = deps.log;
    this.incomplete = new IncompleteSyncs(this.log);
    this.store = deps.store;
    this.bus = deps.bus;
    this.sync = deps.sync ?? { syncFolder, syncFolderList, applyPushedFlags };
    this.readOnly = deps.readOnly ?? false;
    this.backfill = deps.backfill;
    this.prefetchBodies = deps.prefetchBodies ?? true;
    this.bodyBackfill = deps.bodyBackfill ?? false;
    this.ruleForwarder = deps.ruleForwarder;
    this.onRuleProblem = deps.onRuleProblem;
    this.onNewMessages = deps.onNewMessages;
    this.selection = deps.syncSelection ?? createSyncSelectionStore(deps.db);
    this.actionLog = { warn: (message, fields) => this.log.warn(fields ?? {}, message) };
    this.emitter = new EngineEmitter((err, event) =>
      this.log.error({ err, type: event.type }, 'mail engine listener threw'),
    );
    this.categorySettings = new CategorySettingsCache(this.db);
    this.conn = deps.connect({ credentials: this.credentials, tick: this.tick });
    this.conn.on((e) => this.onConnEvent(e));

    this.moveGuards = new MoveGuards({
      resync: (accountId, folder) => void this.requestSync(accountId, folder),
      onExpired: (uids) =>
        this.log.warn({ uids }, 'move guard expired before it was released: its holder never finished'),
    });
    const guard = (w: WithClient): WithClient => (this.readOnly ? readOnlyWithClient(w) : w);
    this.withClient = guard(this.conn.withClient);
    this.withFreshLogin = guard(this.conn.withFreshLogin);
    this.deps = this.syncDeps(this.withClient);
    this.bodies =
      deps.bodies ??
      createBodyService({
        db: this.db,
        withClient: this.withClient,
        withFreshClient: this.withFreshLogin,
        withBackgroundClient: guard((id, fn) => this.conn.withClient(id, fn, { background: true })),
        withBackgroundFreshClient: guard((id, fn) => this.conn.withFreshLogin(id, fn, { background: true })),
        log: this.log,
      });
    this.bodyIndexer = deps.bodyIndex
      ? new BodyIndexer({
          db: this.db,
          bodies: this.bodies,
          withClient: guard((id, fn) => this.conn.withClient(id, fn, { background: true })),
          log: this.log,
          cooldownUntil: (id) => this.conn.health(id).cooldownUntil,
          syncBusy: (id) => (this.syncing.get(id) ?? 0) > 0 || this.reindexes.has(id),
          tuning: deps.bodyIndex,
        })
      : null;
    this.snippets = new SnippetScheduler({
      db: this.db,
      log: this.log,
      withClient: this.withClient,
      lastUserActivity: () => this.bodies.lastUserActivity(),
      hostOf: (id) => {
        const p = this.profiles.get(id);
        // like the body prefetch, a poll-only account stays inside its connection budget
        return p?.snippetIndex && !this.pollOnly(id) ? (this.hosts.get(id) ?? null) : null;
      },
      ...deps.snippets,
    });
    this.senderChecks = new SnippetScheduler({
      db: this.db,
      log: this.log,
      withClient: this.withClient,
      lastUserActivity: () => this.bodies.lastUserActivity(),
      hostOf: (id) => (!this.pollOnly(id) ? (this.hosts.get(id) ?? null) : null),
      index: backfillSenders,
      backlog: hasSenderBacklog,
    });
    const statusStore = this.withoutExcluded(deps.statusStore ?? createStatusStore(this.db, this.log));
    this.scheduler = new StatusScheduler({
      store: statusStore,
      withClient: this.withClient,
      log: this.log,
      accounts: async () =>
        [...this.started].filter((id) => {
          const h = this.conn.health(id);
          return h.mode === 'persistent' && h.connected;
        }),
      emit: (accountId, e) => this.onSyncEvent(accountId, e),
      requestSync: (accountId, folder) => this.requestSync(accountId, folder),
      // poll-only accounts get their STATUS on their own tick, inside the host's connection budget
      tickDriven: (accountId) => this.pollOnly(accountId),
      active: (accountId) => this.started.has(accountId),
    });
    this.freshness = new StatusFreshnessWatch({
      accounts: () => this.started,
      folders: (accountId) => statusStore.listSelectable(accountId),
      cadence: (accountId) => this.scheduler.cadence(accountId),
      log: this.log,
    });
    this.staleness = new StalenessWatch({
      conn: this.conn,
      reader: deps.inboxReader ?? createInboxReader(this.db),
      log: this.log,
      fresh: guard((accountId, fn) =>
        this.conn.withFreshLogin(accountId, fn, { timeoutMs: STALENESS_PROBE_TIMEOUT_MS }),
      ),
      pooled: this.withClient,
      accounts: () => this.started,
      profile: (accountId) => this.profiles.get(accountId),
      ...(deps.stalenessCheckMs ? { intervalMs: deps.stalenessCheckMs } : {}),
    });
    this.shutdownSettleMs = deps.shutdownSettleMs ?? SHUTDOWN_SETTLE_MS;
    this.pendingStore = deps.pending;
    this.journal = deps.pending ? new PendingJournal(deps.pending, this.actionLog) : undefined;
    this.flagQueue = new FlagPushQueue(
      {
        isConnected: (accountId) => this.conn.health(accountId).connected,
        push: async (op) => {
          const ref = await this.store.refOf(op.messageId);
          const changed =
            !ref || ref.accountId !== op.accountId ? 'gone' : op.at && targetChanged(op.at, ref);
          if (!ref || changed) {
            this.log.warn(
              { accountId: op.accountId, flag: op.flag, reason: changed },
              'flag push dropped: the row no longer names the message the user changed',
            );
            return false;
          }
          const flag = op.flag === 'read' ? '\\Seen' : '\\Flagged';
          // refused or gone: the row no longer names that message, the next sync settles it
          const counts = this.countsAfterStore([ref]);
          try {
            const report = await setFlags(this.withClient, [ref], [flag], op.value ? 'add' : 'remove', {
              afterStore: counts.afterStore,
            });
            return report.applied.length > 0;
          } finally {
            counts.announce();
          }
        },
        bumpMarker: (op) => this.store.setFlagMarker(op.messageId, op.flag, new Date()),
        clearMarker: (op) => this.store.setFlagMarker(op.messageId, op.flag, null),
      },
      this.actionLog,
      this.journal,
    );
    this.markQueue = new MarkAllReadQueue(
      {
        isConnected: (accountId) => this.conn.health(accountId).connected,
        run: async (op) => {
          try {
            return await this.markAllReadOnce(op, { retryDelaysMs: [] });
          } finally {
            this.scheduler.scheduleCountRefresh(op.accountId, [op.folder], PROMPT);
          }
        },
        hold: async (op) => {
          await this.store.holdRead(op.accountId, op.folder, op.uidCeiling, op.since);
        },
      },
      this.actionLog,
      this.journal,
    );
  }

  // ---- lifecycle

  async start(accountId: string): Promise<void> {
    this.startBackground();
    this.started.add(accountId);
    // before the first tick, so a folder the user left out is never synced, not even once
    await this.loadSelection(accountId);
    // before the first sync, which would otherwise take the server's flags over the unconfirmed changes
    await this.restorePending(accountId);
    // false: the connect failed or is backing off; the error is already shown and the health check retries
    await this.conn.start(accountId);
    this.snippets.start(accountId);
    this.senderChecks.start(accountId);
    this.startBodyIndex(accountId);
    this.kickBodyBackfill(accountId);
  }

  async stop(accountId: string): Promise<void> {
    await this.forget(accountId);
    await this.conn.stop(accountId);
  }

  /** Ends the engine's own loops for the account (status refreshes, queued syncs, staleness probe). */
  private forget(accountId: string): Promise<void> {
    this.started.delete(accountId);
    this.pending.delete(accountId);
    this.incomplete.forget(accountId);
    this.excluded.delete(accountId);
    this.backfilling.get(accountId)?.abort();
    this.backfilling.delete(accountId);
    this.markQueue.forget(accountId);
    this.staleness.forget(accountId);
    this.freshness.forget(accountId);
    this.scheduler.forget(accountId);
    return Promise.all([
      this.snippets.stop(accountId),
      this.senderChecks.stop(accountId),
      this.bodyIndexer?.stop(accountId),
    ]).then(() => {});
  }

  /** Stops every account and background job; the engine can be dropped afterwards. */
  async shutdown(): Promise<void> {
    this.closing = true;
    for (const c of this.backfilling.values()) c.abort();
    this.flagQueue.stop();
    this.markQueue.stop();
    await this.journal?.settled();
    await this.staleness.stop();
    await this.freshness.stop();
    await this.scheduler.stop();
    await this.snippets.stopAll();
    await this.senderChecks.stopAll();
    await this.bodyIndexer?.stopAll();
    // A sync under way (an IDLE tick for new mail) still writes its rows, previews, inbox rules and contacts:
    // closing its connection and then the pool under it loses that work until the next sync, and the rules
    // never run on those rows. It gets a bounded time to end first.
    await this.settle();
    await this.conn.shutdown();
    this.started.clear();
  }

  /** Waits up to `shutdownSettleMs` for the work in `inflight`, including what it starts meanwhile. */
  private async settle(): Promise<void> {
    const deadline = Date.now() + this.shutdownSettleMs;
    while (this.inflight.size > 0) {
      const left = deadline - Date.now();
      if (left <= 0) {
        this.log.warn(
          { pending: this.inflight.size },
          'engine work still running at shutdown: closing the connections under it',
        );
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.allSettled([...this.inflight]),
        new Promise((r) => {
          timer = setTimeout(r, left);
        }),
      ]);
      clearTimeout(timer);
    }
  }

  /** Keeps `p` in `inflight` until it settles; returns it unchanged. */
  private track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    p.then(
      () => this.inflight.delete(p),
      () => this.inflight.delete(p),
    );
    return p;
  }

  /** Clears the connection backoff and the shown error, then connects again (the account settings' "reconnect"). */
  async reconnect(accountId: string): Promise<void> {
    // A connect under way is joined: restarting it would throw its first sync away. One that ends without a
    // connection is followed by a connect of this retry's own.
    const running = this.conn.joinableConnect(accountId);
    if (running) {
      this.conn.forgetAccountError(accountId);
      if ((await running) || !this.started.has(accountId)) return;
    }
    await this.conn.stop(accountId);
    this.conn.forgetAccountError(accountId);
    await this.start(accountId);
  }

  /**
   * Syncs every folder of the account, INBOX first, skipping the provider's duplicate views. Emits
   * `backfill_all_start` now and `backfill_all_complete` when done, whatever happened in between. A call
   * while one runs joins it.
   */
  reindex(accountId: string): Promise<void> {
    const running = this.reindexes.get(accountId);
    if (running) return running;
    const done = this.runReindex(accountId).finally(() => this.reindexes.delete(accountId));
    this.reindexes.set(accountId, done);
    return done;
  }

  /** A reindex of the account is running (the reindex route answers `alreadyRunning` with it). */
  reindexRunning(accountId: string): boolean {
    return this.reindexes.has(accountId);
  }

  /**
   * The STATUS cadence measured for the account (rule 76: the API judges `counts_stale` by it). Not part of
   * `MailEngine`: apps/api reads it from this class when it runs the real engine, and keeps the fixed
   * allowances otherwise.
   */
  statusCadence(accountId: string): StatusCadence | null {
    return this.scheduler.cadence(accountId);
  }

  /**
   * Whether every folder of the account has a recent successful STATUS (/api/health detail; not part of
   * `MailEngine`). Undefined before the first check of the account.
   */
  statusFreshness(accountId: string): StatusFreshness | undefined {
    return this.freshness.freshness(accountId);
  }

  health(accountId: string): EngineHealth {
    const h = this.conn.health(accountId);
    return {
      staleness: this.staleness.health(accountId),
      idleProbe: h.idleProbe,
      state: h.state,
      // a folder whose every sync ends incomplete hides its new mail while the ticks succeed
      problem: h.problem ?? this.incomplete.problem(accountId),
      lastSyncAgeMs: h.lastSyncAgeMs,
      parseWarnings: this.bodies.parseWarningCounts?.(accountId) ?? {},
      parseWarningLogsSuppressed: this.bodies.parseWarningsSuppressed?.() ?? 0,
      connected: h.connected,
      idling: h.idling,
      // `idle` promises IDLE: a persistent connection to a server without it is polled at the interval
      mode: !h.connected
        ? null
        : h.mode === 'poll-only' || (h.mode === 'persistent' && !h.idleExpected)
          ? 'poll'
          : h.mode === 'persistent'
            ? 'idle'
            : null,
      lastSyncAt: h.lastSyncAt,
      lastError: h.lastError,
      lastErrorCode: h.lastErrorCode,
      lastErrorAt: h.lastErrorAt,
      cooldownUntil: h.cooldownUntil,
    };
  }

  on<T extends EngineEventType>(type: T, fn: (event: EngineEventOf<T>) => void): () => void {
    return this.emitter.on(type, fn);
  }

  // ---- sync

  async syncFolders(accountId: string): Promise<void> {
    const result = await this.sync.syncFolderList(this.deps, accountId);
    if (!result) throw new Error(`folder list sync of account ${accountId} failed`);
  }

  /**
   * The "sync now" button: wakes the account's own sync cycle (one INBOX tick on the connection it already
   * holds, or the poll tick of a poll-only account, inside the host's budget). It never opens a connection
   * the cycle would not: an account that is not connected is left to its reconnect ladder and cooldown, and a
   * tick already running absorbs the call.
   */
  async syncNow(accountId: string): Promise<void> {
    if (this.closing || !this.started.has(accountId) || !this.conn.syncNow) return;
    const h = this.conn.health(accountId);
    if (h.mode !== 'poll-only' && !h.connected) return;
    await this.conn.syncNow(accountId);
  }

  /** A folder the user left out of the sync is not synced, not even on demand: it resolves at once, no event. */
  async syncFolder(accountId: string, folder: string): Promise<void> {
    if (this.isExcluded(accountId, folder)) {
      this.log.debug({ accountId, folder }, 'on-demand sync skipped: folder not synced by choice');
      return;
    }
    await this.runFolderSync(this.deps, accountId, folder, { onDemand: true });
  }

  /**
   * Reads again which folders the user chose not to sync (`PUT /api/accounts/:id/synced-folders`; not in
   * MailEngine, the API calls it when the engine has it). From now on a left-out folder is not synced, not
   * STATUS-polled and not walked; its rows stay. A folder taken back in is queued for a sync now. Throws
   * when the choice cannot be read: the previous one stays in force.
   */
  reloadSyncSelection(accountId: string): Promise<void> {
    return this.selectionOrder.run(accountId, async () => {
      if (!this.started.has(accountId)) return;
      const before = this.excluded.get(accountId) ?? new Set<string>();
      const now = await this.readSelection(accountId);
      if (!this.started.has(accountId)) return;
      this.excluded.set(accountId, now);
      const queue = this.pending.get(accountId);
      for (const path of now) queue?.delete(path);
      for (const path of before) if (!now.has(path)) this.requestSync(accountId, path);
      this.log.info({ accountId, excluded: now.size }, 'folder sync selection changed');
    });
  }

  // ---- reads

  /**
   * `background`: a prefetch (hover, warm-up), not the user reading. It leaves the user-activity stamp alone,
   * so the snippet indexer and the prefetcher keep their pace, and takes the low-priority connection path.
   */
  async fetchBody(ref: MessageRef, opts: FetchBodyOptions = {}): Promise<StoredBody> {
    const row = await this.store.messageAt(ref.accountId, ref.folder, ref.uid);
    if (!row) throw new NotFoundError(`no message at UID ${ref.uid} in ${ref.folder}`);
    if (ref.uidValidity !== undefined && row.uidValidity !== null && row.uidValidity !== ref.uidValidity)
      throw new MessageMismatchError('uidvalidity_changed', `${ref.folder} was renumbered`);
    if (compareMessageIds(ref.messageId, row.messageId) === false)
      throw new MessageMismatchError('mismatch', `UID ${ref.uid} in ${ref.folder} holds another message`);
    // A body not stored yet is read under a SELECT, where the folder must keep the ref's UIDVALIDITY.
    const uidValidity = ref.uidValidity ?? row.uidValidity ?? undefined;
    let body: Awaited<ReturnType<BodyService['fetchBody']>>;
    try {
      body = await this.bodies.fetchBody(
        {
          id: row.id,
          accountId: ref.accountId,
          folder: ref.folder,
          uid: ref.uid,
          ...(uidValidity === undefined ? {} : { uidValidity }),
        },
        { background: opts.background === true },
      );
    } catch (err) {
      if (err instanceof BodyUidValidityError) {
        this.syncInBackground(ref.accountId, ref.folder);
        throw new MessageMismatchError('uidvalidity_changed', `${ref.folder} was renumbered`);
      }
      throw err;
    }
    return {
      html: body.html,
      text: body.text,
      attachments: body.attachments.map((a) => ({
        partId: String(a.part ?? ''),
        filename: typeof a.filename === 'string' && a.filename !== '' ? a.filename : null,
        contentType: typeof a.type === 'string' && a.type !== '' ? a.type : 'application/octet-stream',
        size: typeof a.size === 'number' ? a.size : 0,
        contentId:
          typeof a.contentId === 'string' && a.contentId !== '' ? a.contentId.replace(/^<|>$/g, '') : null,
      })),
    };
  }

  async fetchRaw(ref: MessageRef): Promise<Uint8Array> {
    return this.onServerMessage(ref, async (client) => {
      const msg = found(await client.fetchOne(String(ref.uid), { source: true }, { uid: true }));
      if (!msg?.source) throw new NotFoundError(`no message at UID ${ref.uid} in ${ref.folder}`);
      return new Uint8Array(msg.source);
    });
  }

  async fetchParts(ref: MessageRef, partIds: string[]): Promise<FetchedPart[]> {
    return this.onServerMessage(ref, async (client) => {
      const msg = found(await client.fetchOne(String(ref.uid), { bodyStructure: true }, { uid: true }));
      const parts = structureParts(msg?.bodyStructure);
      const out: FetchedPart[] = [];
      let left = MAX_PARTS_BYTES;
      for (const partId of partIds) {
        const node = parts.get(partId);
        if (!node) continue;
        const { content } = await client.download(String(ref.uid), partId, {
          uid: true,
          maxBytes: left + 1,
        });
        if (!content) continue;
        const chunks: Buffer[] = [];
        for await (const chunk of content) {
          left -= (chunk as Buffer).length;
          if (left < 0) throw new Error('the attachments are larger than a mail can be');
          chunks.push(Buffer.from(chunk as Buffer));
        }
        out.push({
          partId,
          contentType: node.type,
          filename: node.dispositionParameters?.filename ?? node.parameters?.name ?? null,
          data: new Uint8Array(Buffer.concat(chunks)),
        });
      }
      return out;
    });
  }

  /**
   * One window of a part's bytes (`BODY.PEEK[part]<start.length>`), for the attachment stream of the API:
   * each window is its own short lease with the same checks as `fetchRaw`, so a slow HTTP client never holds
   * an IMAP session. `binary` asks `BINARY.PEEK` (RFC 3516, part of IMAP4rev2) when the server has it: the
   * server then removes the transfer encoding and `start` counts decoded bytes; `binary: true` in the answer
   * says it did. `meta` adds the part's type, transfer encoding and encoded size from BODYSTRUCTURE in the
   * same FETCH. Null when the message has no such part. Not part of `MailEngine` (an extra the API probes).
   */
  async readPartWindow(
    ref: MessageRef,
    partId: string,
    window: { start: number; length: number; binary?: boolean; meta?: boolean },
  ): Promise<PartWindow | null> {
    return this.onServerMessage(ref, async (client) => {
      const msg = found(
        await client.fetchOne(
          String(ref.uid),
          {
            uid: true,
            bodyStructure: true,
            bodyParts: [{ key: partId, start: window.start, maxLength: window.length }],
          },
          { uid: true, ...(window.binary ? { binary: true } : {}) },
        ),
      );
      if (!msg) throw new NotFoundError(`no message at UID ${ref.uid} in ${ref.folder}`);
      const node = structureParts(msg.bodyStructure).get(partId);
      if (!node) return null;
      const key = partId.toLowerCase();
      const bytes = msg.bodyParts?.get(key) ?? msg.bodyParts?.get(partId);
      const out: PartWindow = {
        bytes: bytes ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(0),
        binary: msg.binaryParts?.has(key) === true || msg.binaryParts?.has(partId) === true,
      };
      if (window.meta)
        out.meta = {
          type: node.type || 'application/octet-stream',
          encoding: node.encoding ? node.encoding.toLowerCase() : null,
          size: typeof node.size === 'number' ? node.size : null,
        };
      return out;
    });
  }

  /**
   * The raw header block of one message. Same checks as fetchRaw. `withFlags` adds the server's flags of the
   * same message from the same FETCH, under the same lock as the identity check (read receipts must not trust
   * the cached row: `$MDNSent` may have been set by another client since).
   */
  async fetchHeaders(ref: MessageRef): Promise<Uint8Array>;
  async fetchHeaders(ref: MessageRef, opts: { withFlags: true }): Promise<HeadersWithFlags>;
  async fetchHeaders(
    ref: MessageRef,
    opts: { withFlags?: boolean } = {},
  ): Promise<Uint8Array | HeadersWithFlags> {
    const withFlags = opts.withFlags === true;
    return this.onServerMessage(ref, async (client) => {
      const query = withFlags ? { headers: true, flags: true } : { headers: true };
      const msg = found(await client.fetchOne(String(ref.uid), query, { uid: true }));
      if (!msg?.headers) throw new NotFoundError(`no message at UID ${ref.uid} in ${ref.folder}`);
      // the bytes as the server sent them: mail headers are not UTF-8
      const headers = new Uint8Array(msg.headers);
      if (!withFlags) return headers;
      // no FLAGS in the answer is not "no flags": a receipt could then be sent twice
      if (!msg.flags) throw new Error(`the server returned no FLAGS for UID ${ref.uid} in ${ref.folder}`);
      return { headers, flags: [...msg.flags].sort() };
    });
  }

  async findUidByMessageId(
    accountId: string,
    folder: string,
    messageId: string,
    opts: { since?: Date } = {},
  ): Promise<number | null> {
    return this.withClient(accountId, async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        const hits = await client.search(
          { header: { 'message-id': messageId }, ...(opts.since ? { since: opts.since } : {}) },
          { uid: true },
        );
        if (!Array.isArray(hits) || hits.length === 0) return null;
        // SEARCH HEADER matches substrings: keep only an exact Message-ID
        const found = await fetchIdentities(client, hits);
        for (const uid of hits.sort((a, b) => a - b)) {
          if (compareMessageIds(messageId, found.get(uid)?.envelope?.messageId) === true) {
            if (client.mailbox) this.rememberUid(accountId, folder, uid, Number(client.mailbox.uidValidity));
            return uid;
          }
        }
        return null;
      } finally {
        lock.release();
      }
    });
  }

  async findDrafts(accountId: string, folder: string, query: DraftQuery): Promise<MessageRef[]> {
    const ids = [...new Set([...(query.inReplyTo ?? []), ...(query.references ?? [])])].filter(Boolean);
    if (ids.length === 0) return [];
    return this.withClient(accountId, async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        const terms = ids.flatMap((id): SearchObject[] => [
          { header: { 'in-reply-to': id } },
          { header: { references: id } },
        ]);
        const hits = await client.search({ or: terms }, { uid: true });
        if (!Array.isArray(hits) || hits.length === 0) return [];
        const found = await fetchIdentities(client, hits);
        const uidValidity = client.mailbox ? Number(client.mailbox.uidValidity) : undefined;
        return [...found.values()]
          .sort((a, b) => a.uid - b.uid)
          .map((m) => ({
            accountId,
            folder,
            uid: m.uid,
            ...(uidValidity === undefined ? {} : { uidValidity }),
            messageId: m.envelope?.messageId ?? null,
          }));
      } finally {
        lock.release();
      }
    });
  }

  // ---- changes

  /**
   * The refs that still name their message are stored. Throws FlagsRefusedError when one was refused (its
   * UID may name another message; never touched). A gone one is not an error: there is nothing left to
   * flag, and the folder is synced. `setFlagsReport` answers per ref.
   */
  async setFlags(refs: MessageRef[], flags: Flag[], mode: 'add' | 'remove'): Promise<void> {
    const report = await this.setFlagsReport(refs, flags, mode);
    if (report.refused.length > 0) throw new FlagsRefusedError(report);
  }

  /** STORE on every ref that still names its message (UIDVALIDITY, then Message-ID); per-ref answer. */
  async setFlagsReport(refs: MessageRef[], flags: Flag[], mode: 'add' | 'remove'): Promise<SetFlagsReport> {
    this.refuseIfReadOnly('setFlags');
    if (refs.length === 0) return { applied: [], gone: [], refused: [], skipped: [] };
    let report: SetFlagsReport;
    const counts = this.countsAfterStore(refs);
    try {
      report = await setFlags(this.withClient, refs, flags, mode, { afterStore: counts.afterStore });
    } catch (err) {
      // The API has already applied the change locally: keep pushing it until it sticks. A queued push
      // checks the message again, so a ref that would have been refused is dropped there.
      await this.queueFlagPush(refs, flags, mode === 'add');
      throw err;
    } finally {
      counts.announce();
      this.refreshCounts(refs);
    }
    const untouched = [...report.refused.map((r) => r.ref), ...report.gone];
    if (untouched.length > 0) {
      this.log.warn(
        {
          refused: report.refused.map((r) => ({ folder: r.ref.folder, uid: r.ref.uid, reason: r.reason })),
          gone: report.gone.length,
        },
        'setFlags: refs that no longer name their message were not touched',
      );
      for (const [, group] of groupBy(untouched, (r) => `${r.accountId}\u0000${r.folder}`)) {
        const [first] = group;
        if (first) this.syncInBackground(first.accountId, first.folder);
      }
    }
    return report;
  }

  /**
   * Adds or removes IMAP keywords (the labels' `$plimail_...` flags). Same checks as `setFlagsReport`; a
   * folder whose PERMANENTFLAGS cannot keep a keyword answers in `unsupported` and is left untouched. No
   * durable retry: a failure throws and the caller says so, since nothing is promised to the user that the
   * server did not confirm.
   */
  async setKeywords(
    refs: MessageRef[],
    keywords: string[],
    mode: 'add' | 'remove',
  ): Promise<SetKeywordsReport> {
    this.refuseIfReadOnly('setFlags');
    if (refs.length === 0 || keywords.length === 0) {
      return { applied: [], gone: [], refused: [], unsupported: [] };
    }
    const report = await setKeywords(this.withClient, refs, keywords, mode);
    const untouched = [...report.refused.map((r) => r.ref), ...report.gone];
    if (untouched.length > 0) {
      this.log.warn(
        { refused: report.refused.length, gone: report.gone.length },
        'setKeywords: refs that no longer name their message were not touched',
      );
      for (const [, group] of groupBy(untouched, (r) => `${r.accountId}\u0000${r.folder}`)) {
        const [first] = group;
        if (first) this.syncInBackground(first.accountId, first.folder);
      }
    }
    return report;
  }

  /**
   * I6: until `release`, a sync neither deletes the rows at `refs` nor inserts a row for the UIDs `move`
   * gives them in their destination. Take it before `move`, release it in a `finally` after the rows are
   * updated. A hold never released expires after `MOVE_HOLD_TTL_MS`.
   */
  guardMove(refs: MessageRef[]): MoveHold {
    return this.moveGuards.hold(refs);
  }

  async move(refs: MessageRef[], target: string): Promise<MoveResult> {
    const result: MoveResult = { moved: [], failed: [] };
    if (this.readOnly) {
      for (const ref of refs) result.failed.push({ ref, reason: 'not_moved' });
      this.refusedReadOnly('move', refs.length);
      return result;
    }
    for (const group of groupBy(refs, (r) => `${r.accountId}\u0000${r.folder}`).values()) {
      const [first] = group;
      if (!first) continue;
      // Its own hold covers the command; a caller's `guardMove` hold also takes the destination UIDs.
      const hold = this.moveGuards.hold(group);
      try {
        const out = await moveMessages(this.withClient, group, target, this.actionLog);
        holdDestinations(hold, out.moved, target);
        // Before the destination sync below: it files these again and must find their state.
        await this.rememberUnpaired(first.accountId, first.folder, target, out.moved);
        result.moved.push(...out.moved);
        result.failed.push(...out.failed);
        if (out.staleUids.length > 0) this.syncInBackground(first.accountId, first.folder);
        if (out.warnings.length > 0) this.syncInBackground(first.accountId, target);
      } catch (err) {
        // The outcome is unknown: report the group as not moved and let a sync of both folders settle it.
        this.log.warn({ err, accountId: first.accountId, folder: first.folder, target }, 'move failed');
        for (const ref of group) result.failed.push({ ref, reason: 'not_moved' });
        this.syncInBackground(first.accountId, first.folder);
        this.syncInBackground(first.accountId, target);
      } finally {
        hold.release();
      }
      this.scheduler.scheduleCountRefresh(first.accountId, [first.folder, target], PROMPT);
    }
    return result;
  }

  /**
   * A moved message whose new UID is unknown loses its row (the caller drops it): its category and the
   * rest of what only Plimail knew wait for the destination's sync. Never fails the move.
   */
  private async rememberUnpaired(
    accountId: string,
    folder: string,
    target: string,
    moved: ReadonlyArray<{ from: MessageRef; newUid: number | null }>,
  ): Promise<void> {
    const uids = moved.filter((m) => m.newUid === null).map((m) => m.from.uid);
    if (uids.length === 0) return;
    try {
      this.carry.remember(target, await movedRowState(this.db, accountId, folder, uids));
    } catch (err) {
      this.log.warn({ err, accountId, folder, target }, 'move: state of unpaired messages not kept');
    }
  }

  // ---- categories (V1.1). Plimail-side only: no IMAP keyword is read or written, as in the old backend.

  /**
   * Sets one category on messages of the user's accounts ('primary' is stored as chosen). Returns the row
   * ids changed; another user's id is skipped.
   */
  setCategory(userId: string, messageRowIds: string[], category: MailCategory): Promise<string[]> {
    return setCategory(this.db, userId, messageRowIds, category);
  }

  /**
   * Gives the account's uncategorized rows what the row alone says (social domain, else the bulk verdict).
   * Returns the rows examined, or null when categorization is off for the account.
   */
  recategorize(accountId: string): Promise<number | null> {
    return recategorize(this.db, accountId);
  }

  /** The user changed a category source, the preference or an account's flag: the next sync reads them again. */
  invalidateCategories(userId: string): void {
    this.categorySettings.invalidate(userId);
  }

  async remove(refs: MessageRef[]): Promise<RemoveResult> {
    const outcome = new Map<MessageRef, RemoveOutcome>();
    if (this.readOnly) {
      this.refusedReadOnly('remove', refs.length);
      return refs.map((ref) => ({ ref, outcome: 'failed' as const }));
    }
    for (const group of groupBy(refs, (r) => `${r.accountId}\u0000${r.folder}`).values()) {
      const [first] = group;
      if (!first) continue;
      try {
        const report = await removeMessages(this.withClient, group, this.actionLog);
        const gone = new Set<MessageRef>(report.gone);
        for (const ref of report.deleted) outcome.set(ref, gone.has(ref) ? 'gone' : 'removed');
        for (const { ref, reason } of report.refused) outcome.set(ref, reason);
        for (const ref of report.failed) outcome.set(ref, 'failed');
      } catch (err) {
        this.log.warn({ err, accountId: first.accountId, folder: first.folder }, 'remove failed');
        this.syncInBackground(first.accountId, first.folder);
      }
      this.scheduler.scheduleCountRefresh(first.accountId, [first.folder], PROMPT);
    }
    return refs.map((ref) => ({ ref, outcome: outcome.get(ref) ?? 'failed' }));
  }

  async removeDraft(accountId: string, folder: string, uid: number): Promise<RemoveDraftOutcome> {
    this.refuseIfReadOnly('removeDraft');
    const issued = this.issuedUids.get(issuedKey(accountId, folder, uid));
    const outcome = await this.withClient(accountId, async (client) => {
      const lock = await client.getMailboxLock(folder);
      try {
        // Drafts was renumbered since this UID was handed out: it may name another draft.
        if (issued !== undefined && uidValidityChanged(client, { uidValidity: issued }))
          return 'renumbered' as const;
        const msg: FetchMessageObject | false = await client.fetchOne(
          String(uid),
          { flags: true },
          { uid: true },
        );
        if (!msg) return 'gone' as const;
        if (!msg.flags?.has('\\Draft')) return 'not_a_draft' as const;
        await guardedExpunge(client, { accountId, folder }, [uid]);
        const still = await client.search({ uid: String(uid) }, { uid: true });
        if (!Array.isArray(still) || still.length > 0)
          throw new Error(`expunge of draft ${uid} not confirmed`);
        return 'removed' as const;
      } finally {
        lock.release();
      }
    });
    if (outcome === 'renumbered') {
      this.syncInBackground(accountId, folder);
      throw new MessageMismatchError('uidvalidity_changed', `${folder} was renumbered`);
    }
    this.issuedUids.delete(issuedKey(accountId, folder, uid));
    if (outcome === 'removed') this.scheduler.scheduleCountRefresh(accountId, [folder]);
    return outcome;
  }

  async emptyFolder(accountId: string, folder: string): Promise<number> {
    this.refuseIfReadOnly('emptyFolder');
    try {
      return await emptyFolder(this.withClient, accountId, folder);
    } finally {
      this.syncInBackground(accountId, folder);
      this.scheduler.scheduleCountRefresh(accountId, [folder]);
    }
  }

  async append(
    accountId: string,
    folder: string,
    raw: Uint8Array,
    flags: Flag[],
    internalDate?: Date,
  ): Promise<number | null> {
    this.refuseIfReadOnly('append');
    // APPEND once, never retried: a retry could store the message twice
    const { uid, uidValidity } = await appendMessage(
      this.withClient,
      accountId,
      folder,
      raw,
      flags,
      internalDate,
    );
    if (uid !== null && uidValidity !== null) this.rememberUid(accountId, folder, uid, uidValidity);
    this.syncInBackground(accountId, folder);
    this.scheduler.scheduleCountRefresh(accountId, [folder]);
    return uid;
  }

  /**
   * Whether the account's server expunges chosen UIDs only (UIDPLUS, RFC 4315). Without it an expunge is a plain
   * EXPUNGE of every `\Deleted` message of the folder (guarded, but still the whole folder's), so a move to
   * another account sends its source to Trash instead. Asked on a pool session, never the IDLE one. Not part of
   * `MailEngine` (an extra the API probes).
   */
  async supportsUidExpunge(accountId: string): Promise<boolean> {
    return this.withClient(accountId, async (client) => hasCapability(client, 'UIDPLUS'));
  }

  /**
   * COPY of the refs that still name their message (UIDVALIDITY, then Message-ID). Throws CopyRefusedError
   * when one was refused, CopyGoneError when one no longer exists; neither was copied, and the error's
   * report says what was. `copyReport` answers per ref.
   */
  async copy(
    refs: MessageRef[],
    target: string,
  ): Promise<Array<{ from: MessageRef; newUid: number | null }>> {
    const report = await this.copyReport(refs, target);
    if (report.failed.some((f) => f.reason !== 'stale')) throw new CopyRefusedError(report);
    if (report.failed.length > 0) throw new CopyGoneError(report);
    return report.copied;
  }

  async copyReport(refs: CopyTarget[], target: string): Promise<CopyOutcome> {
    this.refuseIfReadOnly('copy');
    let report: CopyOutcome;
    try {
      report = await copyMessages(this.withClient, refs, target, this.actionLog);
    } finally {
      for (const accountId of new Set(refs.map((r) => r.accountId))) {
        this.syncInBackground(accountId, target);
        this.scheduler.scheduleCountRefresh(accountId, [target]);
      }
    }
    if (report.failed.length > 0) {
      this.log.warn(
        { failed: report.failed.map((f) => ({ folder: f.ref.folder, uid: f.ref.uid, reason: f.reason })) },
        'copy: refs that no longer name their message were not copied',
      );
      for (const [, group] of groupBy(
        report.failed.map((f) => f.ref),
        (r) => `${r.accountId}\u0000${r.folder}`,
      )) {
        const [first] = group;
        if (first) this.syncInBackground(first.accountId, first.folder);
      }
    }
    return report;
  }

  /**
   * Creates the folder (an existing one is not an error) and returns the path the server uses. `path` is
   * a whole path: `/` and the server's delimiter both separate its levels (see `ensureFolderPath`).
   */
  async createFolder(accountId: string, path: string): Promise<string> {
    this.refuseIfReadOnly('createFolder');
    const { path: real } = await ensureFolderPath(this.withClient, accountId, path);
    this.foldersInBackground(accountId);
    return real;
  }

  async renameFolder(accountId: string, oldPath: string, newPath: string): Promise<void> {
    this.refuseIfReadOnly('renameFolder');
    await renameFolder(this.withClient, accountId, oldPath, newPath);
    this.foldersInBackground(accountId);
  }

  async deleteFolder(accountId: string, path: string): Promise<void> {
    this.refuseIfReadOnly('deleteFolder');
    await deleteFolder(this.withClient, accountId, path);
    this.foldersInBackground(accountId);
  }

  /**
   * `\Seen` on the folder's unseen messages up to a UID ceiling: by default the highest UID the cache
   * holds, taken before anything reaches the server, so mail that arrives meanwhile stays unread. Rows the
   * cache holds as unread when the search runs (marked unread again by the user) are skipped, so the
   * caller marks its rows read first. Refused for a folder renumbered since the ceiling was taken.
   *
   * Until the server confirms, the rows the caller marked read stay read in the cache: no sync reverts
   * them, however long the retries take. When the retries fail the call throws, and the operation is
   * queued and runs again (same ceiling, same UIDVALIDITY check) once the account is connected, as a
   * failed `setFlags` is.
   */
  async markAllRead(
    accountId: string,
    folder: string,
    options: EngineMarkAllReadOptions = {},
  ): Promise<MarkAllReadResult> {
    this.refuseIfReadOnly('markAllRead');
    // rows the caller stamped just before this call are the click's; an older marker is not
    const since = new Date(Date.now() - LOCAL_WINS_WINDOW_MS);
    // the ceiling and its UIDVALIDITY come together, from the caller or from one read of the cache: a
    // ceiling of one numbering checked against another would mark unseen mail read
    const given = options.uidCeiling !== undefined || options.uidValidity !== undefined;
    if (given && (options.uidCeiling === undefined || options.uidValidity === undefined))
      throw new TypeError('markAllRead: uidCeiling and uidValidity go together');
    const { uidCeiling, uidValidity } = given
      ? { uidCeiling: options.uidCeiling ?? 0, uidValidity: options.uidValidity ?? null }
      : await this.store.folderCeiling(accountId, folder);
    if (uidCeiling <= 0) return { marked: 0, skipped: 0, uidCeiling: 0 };
    if (uidValidity === null) {
      this.log.error(
        { accountId, folder, uidCeiling },
        'mark all read refused: no UIDVALIDITY known for the folder',
      );
      throw new MessageMismatchError('unprovable', `${folder} has no known UIDVALIDITY`);
    }
    const op: MarkAllReadOp = {
      accountId,
      folder,
      uidCeiling,
      since,
      uidValidity,
      ...(options.marker ? { marker: options.marker } : {}),
    };
    this.markQueue.hold(op);
    let queued = false;
    try {
      return await this.markAllReadOnce(op, options);
    } catch (err) {
      // a renumbered folder stays renumbered; a stopped account has nothing left to push to
      if (!(err instanceof MessageMismatchError) && this.started.has(accountId)) {
        this.markQueue.enqueue(op);
        queued = true;
        this.log.warn({ err, accountId, folder }, 'mark all read failed, queued until the server takes it');
      }
      throw err;
    } finally {
      if (!queued) this.markQueue.release(op);
      this.scheduler.scheduleCountRefresh(accountId, [folder], PROMPT);
    }
  }

  private markAllReadOnce(
    op: MarkAllReadOp,
    options: Pick<MarkAllReadOptions, 'retryDelaysMs' | 'chunkRetryDelayMs' | 'onProgress'>,
  ): Promise<MarkAllReadResult> {
    const { accountId, folder, uidCeiling } = op;
    // the folder's server count is read again on the session that marked it, before it goes back
    const withClient: WithClient = (id, fn) =>
      this.withClient(id, async (client) => {
        const out = await fn(client);
        await this.scheduler.observeOn(id, client, [folder]);
        return out;
      });
    return markAllRead(withClient, accountId, folder, {
      ...(options.retryDelaysMs ? { retryDelaysMs: options.retryDelaysMs } : {}),
      ...(options.chunkRetryDelayMs === undefined ? {} : { chunkRetryDelayMs: options.chunkRetryDelayMs }),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      log: this.actionLog,
      uidCeiling,
      ...(op.uidValidity === undefined ? {} : { uidValidity: op.uidValidity }),
      skipUids: () => this.store.unreadUids(accountId, folder, uidCeiling),
    });
  }

  // ---- wiring

  private readonly credentials: CredentialsProvider = async (accountId) => {
    const account = await this.store.account(accountId);
    // removed or disabled: the connection manager stops the account, the engine's loops stop with it
    if (!account) {
      void this.forget(accountId);
      return null;
    }
    this.owners.set(accountId, account.userId);
    this.hosts.set(accountId, account.creds.host);
    this.profiles.set(accountId, providerProfile(account.creds.host, account.creds.oauthProvider));
    return account.creds;
  };

  /**
   * One tick of the connection manager: the folder list on connect (every tick in poll-only mode, where
   * nothing else runs), INBOX, then the folders the status scheduler asked for.
   */
  private readonly tick: TickHandler = (t) => {
    // shutting down: no new sync starts on a connection about to close
    if (this.closing) return Promise.resolve();
    return this.track(this.guardedTick(t));
  };

  private async guardedTick(t: Parameters<TickHandler>[0]): Promise<void> {
    try {
      await this.whileSyncing(t.accountId, () => this.runTick(t));
    } catch (err) {
      // The account row went while the tick ran (the API deletes it, then stops the account): a quiet stop.
      if (await this.accountGone(t.accountId)) {
        this.log.debug({ err, accountId: t.accountId }, 'account removed during its sync tick');
        await this.stop(t.accountId);
        return;
      }
      throw err;
    }
  }

  /** The account was stopped, or its row is gone. */
  private async accountGone(accountId: string): Promise<boolean> {
    if (!this.started.has(accountId)) return true;
    try {
      return (await this.store.account(accountId)) === null;
    } catch {
      return false;
    }
  }

  private async runTick({ accountId, client, reason, mode }: Parameters<TickHandler>[0]): Promise<void> {
    const tickStart = Date.now();
    const own = this.readOnly ? readOnlyClient(client) : client;
    const deps =
      mode === 'poll-only'
        ? this.syncDeps(
            async (_id, fn) => fn(own),
            // A sync that failed settles its rows after the tick's connection broke: its rules move on the pool.
            (id, fn) => (client.usable ? fn(own) : this.withClient(id, fn)),
          )
        : this.deps;
    if (reason === 'initial' || mode === 'poll-only') await this.sync.syncFolderList(deps, accountId);
    // Counts of every folder right after a connect, on a pooled client, alongside the INBOX sync.
    if (reason === 'initial' && mode === 'persistent') this.scheduler.fullPass(accountId);
    const inbox = await this.runFolderSync(deps, accountId, 'INBOX');
    // A new account: fill every other folder now, as a reindex, instead of waiting for STATUS to ask.
    // Not in poll-only mode: the walk borrows pool clients, past that account's connection budget.
    const isNew = inbox.mode === 'initial' && inbox.resetReason === null;
    if (isNew && mode === 'persistent' && !this.walked.has(accountId)) {
      this.walked.add(accountId);
      void this.reindex(accountId);
    }
    // Poll-only: the scheduler never opens a client for this account, so its STATUS rides this tick,
    // and the folders it finds changed are synced right below, on the same connection.
    if (mode === 'poll-only') await this.scheduler.runOn(accountId, own);
    await this.drain(accountId, deps);
    // a persistent account (again, after a time poll-only) gets its body index queue back
    if (reason === 'initial' && mode === 'persistent') this.startBodyIndex(accountId);
    if (mode === 'poll-only') await this.indexBodiesOnPoll(accountId, client, own, tickStart);
    if (mode === 'poll-only') await this.checkSendersOnPoll(accountId, client, own, tickStart);
  }

  /**
   * A poll-only account never gets the sender checks of the scheduler (no login of its own past its connection
   * budget): one batch of them runs here, last in the poll, on the poll's own connection, when the poll is still
   * well inside its time and not at all when it is slow. One batch per poll, so a backlog drains over a few polls.
   */
  private async checkSendersOnPoll(
    accountId: string,
    client: ImapFlow,
    own: ImapFlow,
    tickStart: number,
  ): Promise<void> {
    if (this.closing || !this.started.has(accountId) || !client.usable) return;
    const left = POLL_INDEX_UNTIL_MS - (Date.now() - tickStart);
    if (left < POLL_INDEX_MIN_MS) return;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), left);
    try {
      if (!(await hasSenderBacklog(this.db, accountId))) return;
      await backfillSenders(
        {
          db: this.db,
          log: this.log,
          withClient: async (_id, fn) => fn(own),
          lastUserActivity: () => this.bodies.lastUserActivity(),
          sleep: async () => {},
        },
        accountId,
        { signal: abort.signal, maxBatches: 1 },
      );
    } catch (err) {
      this.log.warn({ err, accountId }, 'sender check on the poll failed');
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * A poll-only account's bodies are filled on its poll's own connection, last in the poll, after its sync
   * work (rule 20: no other login for it), within the indexer's per-poll budget and well inside the poll's
   * wall clock. A queue left from when the account was persistent is stopped: it would lease pooled sessions.
   */
  private async indexBodiesOnPoll(
    accountId: string,
    client: ImapFlow,
    own: ImapFlow,
    tickStart: number,
  ): Promise<void> {
    const indexer = this.bodyIndexer;
    if (!indexer || this.closing || !this.started.has(accountId) || !client.usable) return;
    if (indexer.queued(accountId)) await indexer.stop(accountId, true);
    const left = POLL_INDEX_UNTIL_MS - (Date.now() - tickStart);
    const maxMs = Math.min(indexer.pollMs, left);
    if (maxMs < POLL_INDEX_MIN_MS) return;
    try {
      await indexer.runOn(accountId, async (_id, fn) => fn(own), { maxMs, alive: () => client.usable });
    } catch (err) {
      this.log.warn({ err, accountId }, 'body index on the poll failed');
    }
  }

  private pollOnly(accountId: string): boolean {
    return this.conn.health(accountId).mode === 'poll-only';
  }

  private syncDeps(withClient: WithClient, rulesWithClient: WithClient = withClient): EngineSyncDeps {
    return {
      db: this.db,
      withClient,
      rulesWithClient,
      log: this.log,
      emit: (accountId, e) => this.onSyncEvent(accountId, e),
      moveGuard: this.moveGuards,
      gone: this.gone,
      flagResync: this.flagResync,
      categories: {
        classifier: (accountId) => this.categorySettings.classifier(accountId),
        take: (accountId, folder, messageId, date) => this.carry.take(accountId, folder, messageId, date),
      },
      ...(this.onNewMessages ? { onNewMessages: this.onNewMessages } : {}),
    };
  }

  private folderOptions(accountId: string): FolderSyncOptions {
    const profile = this.profiles.get(accountId);
    const options: FolderSyncOptions = {};
    const backfill = this.backfill ?? profile?.backfill;
    if (backfill) options.backfill = backfill;
    if (profile?.labelStore) options.labelStore = true;
    if (profile?.ignoresChangedSince) options.trustChangedSince = false;
    if (profile?.snippetIndex) options.previews = true;
    // inside backfill_all_start .. backfill_all_complete, every fetch shows on the progress bar
    if (this.reindexes.has(accountId)) options.reportBackfill = true;
    return options;
  }

  private async runFolderSync(
    deps: EngineSyncDeps,
    accountId: string,
    folder: string,
    extra: Pick<FolderSyncOptions, 'onDemand'> = {},
  ): Promise<FolderSyncResult> {
    const options = { ...this.folderOptions(accountId), ...extra };
    if (folder === 'INBOX')
      options.screenNewMail = async (ids) =>
        this.filePromotions(
          deps.rulesWithClient,
          accountId,
          await this.applyRules(deps.rulesWithClient, accountId, ids),
        );
    const result = await this.whileSyncing(accountId, () =>
      this.sync.syncFolder(deps, accountId, folder, options),
    );
    if (this.started.has(accountId)) this.incomplete.note(accountId, folder, result);
    if (folder !== 'INBOX' && result.inserted > 0)
      await rememberFolder(this.db, accountId, folder).catch((err: unknown) =>
        this.log.warn({ err, accountId }, 'promotions: what the folder holds was not remembered'),
      );
    // rule 20: a poll-only account warms no bodies, it would open pool connections past its budget
    if (folder === 'INBOX' && result.inserted > 0 && !this.pollOnly(accountId)) this.prefetch(accountId);
    if (result.mode === 'initial' && result.inserted > 0) this.kickSnippets(accountId);
    return result;
  }

  /**
   * The block list and the inbox rules on the rows an incremental INBOX sync inserted, on the sync's own
   * connection and before the sync announces them. They only ever move mail; `readOnly` evaluates and logs.
   */
  private applyRules(
    withClient: WithClient,
    accountId: string,
    ids: string[],
    options: RulesOptions = {},
  ): Promise<RulesOutcome> {
    return applyRulesToNewMessages(
      {
        db: this.db,
        withClient,
        log: this.log,
        readOnly: this.readOnly,
        moveGuard: this.moveGuards,
        ...(this.ruleForwarder ? { forward: this.ruleForwarder } : {}),
        ...(this.onRuleProblem ? { onRuleProblem: this.onRuleProblem } : {}),
        queueFlagPush: (ref, flag) => this.queueFlagPush([ref], [flag], true),
        carry: this.carry,
        onFoldersChanged: (id, folders) => {
          this.scheduler.scheduleCountRefresh(id, folders);
          for (const f of folders) if (f !== 'INBOX') this.requestSync(id, f);
        },
      },
      accountId,
      'INBOX',
      ids.map((id) => ({ id })),
      options,
    );
  }

  /** What the rules left in the inbox and is advertising goes to the Promotions folder, when the account has one. */
  private filePromotions(
    withClient: WithClient,
    accountId: string,
    screened: RulesOutcome,
  ): Promise<RulesOutcome> {
    return screenPromotions(
      {
        db: this.db,
        withClient,
        log: this.log,
        readOnly: this.readOnly,
        moveGuard: this.moveGuards,
        carry: this.carry,
        onFoldersChanged: (id, folders) => {
          this.scheduler.scheduleCountRefresh(id, folders);
          for (const f of folders) if (f !== 'INBOX') this.requestSync(id, f);
        },
      },
      accountId,
      screened,
    );
  }

  /**
   * The last look at inbox mail before it goes to the Promotions folder: its structure and the headers no row holds.
   * With no mail, what the server can do. Not part of `MailEngine` (an extra the API probes).
   */
  promotionEvidence(
    accountId: string,
    mails: ReadonlyArray<{ uid: number; reason: FileReason }>,
  ): Promise<PromotionEvidence> {
    return promotionEvidence(this.withClient, accountId, mails);
  }

  /**
   * "Run now": the inbox rules on existing INBOX rows, on demand. `skipBlockList` applies the rules only (the
   * old backend's behaviour); new mail always gets the block list too. Never throws; rows no longer in INBOX
   * are left out of `remaining`.
   */
  applyInboxRules(accountId: string, rowIds: string[], options: RulesOptions = {}): Promise<RulesOutcome> {
    return this.applyRules(this.withClient, accountId, rowIds, options);
  }

  /** StatusScheduler: a folder's STATUS disagrees with the cache. */
  private requestSync(accountId: string, folder: string): boolean {
    if (this.closing || this.reindexes.has(accountId) || !this.started.has(accountId)) return false;
    if (this.isExcluded(accountId, folder)) return false;
    let queue = this.pending.get(accountId);
    if (!queue) {
      queue = new Set();
      this.pending.set(accountId, queue);
    }
    queue.add(folder);
    // poll-only accounts keep their connection budget: their next tick drains the queue
    if (this.conn.health(accountId).mode === 'persistent') void this.drain(accountId, this.deps);
    return true;
  }

  /** Syncs the queued folders one after the other; one drain per account at a time. */
  private drain(accountId: string, deps: EngineSyncDeps): Promise<void> {
    const running = this.drains.get(accountId);
    if (running) return running;
    const run = (async () => {
      for (;;) {
        const queue = this.pending.get(accountId);
        const [folder] = queue ?? [];
        if (!queue || folder === undefined) return;
        queue.delete(folder);
        if (this.isExcluded(accountId, folder)) continue; // left out after it was queued
        try {
          await this.runFolderSync(deps, accountId, folder);
        } catch (err) {
          if (!this.started.has(accountId)) return; // removed meanwhile
          this.log.warn({ err, accountId, folder }, 'requested folder sync failed');
        }
      }
    })().finally(() => this.drains.delete(accountId));
    this.drains.set(accountId, run);
    this.track(run);
    return run;
  }

  /**
   * A flag push from the idling session: its changes go straight to the cache (another client's star,
   * read or keyword), and only a push that cannot be applied that way resyncs the folder, whose flag
   * window would miss older mail on a server without a usable modseq.
   */
  private applyFlagPush(accountId: string, push: FlagsPush | undefined): void {
    const apply = this.sync.applyPushedFlags;
    const folder = push?.path || 'INBOX';
    if (
      !apply ||
      !push ||
      push.overflow ||
      push.changes.length === 0 ||
      this.closing ||
      !this.started.has(accountId) ||
      this.pollOnly(accountId) ||
      this.isExcluded(accountId, folder)
    ) {
      this.syncInBackground(accountId, folder);
      return;
    }
    this.track(
      apply(this.deps, accountId, push)
        .then((done) => {
          if (done === null) this.syncInBackground(accountId, folder);
        })
        .catch((err) => {
          if (!this.started.has(accountId)) return;
          this.log.warn({ err, accountId, folder }, 'flag push not applied, syncing the folder');
          this.syncInBackground(accountId, folder);
        }),
    );
  }

  private syncInBackground(accountId: string, folder: string): void {
    if (this.closing || !this.started.has(accountId) || this.isExcluded(accountId, folder)) return;
    // rule 20: a poll-only account's pool serves the user's commands; its resyncs ride the next tick's connection
    if (this.pollOnly(accountId)) {
      this.requestSync(accountId, folder);
      return;
    }
    this.track(
      this.runFolderSync(this.deps, accountId, folder).catch((err) => {
        if (this.started.has(accountId))
          this.log.warn({ err, accountId, folder }, 'background folder sync failed');
      }),
    );
  }

  private foldersInBackground(accountId: string): void {
    // every poll-only tick lists the folders first
    if (this.closing || this.pollOnly(accountId)) return;
    void this.track(this.sync.syncFolderList(this.deps, accountId));
  }

  /** Runs `fn` counted as a sync of the account (the body indexer waits while one runs). */
  private async whileSyncing<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    this.syncing.set(accountId, (this.syncing.get(accountId) ?? 0) + 1);
    try {
      return await fn();
    } finally {
      const n = (this.syncing.get(accountId) ?? 1) - 1;
      if (n > 0) this.syncing.set(accountId, n);
      else this.syncing.delete(accountId);
    }
  }

  /**
   * The background body indexer's queue of the account, when the engine has one. A poll-only account gets
   * none: each fetch there would be a login of its own, past its connection budget; its polls fill it.
   */
  private startBodyIndex(accountId: string): void {
    if (this.closing || !this.bodyIndexer || !this.started.has(accountId)) return;
    // a poll-only account's bodies are filled during its polls (indexBodiesOnPoll)
    if (this.pollOnly(accountId)) return;
    this.bodyIndexer.start(accountId);
  }

  /**
   * Progress of the account's background body indexer (not in MailEngine: /api/health reads it when the
   * engine has it). Undefined when the indexer is off or does not run for the account.
   */
  bodyIndexProgress(accountId: string): BodyIndexProgress | undefined {
    return this.bodyIndexer?.progress(accountId);
  }

  /**
   * Whether background work that is not the mail's own (the semantic indexer) should wait: the user acted in
   * the last BODY_INDEX_QUIET_MS (all accounts) or a sync or reindex of `accountId` runs. Same signals as the
   * body indexer's gate.
   */
  backgroundBusy(accountId: string): boolean {
    return (
      Date.now() - this.bodies.lastUserActivity() < BODY_INDEX_QUIET_MS ||
      (this.syncing.get(accountId) ?? 0) > 0 ||
      this.reindexes.has(accountId)
    );
  }

  private kickSnippets(accountId: string): void {
    if (this.started.has(accountId)) {
      void this.snippets.kick(accountId);
      void this.senderChecks.kick(accountId);
    }
  }

  private prefetch(accountId: string): void {
    if (this.closing || !this.prefetchBodies || this.prefetching.has(accountId)) return;
    this.prefetching.add(accountId);
    this.track(
      prefetchRecentBodies({ db: this.db, bodies: this.bodies, log: this.log }, accountId)
        .catch((err) => this.log.warn({ err, accountId }, 'body prefetch failed'))
        .finally(() => this.prefetching.delete(accountId)),
    );
  }

  /**
   * Opt-in catch-up of the bodies the read model lacks, oldest accounts' newest mail first, one body every
   * couple of seconds. A poll-only account is left out: each fetch there would be a login of its own.
   */
  private kickBodyBackfill(accountId: string): void {
    // the body indexer does the same work, paced and resumable: the two never run side by side
    if (this.closing || !this.bodyBackfill || this.bodyIndexer || this.backfilling.has(accountId)) return;
    if (this.pollOnly(accountId)) {
      this.log.warn({ accountId }, 'body backfill skipped: the account is poll-only');
      return;
    }
    const abort = new AbortController();
    this.backfilling.set(accountId, abort);
    this.log.info({ accountId }, 'body backfill started');
    this.track(
      backfillBodies(
        {
          db: this.db,
          bodies: this.bodies,
          log: this.log,
          cooldownUntil: (id) => this.conn.health(id).cooldownUntil,
        },
        accountId,
        { signal: abort.signal },
      )
        .catch((err) => this.log.warn({ err, accountId }, 'body backfill failed'))
        .finally(() => {
          if (this.backfilling.get(accountId) === abort) this.backfilling.delete(accountId);
        }),
    );
  }

  /** Rule 44.10: right after new mail lands in INBOX, store the bodies of the newest few. */
  private warm(accountId: string, e: Extract<WsEvent, { type: 'new_messages' }>): void {
    if (this.closing || !this.prefetchBodies || e.folder !== 'INBOX' || this.pollOnly(accountId)) return;
    // the event carries the last five only: a bigger batch is an import, not new mail to warm
    if (e.count > WARM_MAX_NEW_MESSAGES) return;
    const refs = e.messages.flatMap((m) =>
      typeof m.uid === 'number' ? [{ id: m.id, accountId, folder: e.folder, uid: m.uid }] : [],
    );
    const profile = this.profiles.get(accountId) ?? {};
    this.track(
      warmNewBodies({ bodies: this.bodies, log: this.log, profile }, refs).catch((err) =>
        this.log.warn({ err, accountId }, 'body warm failed'),
      ),
    );
  }

  private async runReindex(accountId: string): Promise<void> {
    this.publish(accountId, ws.backfillAllStart(accountId));
    try {
      const list = await this.sync.syncFolderList(this.deps, accountId);
      const profile = this.profiles.get(accountId);
      const skipped = (path: string) => {
        const lower = path.toLowerCase();
        return (
          (profile?.skipFolderPatterns ?? []).some((p) => lower.includes(p)) ||
          (profile?.skipFolderNames ?? []).includes(lower)
        );
      };
      const others = (list?.folders ?? [])
        .filter(
          (f) => !f.noSelect && f.path !== 'INBOX' && !skipped(f.path) && !this.isExcluded(accountId, f.path),
        )
        .map((f) => f.path)
        .sort();
      for (const folder of ['INBOX', ...others]) {
        // the choice may change while the walk runs (the first-run screen saves it during the first walk)
        if (this.isExcluded(accountId, folder)) continue;
        try {
          await this.runFolderSync(this.deps, accountId, folder);
        } catch (err) {
          this.log.warn({ err, accountId, folder }, 'reindex: folder skipped');
        }
      }
    } catch (err) {
      this.log.warn({ err, accountId }, 'reindex failed');
    } finally {
      this.publish(accountId, ws.backfillAllComplete(accountId));
      this.kickSnippets(accountId);
    }
  }

  private async queueFlagPush(refs: MessageRef[], flags: Flag[], value: boolean): Promise<void> {
    const markers = flags.map((f) => FLAG_MARKERS[f]).filter((m): m is 'read' | 'star' => m !== undefined);
    if (markers.length === 0) return;
    for (const ref of refs) {
      const row = await this.store.messageAt(ref.accountId, ref.folder, ref.uid).catch(() => null);
      if (!row) continue;
      const at: FlagPushTarget = {
        folder: ref.folder,
        uid: ref.uid,
        uidValidity: row.uidValidity,
        messageId: row.messageId,
      };
      for (const flag of markers)
        this.flagQueue.enqueue({ accountId: ref.accountId, messageId: row.id, flag, value, at });
    }
  }

  /**
   * Takes back the account's changes the server had not confirmed when the process stopped, and holds their
   * rows at once. One whose message the cache no longer names (gone, renumbered folder, another Message-ID)
   * is given up with a warning. Read-only mode replays nothing: the rows stay for a writing engine.
   */
  private async restorePending(accountId: string): Promise<void> {
    if (!this.pendingStore || this.readOnly) return;
    let rows: PendingRow[];
    try {
      rows = await this.pendingStore.load(accountId);
    } catch (err) {
      this.log.error(
        { err, accountId },
        'pending flag pushes not read: changes the server had not confirmed before the restart are not replayed',
      );
      return;
    }
    for (const row of rows) {
      const abandon = await this.restoreOne(row).catch((err: unknown) => {
        this.log.warn({ err, accountId, folder: row.folder }, 'pending flag push not restored');
        return null;
      });
      if (!abandon) continue;
      this.log.warn(
        { accountId, folder: row.folder, uid: row.uid, uidCeiling: row.uidCeiling, reason: abandon },
        'pending flag push abandoned after the restart, reverting to server truth',
      );
      await this.pendingStore.remove(row.id).catch((err: unknown) => {
        this.log.warn({ err, accountId }, 'abandoned pending flag push not removed');
      });
    }
  }

  /** Null when restored (or already queued), else why it is given up. */
  private async restoreOne(row: PendingRow): Promise<string | null> {
    const { accountId, folder } = row;
    if (row.uidCeiling !== null) {
      // a ceiling without its UIDVALIDITY cannot be checked on the server: never replayed
      if (row.uidValidity === null) return 'uidvalidity_unknown';
      const cached = await this.store.folderCeiling(accountId, folder);
      if (cached.uidValidity !== null && cached.uidValidity !== row.uidValidity) return 'uidvalidity_changed';
      const op = markAllReadOpOf({ ...row, uidCeiling: row.uidCeiling });
      if (this.markQueue.restore(op, row.attempts, row.id))
        await this.store.holdRead(accountId, folder, op.uidCeiling, op.since);
      return null;
    }
    const changes = [
      ...row.addFlags.map((f) => ({ flag: FLAG_MARKERS[f], value: true })),
      ...row.removeFlags.map((f) => ({ flag: FLAG_MARKERS[f], value: false })),
    ];
    const [change] = changes;
    if (row.uid === null || changes.length !== 1 || !change?.flag) return 'unreadable';
    const at: FlagPushTarget = {
      folder,
      uid: row.uid,
      uidValidity: row.uidValidity,
      messageId: row.messageId,
    };
    const cached = await this.store.messageAt(accountId, folder, row.uid);
    if (!cached) return 'gone';
    const changed = targetChanged(at, { uidValidity: cached.uidValidity, messageId: cached.messageId });
    if (changed) return changed;
    const op = {
      accountId,
      messageId: cached.id,
      flag: change.flag,
      value: change.value,
      attempts: row.attempts,
      at,
      createdAt: row.createdAt,
    };
    if (this.flagQueue.restore(op, row.id))
      await this.store.setFlagMarker(cached.id, change.flag, new Date());
    return null;
  }

  /**
   * After a STORE of the user's, the folder's server count (what the sidebar shows, rule 70) is read
   * again on the same session, before it goes back to the pool: the count follows the change in the time
   * of one STATUS, whatever the connection mode, instead of after the prompt timer and a second lease
   * (which waits behind a sync holding the pool) or, on a poll-only account, after the next tick.
   */
  private countsAfterStore(refs: readonly MessageRef[]): {
    afterStore: (client: ImapFlow, accountId: string, folder: string) => Promise<void>;
    announce: () => void;
  } {
    // At most OBSERVED_FOLDERS_PER_ACTION folders per account, INBOX first: a bulk action over many
    // folders (a search result) must not hold the account's flag lock for a STATUS per folder. The
    // others wait for the prompt refresh, as before. One `folder_counts` per account and action.
    const allowed = new Map<string, Set<string>>();
    for (const [accountId, group] of groupBy(refs, (r) => r.accountId)) {
      const folders = [...new Set(group.map((r) => r.folder))].sort(
        (a, b) => Number(b.toUpperCase() === 'INBOX') - Number(a.toUpperCase() === 'INBOX'),
      );
      allowed.set(accountId, new Set(folders.slice(0, OBSERVED_FOLDERS_PER_ACTION)));
    }
    const observed = new Set<string>();
    return {
      afterStore: async (client, accountId, folder) => {
        if (!allowed.get(accountId)?.has(folder)) return;
        if (await this.scheduler.observeOn(accountId, client, [folder], { announce: false }))
          observed.add(accountId);
      },
      announce: () => {
        for (const accountId of observed) this.scheduler.announceCounts(accountId);
        observed.clear();
      },
    };
  }

  private refreshCounts(refs: MessageRef[]): void {
    for (const [accountId, group] of groupBy(refs, (r) => r.accountId))
      this.scheduler.scheduleCountRefresh(accountId, [...new Set(group.map((r) => r.folder))], PROMPT);
  }

  /**
   * Checks the ref against the server under the folder's lock (UIDVALIDITY, then Message-ID; a message
   * without a Message-ID passes only on a ref that carries its UIDVALIDITY), then runs `fn` on the same
   * selection. A refusal is thrown after the client went back to the pool: a healthy
   * session is not discarded because the message moved. Every caller only reads, so a pooled session that
   * dropped under the read gets one more try over a fresh login, whose SELECT sees the folder as it is now:
   * Dovecot closes a session whose selected folder another client deleted and created again only once it
   * reads from it, after the pool's NOOP passed and the stale UIDVALIDITY check let the read through (INV-06).
   */
  private async onServerMessage<T>(ref: MessageRef, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    let verdict: Verdict<T>;
    try {
      verdict = await this.withClient(ref.accountId, (client) => this.checkedRead(client, ref, fn));
    } catch (err) {
      if (!isTransientImapError(err)) throw err;
      this.log.warn(
        { accountId: ref.accountId, folder: ref.folder, uid: ref.uid, err },
        'server read failed, retrying on a fresh login',
      );
      verdict = await this.withFreshLogin(ref.accountId, (client) => this.checkedRead(client, ref, fn));
    }
    if (!verdict.ok) throw verdict.error;
    return verdict.value;
  }

  private async checkedRead<T>(
    client: ImapFlow,
    ref: MessageRef,
    fn: (client: ImapFlow) => Promise<T>,
  ): Promise<Verdict<T>> {
    const lock = await client.getMailboxLock(ref.folder);
    try {
      if (uidValidityChanged(client, ref))
        return {
          ok: false,
          error: new MessageMismatchError('uidvalidity_changed', `${ref.folder} was renumbered`),
        };
      const ids = await fetchIdentities(client, [ref.uid]);
      const identity = await verifyIdentity(client, ref.uid, ids.get(ref.uid), ref.messageId);
      if (identity === 'absent')
        return { ok: false, error: new NotFoundError(`no message at UID ${ref.uid} in ${ref.folder}`) };
      // No Message-ID on either side (some senders omit it): UID plus a checked UIDVALIDITY names the
      // message (RFC 3501), as for setFlags and copy, and a read changes nothing.
      const named =
        identity === 'match' ||
        (identity === 'unprovable' &&
          ref.uidValidity !== undefined &&
          client.mailbox !== false &&
          client.mailbox.uidValidity != null);
      if (!named)
        return {
          ok: false,
          error: new MessageMismatchError(
            identity,
            `UID ${ref.uid} in ${ref.folder} is not the expected message`,
          ),
        };
      return { ok: true, value: await fn(client) };
    } finally {
      lock.release();
    }
  }

  private rememberUid(accountId: string, folder: string, uid: number, uidValidity: number): void {
    const key = issuedKey(accountId, folder, uid);
    this.issuedUids.delete(key);
    this.issuedUids.set(key, uidValidity);
    if (this.issuedUids.size > ISSUED_UIDS_LIMIT) {
      const oldest = this.issuedUids.keys().next().value;
      if (oldest !== undefined) this.issuedUids.delete(oldest);
    }
  }

  private onConnEvent(e: ConnEvent): void {
    switch (e.type) {
      case 'account_error':
        void this.errorOrder.run(e.accountId, async () => {
          try {
            await this.store.setAccountError(e.accountId, e.error, e.code);
          } catch (err) {
            this.log.error({ err, accountId: e.accountId }, 'could not store the account error');
          }
          this.publish(e.accountId, ws.accountError(e.accountId, e.error, e.code));
        });
        return;
      case 'account_connected':
        void this.errorOrder.run(e.accountId, async () => {
          try {
            await this.store.clearAccountError(e.accountId);
          } catch (err) {
            this.log.error({ err, accountId: e.accountId }, 'could not clear the account error');
          }
          this.publish(e.accountId, ws.accountConnected(e.accountId));
        });
        // a mark all read queued while the account was away goes out now, not on the next tick
        if (!this.readOnly) void this.markQueue.reconcile();
        return;
      case 'exists_hint':
        // the connection manager already runs a tick for it
        this.publish(e.accountId, { type: 'exists_hint', accountId: e.accountId, delta: e.delta });
        return;
      case 'flags_changed':
        this.applyFlagPush(e.accountId, e.push);
        return;
      case 'expunged':
        this.syncInBackground(e.accountId, 'INBOX');
        return;
      default:
        return;
    }
  }

  /** Every event of the sync and status layers: counts first, then the listeners. */
  private onSyncEvent(accountId: string, e: WsEvent): void {
    if ((COUNT_REFRESH_EVENTS as readonly string[]).includes(e.type)) {
      const folder = 'folder' in e && typeof e.folder === 'string' ? [e.folder] : [];
      // what the unread counter shows changed: refresh within a second, not five (#49)
      this.scheduler.scheduleCountRefresh(accountId, folder, { prompt: e.type !== 'backfill_complete' });
    }
    if (e.type === 'new_messages') this.warm(accountId, e);
    this.publish(accountId, e);
  }

  private publish(accountId: string, e: WsEvent): void {
    const event: EngineEvent | null = toEngineEvent(e);
    if (!event) return;
    this.emitter.emit(event);
    if (!this.bus) return;
    const owner = this.owners.get(accountId);
    if (owner) this.bus.publish(owner, event);
    else
      this.log.warn(
        { accountId, type: event.type },
        'engine event for an account with no known owner dropped',
      );
  }

  // ---- folders left out of the sync

  /** INBOX is always synced, whatever the stored choice says. */
  private isExcluded(accountId: string, folder: string): boolean {
    return !isInboxPath(folder) && (this.excluded.get(accountId)?.has(folder) ?? false);
  }

  private async readSelection(accountId: string): Promise<Set<string>> {
    return new Set((await this.selection.excluded(accountId)).filter((p) => !isInboxPath(p)));
  }

  /**
   * At start. A choice that cannot be read leaves every folder synced (the default, and what the old backend
   * does): more traffic, never less mail. A database without the table yet is the same, without the warning.
   */
  private loadSelection(accountId: string): Promise<void> {
    return this.selectionOrder.run(accountId, async () => {
      try {
        this.excluded.set(accountId, await this.readSelection(accountId));
      } catch (err) {
        this.excluded.delete(accountId);
        if (!isMissingTable(err))
          this.log.warn({ err, accountId }, 'folder sync selection unreadable: every folder is synced');
      }
    });
  }

  /** The status scheduler sees only the synced folders: a left-out folder gets no STATUS either. */
  private withoutExcluded(store: StatusStore): StatusStore {
    return {
      listSelectable: async (accountId) =>
        (await store.listSelectable(accountId)).filter((f) => !this.isExcluded(accountId, f.path)),
      nextRevision: () => store.nextRevision(),
      recordSample: (folderId, revision, sample) => store.recordSample(folderId, revision, sample),
      recordError: (folderId, revision, message) => store.recordError(folderId, revision, message),
      checkpoint: (folderId, sample) => store.checkpoint(folderId, sample),
    };
  }

  private startBackground(): void {
    if (this.backgroundStarted) return;
    this.backgroundStarted = true;
    this.scheduler.start();
    this.staleness.start();
    this.freshness.start();
    if (!this.readOnly) {
      this.flagQueue.start();
      this.markQueue.start();
    }
  }

  private refuseIfReadOnly(method: Mutation): void {
    if (this.readOnly) {
      this.refusedReadOnly(method, 1);
      throw new ReadOnlyError(method);
    }
  }

  private refusedReadOnly(method: Mutation, count: number): void {
    this.log.warn({ method, count }, 'IMAP read-only mode: change refused');
  }
}

function issuedKey(accountId: string, folder: string, uid: number): string {
  return `${accountId}\u0000${folder}\u0000${uid}`;
}

/** One window of a part (`readPartWindow`). */
export type PartWindow = {
  bytes: Uint8Array;
  /** The server removed the transfer encoding (FETCH BINARY). */
  binary: boolean;
  meta?: { type: string; encoding: string | null; size: number | null };
};

/** Part number to node of a BODYSTRUCTURE; a single-part message has no number, but part 1 is its body. */
function structureParts(root: MessageStructureObject | undefined): Map<string, MessageStructureObject> {
  const parts = new Map<string, MessageStructureObject>();
  const walk = (node: MessageStructureObject | undefined) => {
    if (!node) return;
    if (node.part) parts.set(node.part, node);
    for (const child of node.childNodes ?? []) walk(child);
  };
  walk(root);
  if (root && !root.part && !root.childNodes) parts.set('1', root);
  return parts;
}
