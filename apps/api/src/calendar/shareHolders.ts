// What happens to the calendars shared with an address when somebody proves it (specs/api/calendar.md#sharing). Whoever
// they were shared with keeps them as long as their own proof holds, whoever else proves the address: two colleagues
// who read one mailbox both keep what they have. A proof from before may no longer hold, though (the address was given
// to somebody else): it is checked now, by signing in to their mailbox once more. Only a password the server refuses
// ends it. What cannot be told is left as it is, and the owner of the calendar is asked.
import { decrypt } from '@plimail/core';
import { sql } from 'kysely';
import { PROOF_VALID_MS } from '../accounts/addressVerification.ts';
import { background } from '../background.ts';
import type { AppDeps } from '../env.ts';
import { NotificationStore } from '../notifications/store.ts';
import { type ShareMove, sharing, strangersTo, syncShareBindings, syncSharesFor } from './shares.ts';

/** One line for the owner of the calendar, in their notifications: a share moved, or they are asked who it is for. */
function tellOwner(deps: AppDeps, what: 'moved' | 'ask', move: ShareMove): void {
  const store = new NotificationStore(deps.db, (id, event) => deps.hub.send(id, event), deps.log);
  store.addQuietly(move.ownerId, {
    kind: 'calendar_share',
    // The calendar in the ref: two calendars shared with one address are two lines.
    ref: `${what}:${move.calendarId}`,
    title: move.calendarName,
    detail: move.email,
  });
}

/** `syncSharesFor`, and the owners of what moved are told. */
export async function syncAndTell(deps: AppDeps, userId: string): Promise<void> {
  for (const move of await syncSharesFor(deps.db, userId)) tellOwner(deps, 'moved', move);
}

type Former = {
  user_id: string;
  account_id: string;
  verified_at: Date;
  protocol: string;
  oauth_provider: string | null;
  imap_host: string | null;
  imap_port: number | null;
  imap_skip_tls_verify: boolean | null;
  auth_user: string | null;
  auth_pass: string | null;
  email_address: string;
};

const hostKey = (host: string | null): string => (host ?? '').trim().replace(/\.$/, '').toLowerCase();

/** A server that refuses for now (busy, down, too many logins) says nothing of the password. */
const FOR_NOW =
  /\[(?:UNAVAILABLE|LIMIT|INUSE|SERVERBUG)\]|temporar|try again|too many|rate limit|throttl|maximum number|connection limit|unavailable|internal error|server error|timed? ?out/i;

/**
 * Whether this account still opens the mailbox: `refused` (its server refuses the password), `live`, or `unclear`: the
 * server did not answer, the sign-in is not a password (OAuth, JMAP) and no session is open, or it opens a mailbox on
 * another server than the one the address was just proved on.
 */
async function check(deps: AppDeps, a: Former, provedOn: string): Promise<'refused' | 'live' | 'unclear'> {
  const acc = deps.mailAccounts;
  if (a.protocol !== 'imap' || a.oauth_provider)
    return deps.engine.health(a.account_id).connected ? 'live' : 'unclear';
  const pass = a.auth_pass ? decrypt(a.auth_pass, acc.encryptionKey) : null;
  if (!a.imap_host || !pass) return 'unclear';
  const port = a.imap_port ?? 993;
  const r = await acc.prober.imap(
    {
      host: a.imap_host,
      port,
      secure: port % 1000 === 993,
      user: a.auth_user || a.email_address,
      pass,
      skipTlsVerify: a.imap_skip_tls_verify ?? false,
      email: a.email_address,
    },
    await acc.policy.get(),
    acc.testTimeoutMs,
  );
  if (r.ok) return hostKey(a.imap_host) === provedOn && provedOn !== '' ? 'live' : 'unclear';
  return r.code === 'auth_failed' && !FOR_NOW.test(r.error) ? 'refused' : 'unclear';
}

