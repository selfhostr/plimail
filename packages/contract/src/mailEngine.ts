// The only boundary between the API (apps/api) and the IMAP engine (packages/imap).
// Frozen (issue #3): any change goes through a PR reviewed by both.
import type { WsServerEvent, WsServerEventType } from './ws.ts';

/**
 * A message on the server. The engine acts on it only when the folder still has this UIDVALIDITY and
 * the message at the UID still has this Message-ID (null: the engine checks other evidence instead).
 */
export type MessageRef = {
  accountId: string;
  folder: string;
  uid: number;
  /**
   * Optional only for the transition: packages/imap's tests build refs without it. It becomes required
   * once they set it (listed in the PR that added it); until then, an absent value is not checked.
   */
  uidValidity?: number;
  messageId: string | null;
  /**
   * What the caller's cache knows about a message that has no Message-ID: the engine accepts it for a move
   * when the message at the UID has this sender, subject and INTERNALDATE and no twin (INV-01).
   */
  fallback?: { from: string | null; subject: string | null; internalDate: Date | string | null };
};

export type Flag = '\\Seen' | '\\Flagged' | '\\Answered' | '\\Draft' | (string & {});

export type StoredBody = { html: string | null; text: string | null; attachments: AttachmentMeta[] };

export type AttachmentMeta = {
  partId: string;
  filename: string | null;
  contentType: string;
  size: number;
  /** The part's Content-ID without angle brackets, so `cid:` images resolve without reading the raw message. */
  contentId?: string | null;
};

/** One MIME part read from the server, transfer encoding removed. */
export type FetchedPart = {
  partId: string;
  contentType: string;
  filename: string | null;
  data: Uint8Array;
};

/** Why a ref was left untouched. `uidvalidity_changed`: the folder was renumbered since the ref was read. */
export type RefusalReason = 'mismatch' | 'unprovable' | 'uidvalidity_changed';

export type MoveFailureReason = RefusalReason | 'stale' | 'not_moved' | 'same_folder';

/** Every ref ends up in exactly one list. `newUid` is null when the server does not say (no UIDPLUS). */
export type MoveResult = {
  moved: Array<{ from: MessageRef; newUid: number | null }>;
  failed: Array<{ ref: MessageRef; reason: MoveFailureReason }>;
};

/**
 * Per ref: `removed` (expunged now), `gone` (nothing at that UID any more), a refusal (left untouched),
 * or `failed` (the expunge was not confirmed).
 */
export type RemoveOutcome = 'removed' | 'gone' | RefusalReason | 'failed';

export type RemoveResult = Array<{ ref: MessageRef; outcome: RemoveOutcome }>;

/** `not_a_draft`: the message at the UID has no `\Draft` flag, so it was left untouched. */
export type RemoveDraftOutcome = 'removed' | 'gone' | 'not_a_draft';

/** Header values to look for in a Drafts folder; any match counts. Message-IDs keep their angle brackets. */
export type DraftQuery = { inReplyTo?: string[]; references?: string[] };

/**
 * The connection layer's state of an account: `idle` (persistent connection, waiting in IDLE or between
 * polls), `syncing`, `polling` (poll-only tick), `reconnecting` (after a failure, backoff included), `failed`
 * (the reconnect ladder gave up until an explicit retry), `stopped`.
 */
export type AccountState = 'idle' | 'syncing' | 'polling' | 'reconnecting' | 'failed' | 'stopped';

export type AccountHealth = {
  connected: boolean;
  /** A snapshot: false for a moment while a command runs. Health checks read `problem`, not this. */
  idling: boolean;
  /**
   * `idle`: a persistent connection runs IDLE. `poll`: polled at an interval (over the per-host budget, or a
   * server without IDLE). null: not connected.
   */
  mode: 'idle' | 'poll' | null;
  lastSyncAt: string | null;
  lastError: string | null;
  /** ISO time the reconnect backoff ends, when the account is waiting after a failure; else null. */
  cooldownUntil?: string | null;
  state: AccountState;
  /**
   * The engine's verdict: which invariant is broken, in words (IDLE expected but missing on several checks in
   * a row, no sync for too long, reconnect ladder exhausted...); null when the account is fine.
   */
  problem: string | null;
  /** Milliseconds since `lastSyncAt`, or since the account was started when it never synced. */
  lastSyncAgeMs: number;
};

