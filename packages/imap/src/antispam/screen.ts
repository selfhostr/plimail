import type { Database, Logger } from '@plimail/core';
import { type MoveTarget, moveMessages } from '../actions/move.ts';
import { holdDestinations, type MoveGuards } from '../actions/moveGuard.ts';
import type { WithClient } from '../actions/types.ts';
import type { MovedRowCarry } from '../categories/carry.ts';
import { createRulesStore } from '../rules/store.ts';
import { loadFolderRoles } from '../sync/exec/folderList.ts';
import { spamTokens } from './features.ts';
import { classify, type SpamVerdict } from './model.ts';
import { createSpamStore, type SpamRow } from './store.ts';

export type JunkFilterDeps = {
  db: Database;
  /** The sync's own connection: the filter opens none. */
  withClient: WithClient;
  log: Logger;
  /** IMAP_READ_ONLY: verdicts are logged and journaled, nothing moves. */
  readOnly?: boolean;
  /** I6: held from before the MOVE until the row is updated. */
  moveGuard?: Pick<MoveGuards, 'hold'>;
  /** Keeps the state of a row dropped by a move whose new UID is unknown, for the Junk folder's sync. */
  carry?: Pick<MovedRowCarry, 'remember'>;
  /** INBOX and Junk after a move: refresh their counts, sync Junk when the new UID is unknown. */
  onFoldersChanged?: (accountId: string, folders: string[]) => void;
};

export type JunkFilterOutcome = {
  /** Rows still in INBOX. */
  remaining: string[];
  /** Rows moved to Junk. */
  junked: string[];
};

/** Why a message over the threshold stays: the filter never overrules what the user said elsewhere. */
export type Spared = 'starred' | 'contact' | 'marked_not_spam' | 'reply_to_me';

/**
 * The junk filter on new INBOX rows, after the inbox rules: those it scores at or above the user's threshold
 * move to the account's Junk folder, through the same checked MOVE as every other action (UID and Message-ID
 * verified on the server). It never deletes, never trains on its own verdicts, and never throws: on any error
 * the mail stays in INBOX. Off unless the user turned it on.
 */
export async function filterJunk(
  deps: JunkFilterDeps,
  accountId: string,
  ids: readonly string[],
): Promise<JunkFilterOutcome> {
  const outcome: JunkFilterOutcome = { remaining: [...ids], junked: [] };
  if (ids.length === 0) return outcome;
  try {
    await run(deps, accountId, ids, outcome);
  } catch (err) {
    deps.log.error({ err, accountId }, 'junk filter: run failed, new mail left in INBOX');
  }
  return outcome;
}

