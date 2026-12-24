// `messages.sender_verified` at sync time (specs/api/mail-sender-verified.md). The header block gave a stamp
// (rows.ts); here it is judged against the account's server and, for a mail this instance sent to its own users,
// against a seal. Only a row that has no verdict yet is judged: a later sync of the same mail never consumes a seal
// again, and a verdict never changes by itself.

import type { Database } from '@plimail/core';
import { addressHash, judgeSender, type SenderReason, sameServer, sealMessageId } from '@plimail/mime';
import { sql } from 'kysely';
import { loadFolderRoles } from './folderList.ts';
import type { MessageRow } from './rows.ts';
import { ensureRule, knownHosts, learnedServer, recordVotes } from './senderServer.ts';
import { senderStats } from './senderStats.ts';

/** Sent and Drafts: the folders where a verdict is never wanted. */
export async function isOutgoingFolder(tx: Database, accountId: string, folder: string): Promise<boolean> {
  const roles = await loadFolderRoles(tx, accountId);
  return folder === roles.sent || folder === roles.drafts;
}

/** The `by` host under the highest Authentication-Results header ('(none)' when it names no host). */
const topBelow = (stamp: { entries: { above: unknown[]; belowBy: string | null }[] }): string | null => {
  const place = Math.min(...stamp.entries.map((e) => e.above.length));
  const first = stamp.entries.find((e) => e.above.length === place);
  return first ? (first.belowBy ?? '') : null;
};

/** What the highest group of headers said, for the log when no pass counted (methods and results, never an identity). */
function noPassOf(stamp: {
  fromEmail: string;
  entries: {
    above: unknown[];
    pairs: string[];
    auth: { result: string; user: string | null }[];
    spf: string | null;
    spfMailfrom: string | null;
  }[];
}): { pairs: string[]; auth: 'same' | 'other' | 'none' | null; spf: 'same' | 'other' | 'none' | null } {
  const place = Math.min(...stamp.entries.map((e) => e.above.length));
  const group = stamp.entries.filter((e) => e.above.length === place);
  const who = (v: string | null): 'same' | 'other' | 'none' =>
    v === null ? 'none' : v === stamp.fromEmail ? 'same' : 'other';
  const auth = group.flatMap((e) => e.auth).find((a) => a.result === 'pass');
  const spf = group.find((e) => e.spf === 'pass');
  return {
    pairs: [...new Set(group.flatMap((e) => e.pairs))],
    auth: auth ? who(auth.user) : null,
    spf: spf ? who(spf.spfMailfrom) : null,
  };
}

/**
 * What is stored of one mail: `sender_verified`, and `sender_failed` (the server itself reports a failure, not only
 * no pass). Both null: nothing to say yet, or already decided.
 */
export type SenderColumns = { verified: boolean | null; failed: boolean | null };

