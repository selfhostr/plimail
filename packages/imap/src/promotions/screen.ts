// The last step for new inbox mail (specs/api/promotions.md#new-mail): after the filters of the server, the block list and
// the person's own rules, what is left and is advertising goes to the Promotions folder. It is one MOVE, which a server
// does whole or not at all: without that command nothing is filed, because a copy cut short would leave the mail twice.
// Whatever fails leaves the mail in the inbox, announced as usual, and never stops the sync.
import type { MessageRef } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import type { FetchMessageObject } from 'imapflow';
import { type MoveTarget, moveMessages } from '../actions/move.ts';
import { holdDestinations, type MoveGuards } from '../actions/moveGuard.ts';
import { hasCapability, uidSet, type WithClient } from '../actions/types.ts';
import type { MovedRowCarry } from '../categories/carry.ts';
import { headerFields } from '../categories/classify.ts';
import type { RulesOutcome } from '../rules/apply.ts';
import { createRulesStore } from '../rules/store.ts';
import { carriesFile, EVIDENCE_HEADERS, headersForbid, isCampaign } from './classify.ts';
import {
  claimMoves,
  importantSenders,
  NEW_MAIL_DAYS,
  type PromotionCandidate,
  promotionCandidates,
  promotionsAccount,
  rememberReturned,
  rememberTrial,
  settleMoves,
} from './store.ts';

export type PromotionsDeps = {
  db: Database;
  withClient: WithClient;
  log: Logger;
  readOnly?: boolean;
  moveGuard: Pick<MoveGuards, 'hold'>;
  carry?: Pick<MovedRowCarry, 'remember'>;
  onFoldersChanged?: (accountId: string, folders: string[]) => void;
};

export type PromotionEvidence = {
  /** MOVE (or IMAP4rev2): the server files a mail whole or not at all. */
  canMove: boolean;
  /** UIDPLUS: the server names the new place of a mail. */
  namesUids: boolean;
  /** The UIDs that may be filed, among those asked. */
  fit: Set<number>;
};

const DAY = 86_400_000;

/**
 * The last look at the mails on the server, before they move: their structure (a file keeps a mail in the inbox) and the
 * headers no row holds. Reads only.
 */
export async function promotionEvidence(
  withClient: WithClient,
  accountId: string,
  mails: ReadonlyArray<Pick<PromotionCandidate, 'uid' | 'reason'>>,
): Promise<PromotionEvidence> {
  return withClient(accountId, async (client) => {
    const out: PromotionEvidence = {
      canMove: hasCapability(client, 'MOVE') || hasCapability(client, 'IMAP4rev2'),
      namesUids: hasCapability(client, 'UIDPLUS') || hasCapability(client, 'IMAP4rev2'),
      fit: new Set(),
    };
    if (!out.canMove || mails.length === 0) return out;
    const lock = await client.getMailboxLock('INBOX');
    try {
      const found = new Map<number, FetchMessageObject>();
      for await (const msg of client.fetch(
        uidSet(mails.map((m) => m.uid)),
        { uid: true, bodyStructure: true, headers: [...EVIDENCE_HEADERS] },
        { uid: true },
      ))
        found.set(msg.uid, msg);
      for (const { uid, reason } of mails) {
        const msg = found.get(uid);
        if (!msg?.headers) continue;
        const fields = headerFields(msg.headers);
        if (headersForbid(fields) || carriesFile(msg.bodyStructure)) continue;
        if (reason === 'campaign' && !isCampaign(fields)) continue;
        out.fit.add(uid);
      }
    } finally {
      lock.release();
    }
    return out;
  });
}

// One warning per account and reason, not one per mail.
const said = new Map<string, number>();
function sayOnce(log: Logger, accountId: string, reason: string, message: string): void {
  const key = `${accountId}\u0000${reason}`;
  const now = Date.now();
  if (now - (said.get(key) ?? 0) < 6 * 3_600_000) return;
  if (said.size >= 10_000) said.clear();
  said.set(key, now);
  log.warn({ accountId, reason }, message);
}

/** The verdict of the rules, less the mail filed here. Never throws. */
export async function screenPromotions(
  deps: PromotionsDeps,
  accountId: string,
  screened: RulesOutcome,
): Promise<RulesOutcome> {
  // The rules did not run: nobody knows what they would have done with this mail.
  if (screened.status !== 'ran') return screened;
  try {
    return await screen(deps, accountId, screened);
  } catch (err) {
    deps.log.warn({ err, accountId }, 'promotions: new mail left in the inbox');
    return screened;
  }
}