/** `fetchBody` options. `background`: a prefetch (hover, warm-up), not the user reading the message. */
export type FetchBodyOptions = { background?: boolean };

/** `fetchHeaders(ref, { withFlags: true })`: the header block and the server's flags, from one FETCH. */
export type HeadersWithFlags = { headers: Uint8Array; flags: string[] };

/**
 * A UID ceiling and the UIDVALIDITY it belongs to, read together (one snapshot of the cache): only messages
 * up to this UID, what the user saw when they clicked, and refused when the folder was renumbered since.
 * Both or neither: without them the engine reads both from its cache in one query. 0 marks nothing.
 */
export type MarkAllReadCeiling =
  | { uidCeiling: number; uidValidity: number }
  | { uidCeiling?: never; uidValidity?: never };

export type MarkAllReadOptions = MarkAllReadCeiling & {
  onProgress?: (done: number, total: number) => void;
  /**
   * The caller's bracket around the operation, not an identifier: `begin` when the engine takes it, `end`
   * once the server confirmed it or the engine gave it up. When the retries fail the call throws but the
   * engine queues the operation and replays it on reconnect (one per folder, a later call replaces an earlier
   * one), so `end` may come long after the call returned or threw.
   */
  marker?: { begin(): void; end(): void };
};

export type MarkAllReadResult = {
  /** Messages `\Seen` was added to. */
  marked: number;
  /** Unseen messages under the ceiling left alone because the cache holds them as unread. */
  skipped: number;
  uidCeiling: number;
};

/** `applyInboxRules` options. `skipBlockList`: the rules only ("run now"); new mail always gets the block list. */
export type InboxRulesOptions = { skipBlockList?: boolean };

export type InboxRulesOutcome = {
  /**
   * `not_run`: the rules did not act at all on these rows (an error before any message was handled, the
   * account gone, read-only mode with mail the rules would have moved): not the same as "nothing matched".
   * `ran` otherwise, including a run where no rule matched.
   */
  status: 'ran' | 'not_run';
  /**
   * Rows another run was handling at the time (the sync's screening, a second "run now"): left alone by this
   * call, so neither matched nor unmatched. They may or may not be in `remaining`.
   */
  skipped: string[];
  /** Rows still in the folder after the rules ran. */
  remaining: string[];
  /** Part of `remaining` a mark_read rule silenced: no sound, toast or push. */
  muted: string[];
  /** Mail a notify rule filed elsewhere: alert for it as for inbox mail. */
  notify: Array<{ id: string; folder: string }>;
};

/**
 * The WebSocket events the engine emits, in the wire format of `ws.ts`: the API forwards them as they
 * are, except `folder_counts` (coalesced per account) and `exists_hint` (dropped, the frontend ignores it).
 * The others (`message_flags`, `folder_updated`, `folder_emptied`, `scheduled_changed`, `snooze_wakeup`,
 * `mail_import_progress`, ...) are emitted by the API after its own calls.
 */
export const ENGINE_EVENT_TYPES = [
  'new_messages',
  'exists_hint',
  'sync_complete',
  'flags_synced',
  'folders_synced',
  'folder_counts',
  'account_connected',
  'account_error',
  'backfill_all_start',
  'backfill_progress',
  'backfill_complete',
  'backfill_all_complete',
  'drafts_changed',
] as const satisfies readonly WsServerEventType[];

export type EngineEventType = (typeof ENGINE_EVENT_TYPES)[number];

/**
 * The five categories of a message (`messages.category`). Stored in the database only, never as an IMAP
 * keyword. NULL in the column means "not chosen yet" and is shown as `primary`.
 */
export type MessageCategory = 'primary' | 'newsletter' | 'promotion' | 'automated' | 'social';

