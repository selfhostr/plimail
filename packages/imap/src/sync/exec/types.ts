import type { Database, Logger } from '@plimail/core';
import type { CarriedState } from '../../categories/carry.ts';
import type { Classifier } from '../../categories/store.ts';
import type { WsEvent } from '../../events/index.ts';
import type { WithClient } from '../../status/index.ts';
import type { FlagResyncState } from '../plan.ts';
import type { NewMessagesHook } from './calendarParts.ts';
import type { RecentlyGone } from './gone.ts';

/** Same shape as a provider profile's `backfill` entry (SPEC rule 84). */
export type BackfillTuning = {
  /** UIDs per header FETCH. */
  batchSize: number;
  /** Pause between two header FETCH batches. */
  batchDelayMs: number;
  /** Base pause after a failed batch, multiplied by the failure streak (at most 6). */
  errorDelayMs: number;
  /** Batches run on one lent client before it is handed back and another is borrowed. */
  batchesPerConn: number;
};

/** The generic profile: every host without its own profile, Zoho and the lab included. */
export const GENERIC_BACKFILL: BackfillTuning = {
  batchSize: 100,
  batchDelayMs: 1500,
  errorDelayMs: 15000,
  batchesPerConn: 15,
};

export type SyncDeps = {
  db: Database;
  /** Lends a logged-in client; the folder is selected here, under the client's mailbox lock. */
  withClient: WithClient;
  log: Logger;
  emit: (accountId: string, event: WsEvent) => void;
  /** New messages with invitation parts, per written batch and folder; never awaited. */
  onNewMessages?: NewMessagesHook;
  /** Wall clock of the folder LIST (INV-18); default 20 s. Tests shrink it. */
  folderListTimeoutMs?: number;
  /** Waits between batches; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** I6: UIDs a move has in flight. Without it nothing is held. */
  moveGuard?: MoveGuardView;
  /** The categorizer and the state of moved rows the destination files again. Without it, neither. */
  categories?: SyncCategories;
  /** Message-IDs the sync dropped from a folder lately: mail another client moved is not new mail. */
  gone?: RecentlyGone;
  /**
   * Per account and folder, where the flag resync without a usable modseq stands. Without it only the
   * newest flags are re-read each sync, so a change made elsewhere to older mail waits for UNSEEN or never shows.
   */
  flagResync?: FlagResyncStore;
};

/** Kept in memory, keyed by account and folder; a state is only valid for its UIDVALIDITY. */
export type FlagResyncStore = Map<string, { uidValidity: number; state: FlagResyncState }>;

/** UIDs a move has in flight (I6): the sync neither deletes their row nor inserts one for them. */
export type MoveGuardView = {
  isHeld(accountId: string, folder: string, uid: number): boolean;
  /** The sync left these UIDs alone: sync the folder again once nothing holds them. */
  spared(accountId: string, folder: string, uids: readonly number[]): void;
};

export type SyncCategories = {
  /** Null when categorization is off for the account. */
  classifier(accountId: string): Promise<Classifier | null>;
  /** The state a move left for this message (taken once), or null when it is new mail. */
  take(accountId: string, folder: string, messageId: string | null, date: Date | null): CarriedState | null;
};

export type FolderSyncOptions = {
  /** The provider profile's `backfill` tuning. */
  backfill?: BackfillTuning;
  /** Profile `labelStore` (google): keep the provider's message id. */
  labelStore?: boolean;
  /**
   * False for an account whose server answers CHANGEDSINCE with everything (profile
   * `ignoresChangedSince`, or caught doing it): flags are then read as without CONDSTORE.
   */
  trustChangedSince?: boolean;
  /**
   * STATUS UNSEEN observed by the caller. Without CONDSTORE, read state outside the flag window is
   * repaired from UID SEARCH UNSEEN, unless this matches the cached unread count.
   */
  serverUnseen?: number;
  /**
   * Part of a walk of every folder (`backfill_all_start` .. `backfill_all_complete`): any fetch, not
   * only a multi-batch one, is reported with `backfill_progress` and `backfill_complete`.
   */
  reportBackfill?: boolean;
  /** Checked between batches; the sync then ends incomplete, without its checkpoint. */
  signal?: AbortSignal;
  /**
   * Profile `snippetIndex`: a sync reads the previews of its newest new rows on the same client, first
   * sync or new mail, so they show in the list it reloads rather than after the snippet indexer.
   */
  previews?: boolean;
  /**
   * INBOX: the inbox rules, run once on the rows an incremental sync inserted, before they are announced.
   * `new_messages` then names only mail left in INBOX, alerts for none a rule silenced, and alerts for mail
   * a notify rule filed elsewhere. When it throws, the new mail is announced as without rules.
   */
  screenNewMail?: (insertedIds: string[]) => Promise<NewMailScreen>;
  /**
   * Someone asked for this folder (`MailEngine.syncFolder`: the open folder, the Sent copy after a send, a
   * deleted draft): a run that ends normally sends `sync_complete` even when nothing changed, as the old
   * `syncFolderOnDemand` did (specs/ws.md#sync_complete), so the view that asked refetches once.
   */
  onDemand?: boolean;
};

/** What the inbox rules did with new INBOX rows. */
export type NewMailScreen = {
  /** Rows still in the folder. */
  remaining: readonly string[];
  /** Part of `remaining` that must not alert (a mark_read rule). */
  muted: readonly string[];
  /** Rows filed elsewhere that still alert (a notify rule), with the folder they are in now. */
  notify: ReadonlyArray<{ id: string; folder: string }>;
};

export type FolderSyncResult = {
  folder: string;
  /** False when the checkpoint was not recorded: the next sync starts from the same point. */
  complete: boolean;
  /** Why the sync is incomplete; null when complete. */
  incompleteReason: string | null;
  mode: 'initial' | 'incremental';
  resetReason: string | null;
  inserted: number;
  /** `messages.id` of the rows an incremental sync inserted, oldest UID first. Empty after an initial sync. */
  insertedIds: string[];
  deleted: number;
  flagsChanged: number;
  /** UIDs the server did not hand out when asked for their headers. */
  omitted: number;
  /** True when the full UID set was read and reconciled with the cache. */
  membershipVerified: boolean;
  /** Server state at the SELECT the plan was made from. */
  uidValidity: number;
  uidNext: number;
  highestModSeq: bigint | null;
};
