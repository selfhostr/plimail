// Which server received the mail of an account, as the account's own mail says it (specs/api/mail-sender-verified.md).
// The name is the `by` host of the topmost Received line of the last INBOX mails, kept as one vote per mail: the name
// the majority of them shows, or none. One mail is not enough (an imported or moved mail, a relay, a server that names
// itself by domain), and a sender cannot write above the line his receiving server adds. Sent, Drafts and any other
// folder never vote: what is in them was not received by the server.

import type { Database } from '@plimail/core';
import { registrableDomain, sameServer } from '@plimail/mime';
import { sql } from 'kysely';
import type { MessageRow } from './rows.ts';

/**
 * The number of the rules a verdict is made with. A change to the judging bumps it: the next time an account is
 * judged or backfilled, its verdicts of the last days are taken back to "not looked at" and made again.
 */
export const SENDER_RULE = 5;
/** The newest INBOX mails that vote. */
export const VOTE_WINDOW = 50;
/**
 * A host that at least this many of the newest votes show is another name of the same server (one that names itself by
 * the recipient's domain): 3 of 50, so a name seen once or twice (an imported mail, a relay) is not one, and a name a
 * sender could make appear would have to be the topmost Received line the server itself wrote.
 */
export const KNOWN_HOST_VOTES = 3;
/** Fewer votes than this say nothing. */
export const MIN_VOTES = 3;
/** How far back a verdict is taken back when the rule or the server name changes. */
const RESET_DAYS = 30;

export const isInbox = (folder: string): boolean => folder.toUpperCase() === 'INBOX';

/** The host a strict majority of the votes names (its most frequent spelling), or null. Hosts of one registrable domain are one name. */
export function majorityHost(hosts: readonly string[]): string | null {
  if (hosts.length < MIN_VOTES) return null;
  const groups = new Map<string, Map<string, number>>();
  for (const h of hosts) {
    const key = registrableDomain(h) ?? h;
    const spellings = groups.get(key) ?? new Map<string, number>();
    spellings.set(h, (spellings.get(h) ?? 0) + 1);
    groups.set(key, spellings);
  }
  for (const spellings of groups.values()) {
    const n = [...spellings.values()].reduce((a, b) => a + b, 0);
    if (n * 2 > hosts.length)
      return [...spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
  }
  return null;
}

/** Takes the verdicts of the last days back to NULL: they are made again with the new rule or name. */
async function resetVerdicts(tx: Database, accountId: string): Promise<void> {
  await tx
    .updateTable('messages')
    .set({ sender_verified: null, sender_failed: null })
    .where('account_id', '=', accountId)
    .where('sender_verified', 'is not', null)
    .where('date', '>', sql<Date>`now() - make_interval(days => ${RESET_DAYS})`)
    .execute();
}

/** An account judged with an older rule forgets its name and its recent verdicts, once. */
export async function ensureRule(tx: Database, accountId: string): Promise<void> {
  const state = await tx
    .selectFrom('sender_account_state')
    .select('rule')
    .where('account_id', '=', accountId)
    .executeTakeFirst();
  if (state && state.rule >= SENDER_RULE) return;
  await tx
    .updateTable('email_accounts')
    .set({ trusted_authserv_id: null })
    .where('id', '=', accountId)
    .execute();
  await resetVerdicts(tx, accountId);
  await tx
    .insertInto('sender_account_state')
    .values({ account_id: accountId, rule: SENDER_RULE })
    .onConflict((oc) => oc.column('account_id').doUpdateSet({ rule: SENDER_RULE }))
    .execute();
}

/** One vote per received INBOX mail that shows a host; only the newest VOTE_WINDOW are kept. */
export async function recordVotes(
  tx: Database,
  accountId: string,
  folder: string,
  rows: readonly MessageRow[],
): Promise<void> {
  if (!isInbox(folder)) return;
  const votes = rows.flatMap((r) => {
    const host = r.senderEvidence?.stamp.receivedBy;
    return host ? [{ account_id: accountId, uid: String(r.uid), host, received_at: r.date }] : [];
  });
  if (votes.length === 0) return;
  await tx
    .insertInto('sender_server_votes')
    .values(votes)
    .onConflict((oc) => oc.columns(['account_id', 'uid']).doNothing())
    .execute();
  await sql`DELETE FROM sender_server_votes WHERE account_id = ${accountId} AND uid NOT IN (
    SELECT uid FROM sender_server_votes WHERE account_id = ${accountId}
    ORDER BY received_at DESC, uid DESC LIMIT ${VOTE_WINDOW})`.execute(tx);
}

/**
 * The name the votes agree on, written to the account. A name of another registrable domain than the one learnt (or
 * none any more) takes the verdicts of the last days back to NULL; another host of the same domain changes nothing.
 */
export async function learnedServer(tx: Database, accountId: string): Promise<string | null> {
  const votes = await tx
    .selectFrom('sender_server_votes')
    .select('host')
    .where('account_id', '=', accountId)
    .orderBy('received_at', 'desc')
    .limit(VOTE_WINDOW)
    .execute();
  const learned = majorityHost(votes.map((v) => v.host));
  const account = await tx
    .selectFrom('email_accounts')
    .select('trusted_authserv_id')
    .where('id', '=', accountId)
    .executeTakeFirst();
  const current = account?.trusted_authserv_id ?? null;
  if (current === learned) return current;
  if (current && learned && sameServer(current, learned)) return current;
  await tx
    .updateTable('email_accounts')
    .set({ trusted_authserv_id: learned })
    .where('id', '=', accountId)
    .execute();
  await resetVerdicts(tx, accountId);
  return learned;
}

/** The hosts (besides the learnt name) that at least KNOWN_HOST_VOTES of the newest votes show. */
export async function knownHosts(tx: Database, accountId: string): Promise<string[]> {
  const votes = await tx
    .selectFrom('sender_server_votes')
    .select('host')
    .where('account_id', '=', accountId)
    .orderBy('received_at', 'desc')
    .limit(VOTE_WINDOW)
    .execute();
  const counts = new Map<string, number>();
  for (const v of votes) counts.set(v.host, (counts.get(v.host) ?? 0) + 1);
  return [...counts].filter(([, n]) => n >= KNOWN_HOST_VOTES).map(([h]) => h);
}
