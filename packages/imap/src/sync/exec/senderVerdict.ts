// `messages.sender_verified` at sync time (specs/api/mail-sender-verified.md). The header block gave a stamp
// (rows.ts); here it is judged against the account's server and, for a mail this instance sent to its own users,
// against a seal. Only a row that has no verdict yet is judged: a later sync of the same mail never consumes a seal
// again, and a verdict never changes by itself.

import type { Database } from '@plimail/core';
import { addressHash, judgeSender, type SenderReason, sealMessageId } from '@plimail/mime';
import { sql } from 'kysely';
import { loadFolderRoles } from './folderList.ts';
import type { MessageRow } from './rows.ts';
import { senderStats } from './senderStats.ts';

/** One verdict per row, in the order of `rows`: true, false, or null (nothing to say, or already decided). */
export async function judgeRows(
  tx: Database,
  accountId: string,
  folder: string,
  rows: readonly MessageRow[],
): Promise<(boolean | null)[]> {
  const out: (boolean | null)[] = rows.map(() => null);
  const todo = rows.flatMap((r, i) => (r.senderEvidence ? [i] : []));
  if (todo.length === 0) return out;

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
    .select(['email_address', 'trusted_authserv_id'])
    .where('id', '=', accountId)
    .executeTakeFirst();
  if (!account) return out;

  // The name of the receiving server comes from the topmost Received line, which that server wrote itself, and only
  // from there: the Authentication-Results header cannot name the server it is judged against.
  let trusted = account.trusted_authserv_id;
  if (!trusted) {
    trusted = pending.map((i) => rows[i]?.senderEvidence?.stamp.receivedBy ?? null).find((h) => h) ?? null;
    if (trusted)
      await tx
        .updateTable('email_accounts')
        .set({ trusted_authserv_id: trusted })
        .where('id', '=', accountId)
        .where('trusted_authserv_id', 'is', null)
        .execute();
  }
  const roles = await loadFolderRoles(tx, accountId);
  const junk = roles.spam !== null && roles.spam === folder;

  for (const i of pending) {
    const row = rows[i];
    const evidence = row?.senderEvidence;
    if (!row || !evidence) continue;
    const verdict = judgeSender(evidence.stamp, { trusted, junk });
    let verified = verdict.verified;
    let reason: SenderReason = verdict.reason;
    if (verified !== true && verdict.verified !== null && !verdict.failed && !junk && evidence.seal) {
      if (await sealed(tx, accountId, account.email_address, folder, row, evidence.seal)) {
        verified = true;
        reason = 'sealed';
      }
    }
    out[i] = verified;
    senderStats.record(accountId, verified, reason, {
      receivedBy: evidence.stamp.receivedBy,
      authservId: evidence.stamp.entries[0]?.id ?? null,
      trusted,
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