/**
 * The engine subset of `WsServerEvent`. Every event names its account: `sync_complete` with a null
 * account (manual sync of all accounts) is the API's, not the engine's.
 *
 * Semantics the engine guarantees:
 * - `new_messages`: `count` is the new unread rows kept after block list and rules, not an EXISTS delta;
 *   `messages` are the last 5 previews; `alertMessages`/`alertCount` before muting, which the API applies.
 * - `sync_complete`: on a tick, the folder content changed (rows inserted or removed, reconcile
 *   included), never "a tick finished"; on `syncFolder`, once at the end of each run that ends normally.
 * - `folder_counts`: one STATUS cycle of the account is done (the API refetches the counts).
 * - `account_error`: after the error and its code are stored; deduplicated on (code, error) by the engine.
 * - `account_connected`: on the first successful sync of a session (persistent connection or poll mode),
 *   never on a login or connect alone; when a stored error clears; after an explicit retry forgot it.
 * - `drafts_changed`: the Drafts folder gained or lost rows.
 */
export type EngineEvent =
  | Extract<WsServerEvent, { type: Exclude<EngineEventType, 'sync_complete'> }>
  | { type: 'sync_complete'; accountId: string };

/** The event delivered to a listener of `type`. */
export type EngineEventOf<T extends EngineEventType> = Extract<EngineEvent, { type: T }>;

/** I6. Idempotent. */
export type MoveGuard = { release(): void };