/** The accounts whose proof of `address` holds a share of it for somebody else than `provedBy`, and those shares. */
async function formerHolders(deps: AppDeps, address: string, provedBy: string) {
  const { rows } = await sql<Former>`
    SELECT DISTINCT e.user_id, e.id AS account_id, v.verified_at, e.protocol, e.oauth_provider, e.imap_host, e.imap_port,
      e.imap_skip_tls_verify, e.auth_user, e.auth_pass, e.email_address
    FROM calendar_shares s
    JOIN calendars c ON c.id = s.calendar_id
    JOIN calendar_share_recipients r ON r.share_id = s.id
    JOIN email_accounts e ON e.user_id = r.user_id
    JOIN email_account_verifications v ON v.account_id = e.id AND v.user_id = e.user_id
    WHERE s.email = ${address} AND v.address = ${address} AND r.user_id <> ${provedBy}::uuid
      AND c.user_id <> ${provedBy}::uuid AND v.verified_at IS NOT NULL AND v.account_email = e.email_address
      AND v.verified_at > now() - ${PROOF_VALID_MS / 1000}::int * interval '1 second'`.execute(deps.db);
  return rows;
}

/** The shares to `address` that `userId` holds, as the notice names them. */
const heldBy = (deps: AppDeps, address: string, userId: string): Promise<ShareMove[]> =>
  sharing(deps.db)
    .selectFrom('calendar_shares as s')
    .innerJoin('calendars as c', 'c.id', 's.calendar_id')
    .innerJoin('calendar_share_recipients as r', 'r.share_id', 's.id')
    .select([
      'c.user_id as ownerId',
      'c.id as calendarId',
      sql<string>`COALESCE(NULLIF(c.display_name, ''), c.name)`.as('calendarName'),
      's.email',
    ])
    .where('s.email', '=', address)
    .where('r.user_id', '=', userId)
    .execute();

async function settleFormer(deps: AppDeps, accountId: string, address: string): Promise<void> {
  const proved = await deps.db
    .selectFrom('email_accounts')
    .select(['user_id', 'imap_host'])
    .where('id', '=', accountId)
    .executeTakeFirst();
  if (!proved) return;
  const accounts = await formerHolders(deps, address, proved.user_id);
  for (const userId of new Set(accounts.map((a) => a.user_id))) {
    const theirs = accounts.filter((a) => a.user_id === userId);
    const found = await Promise.all(
      theirs.map((a) => check(deps, a, hostKey(proved.imap_host)).catch(() => 'unclear' as const)),
    );
    if (found.includes('live')) continue;
    if (found.includes('unclear')) {
      for (const share of await heldBy(deps, address, userId)) {
        // An owner who is not to know of the new holder is not told that there is one.
        if ((await strangersTo(deps.db, share.ownerId, [proved.user_id])).size === 0)
          tellOwner(deps, 'ask', share);
      }
      continue;
    }
    // Only the proofs that were read: one made meanwhile stands. Without a row, a corrected password proves it again.
    for (const a of theirs) {
      await sql`DELETE FROM email_account_verifications
        WHERE account_id = ${a.account_id}::uuid AND address = ${address} AND verified_at = ${a.verified_at}`.execute(
        deps.db,
      );
    }
    deps.log.info(
      { accounts: theirs.map((a) => a.account_id) },
      'address proof ended: the server refuses the login',
    );
    deps.hub.send(userId, { type: 'accounts_changed', kind: 'mail' });
  }
  for (const move of await syncShareBindings(deps.db, [address])) tellOwner(deps, 'moved', move);
}

/**
 * The account `accountId` just proved `address`: the shares nobody held are its user's at once (pending). Those of
 * somebody else are looked at after the answer, since it takes a sign-in to their server.
 */
export async function addressProved(deps: AppDeps, accountId: string, address: string): Promise<void> {
  for (const move of await syncShareBindings(deps.db, [address])) tellOwner(deps, 'moved', move);
  const settled = background(settleFormer(deps, accountId, address)).catch((err: unknown) =>
    deps.log.warn({ err, accountId }, 'the former holders of an address could not be checked'),
  );
  deps.mailAccounts.autoVerify.track?.(settled);
}