async function screen(
  deps: PromotionsDeps,
  accountId: string,
  screened: RulesOutcome,
): Promise<RulesOutcome> {
  const { db, log } = deps;
  const skipped = new Set(screened.skipped);
  const ids = screened.remaining.filter((id) => {
    const plan = screened.plans.get(id);
    return !skipped.has(id) && !(plan && (plan.blocked || plan.matched.length > 0));
  });
  if (ids.length === 0) return screened;
  const account = await promotionsAccount(db, accountId, deps.readOnly === true);
  if (!account || account.mode === 'off' || account.unavailable) return screened;
  const since = Date.now() - NEW_MAIL_DAYS * DAY;
  // Mail from before the folder was asked for stays, but for the clocks of the servers.
  const notBefore = new Date(Math.max(since, (account.enabledAt?.getTime() ?? Date.now()) - 10 * 60_000));
  const { candidates, returned } = await promotionCandidates(db, account, { ids, notBefore });
  if (account.mode === 'on') await rememberReturned(db, accountId, returned);
  if (candidates.length === 0) return screened;
  const folder = account.folder;
  if (account.mode === 'on' && (!folder || !account.folderReady)) {
    sayOnce(
      log,
      accountId,
      'no_folder',
      'promotions: the folder is gone or not synced, mail left in the inbox',
    );
    return screened;
  }

  const evidence = await promotionEvidence(deps.withClient, accountId, candidates);
  if (!evidence.canMove) {
    sayOnce(log, accountId, 'no_move', 'promotions: the server has no MOVE command, mail left in the inbox');
    return screened;
  }
  let fit = candidates.filter((c) => evidence.fit.has(c.uid));
  if (account.mode === 'trial') {
    await rememberTrial(
      db,
      accountId,
      fit.map((c) => c.messageId),
    );
    return screened;
  }
  if (!folder) return screened;
  const important = await importantSenders(db, account.userId);
  // An important sender always alerts, and the alert needs the new place of the mail.
  if (!evidence.namesUids) fit = fit.filter((c) => !important.has(c.fromEmail));
  const filed = await file(deps, accountId, folder, fit);
  if (filed.size === 0) return screened;
  log.info({ accountId, filed: filed.size }, 'promotions: new mail filed');
  return {
    ...screened,
    remaining: screened.remaining.filter((id) => !filed.has(id)),
    muted: screened.muted.filter((id) => !filed.has(id)),
    notify: [
      ...screened.notify,
      ...fit.filter((c) => filed.has(c.id) && important.has(c.fromEmail)).map((c) => ({ id: c.id, folder })),
    ],
  };
}

/** Moves the mails to the folder; the rows that left the inbox. */
async function file(
  deps: PromotionsDeps,
  accountId: string,
  folder: string,
  mails: readonly PromotionCandidate[],
): Promise<Set<string>> {
  const { db, log } = deps;
  const filed = new Set<string>();
  const claimed = await claimMoves(
    db,
    accountId,
    mails.map((m) => m.messageId),
  );
  const mine = mails.filter((m) => claimed.delete(m.messageId));
  if (mine.length === 0) return filed;
  const byUid = new Map(mine.map((m) => [m.uid, m]));
  const refs = mine.map((m): MoveTarget => {
    const ref: MessageRef = { accountId, folder: 'INBOX', uid: m.uid, messageId: m.messageId };
    return m.uidValidity === null ? ref : { ...ref, uidValidity: m.uidValidity };
  });
  const changed = () => deps.onFoldersChanged?.(accountId, ['INBOX', folder]);
  const hold = deps.moveGuard.hold(refs);
  try {
    const out = await moveMessages(deps.withClient, refs, folder, {
      warn: (message, fields) => log.warn({ accountId, ...fields }, message),
    });
    holdDestinations(hold, out.moved, folder);
    const store = createRulesStore(db);
    for (const { from, newUid } of out.moved) {
      const mail = byUid.get(from.uid);
      if (!mail) continue;
      // It left the inbox, whatever the database says next: a sync puts the row right.
      filed.add(mail.id);
      const dropped = await store.moved(accountId, mail.id, folder, newUid, true);
      if (dropped) deps.carry?.remember(folder, [dropped]);
    }
    const done = new Set(out.moved.map((m) => m.from.uid));
    const left = mine.filter((m) => !done.has(m.uid));
    if (left.length > 0)
      log.warn(
        { accountId, left: left.length, reasons: [...new Set(out.failed.map((f) => f.reason))] },
        'promotions: move refused or failed, mail left in the inbox',
      );
    await settleMoves(
      db,
      accountId,
      mine.filter((m) => done.has(m.uid)).map((m) => m.messageId),
      'moved',
    );
    await settleMoves(
      db,
      accountId,
      left.map((m) => m.messageId),
      'failed',
    );
  } catch (err) {
    // The line stays `moving`: nothing files these mails again by itself, and a sync of both folders says where they are.
    log.warn({ err, accountId, mails: mine.length }, 'promotions: move failed');
  } finally {
    changed();
    hold.release();
  }
  return filed;
}