export interface MailEngine {
  /**
   * Connects the account and starts its sync. Idempotent: the API calls it for every account of a user
   * on every WebSocket connect; a running account is left as it is, an account in error retries.
   */
  start(accountId: string): Promise<void>;
  stop(accountId: string): Promise<void>;
  /**
   * Explicit retry (`POST /api/accounts/:id/reconnect`): forgets the recorded error and the backoff, then
   * connects again now. Emits `account_connected` or `account_error`.
   */
  reconnect(accountId: string): Promise<void>;
  /**
   * Full backfill of every folder (`POST /api/accounts/:id/reindex`). Resolves when it is done; a call
   * while one runs joins it. Progress comes as `backfill_all_start`, `backfill_progress`,
   * `backfill_complete`, `backfill_all_complete`.
   */
  reindex(accountId: string): Promise<void>;
  /** Refreshes the folder list (LIST); emits `folders_synced` when it changed. */
  syncFolders(accountId: string): Promise<void>;
  /**
   * Pulls one folder now (on demand). A run that ends normally emits exactly one `sync_complete`, even when
   * nothing changed, as the old `syncFolderOnDemand` (specs/ws.md#sync_complete). A run that throws only
   * emits what a tick would (rows it wrote); the ticks keep emitting it only when the content changed.
   */
  syncFolder(accountId: string, folder: string): Promise<void>;
  /**
   * The stored body, read from the server when not stored yet. `background`: a prefetch, which leaves the
   * user-activity stamp alone and takes the low-priority connection path.
   */
  fetchBody(ref: MessageRef, opts?: FetchBodyOptions): Promise<StoredBody>;
  /**
   * Reads parts of one message (attachments, text/calendar), in the order asked; a part id that does not
   * exist is left out. Same checks as `fetchRaw`.
   */
  fetchParts(ref: MessageRef, partIds: string[]): Promise<FetchedPart[]>;
  /** The whole message as stored on the server. Throws when the ref no longer names the message. */
  fetchRaw(ref: MessageRef): Promise<Uint8Array>;
  /**
   * The raw header block of one message, byte for byte as the server holds it (mail headers are not always
   * UTF-8: the caller decodes). Same checks as `fetchRaw`. `withFlags` adds the server's flags of
   * the same message from the same FETCH (read receipts must not trust the synced row: `$MDNSent` may have
   * been set by another client since). Throws when the server answers no FLAGS.
   */
  fetchHeaders(ref: MessageRef): Promise<Uint8Array>;
  fetchHeaders(ref: MessageRef, opts: { withFlags: true }): Promise<HeadersWithFlags>;
  /**
   * `UID SEARCH HEADER Message-ID` in one folder: the UID, or null. `since`: only mail the server received since
   * that day, so a server without a header index does not read a whole large folder.
   */
  findUidByMessageId(
    accountId: string,
    folder: string,
    messageId: string,
    opts?: { since?: Date },
  ): Promise<number | null>;
  /** Searches a Drafts folder by `In-Reply-To` and `References`: the matching drafts. */
  findDrafts(accountId: string, folder: string, query: DraftQuery): Promise<MessageRef[]>;
  setFlags(refs: MessageRef[], flags: Flag[], mode: 'add' | 'remove'): Promise<void>;
  /** Checks UIDVALIDITY and Message-ID of each ref; a ref that fails is reported, never moved. */
  move(refs: MessageRef[], target: string): Promise<MoveResult>;
  /**
   * I6: until `release`, a sync does not delete the rows of `refs` and does not insert a row for the UIDs
   * `move` gives them in the destination. Take it before `move`, release it in a `finally` after the
   * database update. A guard never released expires after 10 minutes.
   */
  guardMove(refs: MessageRef[]): MoveGuard;
  /** Checks UIDVALIDITY and Message-ID of each ref; a ref that fails is reported, never expunged. */
  remove(refs: MessageRef[]): Promise<RemoveResult>;
  /**
   * Expunges a draft the caller has no row for (a UID the composer saved itself). The only check is the
   * `\Draft` flag on the server copy: use `remove` whenever a Message-ID is known.
   */
  removeDraft(accountId: string, folder: string, uid: number): Promise<RemoveDraftOutcome>;
  /** Expunges every message of the folder, without Message-ID checks; the number removed. */
  emptyFolder(accountId: string, folder: string): Promise<number>;
  /**
   * APPEND once, never retried. The new UID, or null when the server does not say (no UIDPLUS).
   * `internalDate`: the date the server stores the message with (an imported message keeps its own); absent,
   * the time of the APPEND.
   */
  append(
    accountId: string,
    folder: string,
    raw: Uint8Array,
    flags: Flag[],
    internalDate?: Date,
  ): Promise<number | null>;
  /**
   * `\Seen` on the folder's unseen messages up to a UID ceiling, so mail that arrives meanwhile stays
   * unread. Rows the cache holds as unread when the server search runs are skipped: the caller marks its
   * rows read first. Refused (read-only mode, folder renumbered since the ceiling, no UIDVALIDITY known for
   * the folder: `MessageMismatchError` with `unprovable`) by throwing. Durable: when
   * the retries fail it throws, keeps the caller's rows read in the cache and replays the operation once the
   * account is connected again (see `MarkAllReadOptions.marker`).
   */
  markAllRead(accountId: string, folder: string, options?: MarkAllReadOptions): Promise<MarkAllReadResult>;
  /** A reindex of the account is running, the API's or the one the engine starts for a new account. */
  reindexRunning(accountId: string): boolean;
  /**
   * The inbox rules (and the block list, unless `skipBlockList`) on existing INBOX rows, on demand ("run
   * now"). Never throws for one message; rows no longer in INBOX are left out of `remaining`.
   */
  applyInboxRules(
    accountId: string,
    rowIds: string[],
    options?: InboxRulesOptions,
  ): Promise<InboxRulesOutcome>;
  health(accountId: string): AccountHealth;
  /**
   * Sets one category on messages of the user's accounts, as chosen (`primary` is stored as `primary`, not
   * NULL, so a resync or `recategorize` leaves it alone). Database only, no IMAP. Returns the row ids it
   * changed: an id of another user's message is skipped, never written.
   */
  setCategory(userId: string, messageRowIds: string[], category: MessageCategory): Promise<string[]>;
  /**
   * Gives the account's uncategorized live rows (NULL) what the row alone says. Database only, no IMAP.
   * Returns the rows examined, or null when categorization is off for the account (account flag
   * `categorization_enabled` and the owner's `categorizationEnabled` preference both off).
   */
  recategorize(accountId: string): Promise<number | null>;
  /**
   * The user changed a category source, the `categorizationEnabled` preference or an account's
   * `categorization_enabled`: the next sync reads them again instead of a cached copy.
   */
  invalidateCategories(userId: string): void;
  /** Subscribes to one event type; returns the unsubscribe function. */
  on<T extends EngineEventType>(type: T, fn: (event: EngineEventOf<T>) => void): () => void;
}