/** One verdict per row, in the order of `rows`. */
export async function judgeRows(
  tx: Database,
  accountId: string,
  folder: string,
  rows: readonly MessageRow[],
): Promise<SenderColumns[]> {
  const out: SenderColumns[] = rows.map(() => ({ verified: null, failed: null }));
  // The badge is never shown in what the user sent or is writing: nothing is read, counted or written there.
  if (await isOutgoingFolder(tx, accountId, folder)) return out;
  const todo = rows.flatMap((r, i) => (r.senderEvidence ? [i] : []));
  if (todo.length === 0) return out;

  // The name of the receiving server is the one most of the account's last INBOX mails show in their topmost Received
  // line (senderServer.ts): never the Authentication-Results header, never a single mail.
  await ensureRule(tx, accountId);
  await recordVotes(
    tx,
    accountId,
    folder,
    todo.flatMap((i) => (rows[i] ? [rows[i] as MessageRow] : [])),
  );
  const trusted = await learnedServer(tx, accountId);
  const hosts = trusted ? await knownHosts(tx, accountId) : [];

  const decided = await tx
    .selectFrom('messages')
    .select('uid')
    .where('account_id', '=', accountId)
    .where('folder', '=', folder)
    .where('uid', '=', sql<string>`ANY(${todo.map((i) => String(rows[i]?.uid))}::bigint[])`)
    .where('sender_verified', 'is not', null)
    .execute();
  const skip = new Set(decided.map((r) => Number(r.uid)));
  const pending = todo.filter((i) => !skip.has(rows[i]?.uid ?? -1));
  if (pending.length === 0) return out;

  const account = await tx
    .selectFrom('email_accounts')
    .select('email_address')
    .where('id', '=', accountId)
    .executeTakeFirst();
  if (!account) return out;

  const roles = await loadFolderRoles(tx, accountId);
  const junk = roles.spam !== null && roles.spam === folder;

  for (const i of pending) {
    const row = rows[i];
    const evidence = row?.senderEvidence;
    if (!row || !evidence) continue;
    const verdict = judgeSender(evidence.stamp, { trusted, junk, hosts });
    let verified = verdict.verified;
    let reason: SenderReason = verdict.reason;
    if (verified !== true && verdict.verified !== null && !verdict.failed && !junk && evidence.seal) {
      if (await sealed(tx, accountId, account.email_address, folder, row, evidence.seal)) {
        verified = true;
        reason = 'sealed';
      }
    }
    out[i] = { verified, failed: verified === null ? null : verdict.failed };
    senderStats.record(accountId, verified, reason, {
      receivedBy: evidence.stamp.receivedBy,
      authservId: evidence.stamp.entries[0]?.id ?? null,
      trusted,
      noHeader:
        evidence.stamp.arCount === 0
          ? {
              oneReceived: evidence.stamp.receivedCount === 1,
              authMention: evidence.stamp.authSender !== null,
              sameAsFrom:
                evidence.stamp.authSender !== null && evidence.stamp.authSender === evidence.stamp.fromEmail,
            }
          : null,
      belowTop: topBelow(evidence.stamp),
      noPass: reason === 'no_pass' ? noPassOf(evidence.stamp) : null,
      headers: evidence.stamp.entries.map((e) => ({
        position: e.above.length === 0 ? 'top' : e.above.length === 1 ? 'second' : 'lower',
        id: e.id,
        ours: trusted && e.id ? sameServer(e.id, trusted) : null,
      })),
    });
  }
  return out;
}

/**
 * A mail this instance sent: its Message-ID and fingerprint are in `sent_seals`, this account's own address is among
 * the hashed recipients of the send, and the seal has not served another message of this account (a moved mail,
 * with no other live copy, keeps what the first got).
 */
async function sealed(
  tx: Database,
  accountId: string,
  accountAddress: string,
  folder: string,
  row: MessageRow,
  digest: string,
): Promise<boolean> {
  const bare = sealMessageId(row.messageId ?? '');
  if (!bare) return false;
  const seal = await tx
    .selectFrom('sent_seals')
    .select('recipients')
    .where('message_id', '=', bare)
    .where('digest', '=', digest)
    .where('created_at', '>', sql<Date>`now() - interval '30 days'`)
    .executeTakeFirst();
  if (!seal?.recipients.includes(addressHash(accountAddress))) return false;
  const claimed = await tx
    .insertInto('sent_seal_claims')
    .values({ message_id: bare, digest, account_id: accountId, verified: true })
    .onConflict((oc) => oc.doNothing())
    .returning('verified')
    .executeTakeFirst();
  if (claimed) return true;
  // Claimed already: only the same mail, moved, inherits it. Another live message of this account with this
  // Message-ID is a second one, and a second one is not verified.
  const other = await tx
    .selectFrom('messages')
    .select('id')
    .where('account_id', '=', accountId)
    .where('message_id', 'in', [bare, `<${bare}>`])
    .where((eb) => eb.not(eb.and([eb('folder', '=', folder), eb('uid', '=', String(row.uid))])))
    .where((eb) => eb.or([eb('is_deleted', 'is', null), eb('is_deleted', '=', false)]))
    .limit(1)
    .executeTakeFirst();
  return other === undefined;
}