async function run(
  deps: JunkFilterDeps,
  accountId: string,
  ids: readonly string[],
  outcome: JunkFilterOutcome,
): Promise<void> {
  const store = createSpamStore(deps.db);
  const owner = await store.ownerOf(accountId);
  if (!owner) return;
  const settings = await store.settings(owner.userId);
  if (!settings.enabled) return;
  const junk = (await loadFolderRoles(deps.db, accountId)).spam;
  if (!junk) {
    deps.log.warn({ accountId }, 'junk filter: the account has no Junk folder, new mail not filtered');
    return;
  }
  const rows = await store.rows(accountId, owner.address, 'INBOX', ids);
  if (rows.length === 0) return;
  const tokens = rows.map((r) => spamTokens(r.message));
  const model = await store.model(owner.userId, tokens.flat());
  const verdicts = new Map<string, SpamVerdict>(rows.map((r) => [r.id, classify(r.message, model)]));
  const over = rows.filter((r) => (verdicts.get(r.id)?.score ?? 0) >= settings.threshold);
  if (over.length === 0) return;

  const spared = await sparing(store, owner, accountId, over);
  const moving = over.filter((r) => !spared.has(r.id));
  for (const [id, why] of spared) {
    deps.log.info(
      { accountId, messageRowId: id, score: round(verdicts.get(id)?.score ?? 0), why },
      'junk filter: over the threshold but spared',
    );
  }
  if (moving.length === 0) return;

  const rules = createRulesStore(deps.db);
  const changed = (folders: string[]) => deps.onFoldersChanged?.(accountId, folders);
  for (const row of moving) {
    const score = verdicts.get(row.id)?.score ?? 0;
    const entry = { userId: owner.userId, accountId, row, score };
    if (deps.readOnly) {
      deps.log.info(
        { accountId, messageRowId: row.id, score: round(score) },
        'junk filter: read-only, not moved',
      );
      await store.log({ ...entry, outcome: 'read_only', folder: junk });
      continue;
    }
    const ref = target(row);
    const hold = deps.moveGuard?.hold([ref]);
    try {
      const out = await moveMessages(deps.withClient, [ref], junk, {
        warn: (message, fields) => deps.log.warn({ accountId, ...fields }, message),
      });
      if (hold) holdDestinations(hold, out.moved, junk);
      const moved = out.moved[0];
      if (!moved) {
        deps.log.warn(
          { accountId, messageRowId: row.id, reason: out.failed[0]?.reason },
          'junk filter: move refused or failed, message left in INBOX',
        );
        if (out.staleUids.length > 0) changed([row.folder]);
        await store.log({ ...entry, outcome: 'move_failed', folder: junk });
        continue;
      }
      const dropped = await rules.moved(accountId, row.id, junk, moved.newUid, true);
      if (dropped) deps.carry?.remember(junk, [dropped]);
      changed([row.folder, junk]);
      outcome.junked.push(row.id);
      deps.log.info({ accountId, messageRowId: row.id, score: round(score) }, 'junk filter: moved to Junk');
      await store.log({ ...entry, outcome: 'moved', folder: junk });
    } catch (err) {
      // Unknown outcome: a sync of both folders says where the message is.
      deps.log.warn({ err, accountId, messageRowId: row.id }, 'junk filter: move failed');
      changed([row.folder, junk]);
      await store.log({ ...entry, outcome: 'move_failed', folder: junk }).catch(() => {});
    } finally {
      hold?.release();
    }
  }
  const junked = new Set(outcome.junked);
  outcome.remaining = outcome.remaining.filter((id) => !junked.has(id));
}

/** The rows the filter must leave alone, and why. */
async function sparing(
  store: ReturnType<typeof createSpamStore>,
  owner: { userId: string; address: string },
  accountId: string,
  rows: readonly SpamRow[],
): Promise<Map<string, Spared>> {
  const senders = rows.map((r) => r.message.fromEmail.trim().toLowerCase()).filter(Boolean);
  const replies = rows.flatMap((r) => (r.inReplyTo ? [r.inReplyTo] : []));
  const [contacts, hamSenders, toMe] = await Promise.all([
    store.contacts(owner.userId, senders),
    store.hamSenders(owner.userId, senders),
    store.repliesToMe(accountId, owner.address, replies),
  ]);
  const out = new Map<string, Spared>();
  for (const r of rows) {
    const from = r.message.fromEmail.trim().toLowerCase();
    if (r.isStarred) out.set(r.id, 'starred');
    else if (contacts.has(from)) out.set(r.id, 'contact');
    else if (hamSenders.has(from)) out.set(r.id, 'marked_not_spam');
    else if (r.inReplyTo && toMe.has(r.inReplyTo)) out.set(r.id, 'reply_to_me');
  }
  return out;
}

function target(row: SpamRow): MoveTarget {
  const ref: MoveTarget = {
    accountId: row.accountId,
    folder: row.folder,
    uid: row.uid,
    messageId: row.messageId,
  };
  if (row.uidValidity !== null) ref.uidValidity = row.uidValidity;
  if (!row.messageId)
    ref.fallback = { from: row.message.fromEmail, subject: row.message.subject, internalDate: row.date };
  return ref;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
