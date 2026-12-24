// Calendar sharing (specs/api/calendar.md#sharing): shares and public links live in Postgres, because CalDAV has
// no sharing standard. A share names an address and is bound (`calendar_share_recipients`) to the one other user
// of the instance who has **verified** that address (accounts/addressVerification.ts): a code sent there and typed
// back. A typed `email_address` alone, an alias, or an address a CalDAV server lists never counts.
// - At creation, the share is bound when exactly one other user holds a proof for the address.
// - A share nobody could be bound to is bound when a proof appears (`syncSharesFor`, run when the user verifies
//   an address and when they list the shares made to them, best effort: the calendar reads never run it).
// - A bound user sees the share only while they hold the proof; a binding to a user without one (the 0019
//   backfill bound shares to holders of unproven addresses) gives way to the one user who proves the address,
//   and the share is pending again for that user.
import { createHash } from 'node:crypto';
import { type Database, decrypt, encrypt } from '@plimail/core';
import { type ColumnType, type Generated, sql } from 'kysely';
import {
  firstVerifiedAddressSql,
  isVerifiedAddressOf,
  normalizeAddress,
  provenAddressSql,
  verifiedAddressesOf,
  verifiedAddressHolders,
} from '../accounts/addressVerification.ts';
import { metIds, placeOf } from '../chat/people.ts';
import { FALLBACK_COLOR } from './store.ts';

type SharesTable = {
  id: Generated<string>;
  calendar_id: string;
  email: string;
  permission: string;
  status: ColumnType<string, string | undefined, string>;
  created_at: Generated<Date>;
};
// `token` is the clear token of a link made before 0064 (or by the old backend): sealPublicLinkTokens moves it
// into `token_hash` (SHA-256, hex: the lookup key) and `token_enc` (AES-GCM under the instance key: what the
// share dialog shows again) and sets it to NULL.
type LinksTable = {
  calendar_id: string;
  token: string | null;
  token_hash: string | null;
  token_enc: string | null;
  created_at: Generated<Date>;
};
type RecipientsTable = { share_id: string; user_id: string };
type Tables = {
  calendar_shares: SharesTable;
  calendar_public_links: LinksTable;
  calendar_share_recipients: RecipientsTable;
};

export const sharing = (db: Database) => db.withTables<Tables>();

export const EMAIL_RE = /^[^\s@<>()[\],;:"\\]{1,64}@[^\s@<>()[\],;:"\\]{1,255}\.[^\s@<>()[\],;:"\\]{2,}$/;

export type ShareView = {
  id: string;
  kind: 'user' | 'email';
  email: string;
  name: string | null;
  permission: 'read' | 'write';
  status: 'active' | 'pending';
};

/** A calendar the user owns (shares are managed by its owner only). */
export async function ownedCalendar(db: Database, userId: string, calendarId: string) {
  return (
    (await db
      .selectFrom('calendars')
      .select(['id', 'name'])
      .where('id', '=', calendarId)
      .where('user_id', '=', userId)
      .executeTakeFirst()) ?? null
  );
}

/**
 * The ids among `userIds` that the user is not to learn of: for an external person of an organisation
 * (specs/api/chat.md#external-people), everyone they share no conversation with, a member they could write to included.
 * Nobody for anyone else.
 */
export async function strangersTo(
  db: Database,
  userId: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  const place = userIds.length > 0 ? await placeOf(db, userId) : null;
  if (!place?.external) return new Set();
  const met = await metIds(db, place, userIds);
  return new Set(userIds.filter((id) => !met.has(id)));
}

/**
 * The user a new share to `email` is for: the one user other than the owner who verified that address, or null
 * when there is none, more than one, or the owner is not to learn of them (strangersTo).
 */
export async function recipientFor(db: Database, ownerId: string, email: string): Promise<string | null> {
  const address = normalizeAddress(email);
  if (!address) return null;
  const holders = ((await verifiedAddressHolders(db, [address])).get(address) ?? []).filter(
    (u) => u !== ownerId,
  );
  const [only] = holders;
  if (!only || holders.length > 1) return null;
  return (await strangersTo(db, ownerId, [only])).size > 0 ? null : only;
}

/** The form a share's address is stored in: normalized when it can be, else as typed in lower case. */
export const shareAddress = (email: string): string => normalizeAddress(email) ?? email.trim().toLowerCase();

/**
 * Brings the bindings of the shares made to these addresses in line with the proofs: a share whose bound user no
 * longer proves its address, or that nobody was bound to, goes to the one other user who proves it now (pending
 * again), or to nobody. A binding to a user who still proves the address is kept.
 */
export async function syncShareBindings(db: Database, addresses: string[]): Promise<void> {
  const wanted = [...new Set(addresses.map(shareAddress))];
  if (!wanted.length) return;
  await normalizeStoredShareAddresses(db);
  const holders = await verifiedAddressHolders(db, wanted);
  const shares = await sharing(db)
    .selectFrom('calendar_shares as s')
    .innerJoin('calendars as c', 'c.id', 's.calendar_id')
    .leftJoin('calendar_share_recipients as r', 'r.share_id', 's.id')
    .select(['s.id', 's.email', 'c.user_id as owner_id', 'r.user_id as bound'])
    .where('s.email', 'in', wanted)
    .execute();
  for (const sh of shares) {
    const proven = (holders.get(sh.email) ?? []).filter((u) => u !== sh.owner_id);
    if (sh.bound && proven.includes(sh.bound)) continue;
    const only = proven.length === 1 ? (proven[0] as string) : null;
    const next = only && (await strangersTo(db, sh.owner_id, [only])).size === 0 ? only : null;
    if (next === sh.bound) continue;
    await db.transaction().execute(async (trx) => {
      // Only if the binding is still the one read: two syncs at once do not undo each other.
      const gone = sh.bound
        ? await sharing(trx)
            .deleteFrom('calendar_share_recipients')
            .where('share_id', '=', sh.id)
            .where('user_id', '=', sh.bound)
            .executeTakeFirst()
        : null;
      if (sh.bound && Number(gone?.numDeletedRows ?? 0) === 0) return;
      if (next) {
        const added = await sharing(trx)
          .insertInto('calendar_share_recipients')
          .values({ share_id: sh.id, user_id: next })
          .onConflict((oc) => oc.column('share_id').doNothing())
          .executeTakeFirst();
        if (Number(added?.numInsertedOrUpdatedRows ?? 0) === 0) return;
      }
      // Whoever accepted before was someone else: the new recipient answers for themselves.
      await sharing(trx)
        .updateTable('calendar_shares')
        .set({ status: 'pending' })
        .where('id', '=', sh.id)
        .execute();
    });
  }
}

/**
 * Shares stored before addresses were normalized kept a non-ASCII domain as typed: rewritten once in the form the
 * proofs use (IDNA), so they can match. Idempotent; a row whose normalized form is already shared on the same
 * calendar is left as it is (that share exists under the new form).
 */
export async function normalizeStoredShareAddresses(db: Database): Promise<void> {
  const rows = await sharing(db)
    .selectFrom('calendar_shares')
    .select(['id', 'email'])
    .where(sql<boolean>`email !~ '^[ -~]*$'`)
    .execute();
  for (const r of rows) {
    const next = normalizeAddress(r.email);
    if (!next || next === r.email) continue;
    await sql`
      UPDATE calendar_shares s SET email = ${next}
      WHERE s.id = ${r.id} AND s.email = ${r.email}
        AND NOT EXISTS (
          SELECT 1 FROM calendar_shares o WHERE o.calendar_id = s.calendar_id AND o.email = ${next}
        )`.execute(db);
  }
}

/** syncShareBindings for the addresses the user proves now. */
export async function syncSharesFor(db: Database, userId: string): Promise<void> {
  await syncShareBindings(db, await verifiedAddressesOf(db, userId));
}

type ShareRow = { id: string; email: string; permission: string; status: string };

/** The shares as their owner sees them: one bound to someone they are not to learn of reads as a plain address. */
export async function viewShares(db: Database, ownerId: string, rows: ShareRow[]): Promise<ShareView[]> {
  const ids = rows.map((r) => r.id);
  const bound = ids.length
    ? await sharing(db)
        .selectFrom('calendar_share_recipients as r')
        .innerJoin('users as u', 'u.id', 'r.user_id')
        .select(['r.share_id', 'r.user_id', 'u.display_name'])
        .where('r.share_id', 'in', ids)
        .execute()
    : [];
  const strangers = await strangersTo(
    db,
    ownerId,
    bound.map((b) => b.user_id),
  );
  const masked = new Set(bound.filter((b) => strangers.has(b.user_id)).map((b) => b.share_id));
  const names = new Map(
    bound.filter((b) => !masked.has(b.share_id)).map((b) => [b.share_id, b.display_name]),
  );
  return rows.map((r) => ({
    id: r.id,
    kind: names.has(r.id) ? 'user' : 'email',
    email: r.email,
    name: names.get(r.id) ?? null,
    permission: r.permission === 'write' ? 'write' : 'read',
    status: r.status === 'active' && !masked.has(r.id) ? 'active' : 'pending',
  }));
}

export async function sharesOf(db: Database, ownerId: string, calendarId: string): Promise<ShareView[]> {
  const rows = await sharing(db)
    .selectFrom('calendar_shares')
    .select(['id', 'email', 'permission', 'status'])
    .where('calendar_id', '=', calendarId)
    .orderBy('created_at')
    .execute();
  return viewShares(db, ownerId, rows);
}

/** A new share, bound to its recipient (recipientFor) in the same transaction; undefined when it exists. */
export async function insertShare(
  db: Database,
  ownerId: string,
  share: { calendarId: string; email: string; permission: string },
): Promise<ShareRow | undefined> {
  return db.transaction().execute(async (trx) => {
    const row = await sharing(trx)
      .insertInto('calendar_shares')
      .values({
        calendar_id: share.calendarId,
        email: shareAddress(share.email),
        permission: share.permission,
      })
      .onConflict((oc) => oc.columns(['calendar_id', 'email']).doNothing())
      .returning(['id', 'email', 'permission', 'status'])
      .executeTakeFirst();
    if (!row) return undefined;
    const recipient = await recipientFor(trx, ownerId, share.email);
    if (recipient) {
      await sharing(trx)
        .insertInto('calendar_share_recipients')
        .values({ share_id: row.id, user_id: recipient })
        .execute();
    }
    return row;
  });
}

/** The addresses the user proved, normalized: only those make a share theirs. */
export async function ownMailAddresses(db: Database, userId: string): Promise<string[]> {
  return verifiedAddressesOf(db, userId);
}

/** True when the user proved this address (sharing with it would be sharing with themselves). */
export const isOwnAddress = (db: Database, userId: string, email: string): Promise<boolean> =>
  isVerifiedAddressOf(db, userId, email);

export type SharedCalendarRow = {
  share_id: string;
  calendar_id: string;
  name: string;
  color: string;
  owner_name: string | null;
  owner_email: string;
  owner_email_verified: boolean;
  permission: string;
  status: string;
};

/**
 * The shares addressed to the user (pending and active) on calendars that are still there: bound to the user,
 * and only while the user proves the share's address.
 */
export async function sharedWithUser(db: Database, userId: string): Promise<SharedCalendarRow[]> {
  const rows = await sharing(db)
    .selectFrom('calendar_shares as s')
    .innerJoin('calendars as c', 'c.id', 's.calendar_id')
    .innerJoin('users as o', 'o.id', 'c.user_id')
    .innerJoin('calendar_share_recipients as r', 'r.share_id', 's.id')
    .select([
      's.id as share_id',
      'c.id as calendar_id',
      sql<string>`COALESCE(c.display_name, c.name)`.as('name'),
      sql<string>`COALESCE(c.color, c.server_color, ${FALLBACK_COLOR})`.as('color'),
      'o.display_name as owner_name',
      // Only an address the owner proved is shown as theirs.
      sql<string>`COALESCE(${firstVerifiedAddressSql('o.id')}, o.username)`.as('owner_email'),
      sql<boolean>`${firstVerifiedAddressSql('o.id')} IS NOT NULL`.as('owner_email_verified'),
      's.permission',
      's.status',
    ])
    .where('r.user_id', '=', userId)
    .where(provenAddressSql('r.user_id', 's.email'))
    .where('c.ignored', '=', false)
    .where('c.user_id', '<>', userId)
    .orderBy('s.created_at')
    .execute();
  return rows;
}

export const publicShared = (r: SharedCalendarRow) => ({
  id: r.share_id,
  calendarId: r.calendar_id,
  name: r.name,
  color: r.color,
  ownerName: r.owner_name,
  ownerEmail: r.owner_email,
  ownerEmailVerified: r.owner_email_verified,
  permission: r.permission === 'write' ? ('write' as const) : ('read' as const),
  status: r.status === 'active' ? ('active' as const) : ('pending' as const),
});

/** One share addressed to the user, by the share's id: absent when it is someone else's. */
export async function shareForUser(db: Database, userId: string, shareId: string) {
  return (
    (await sharing(db)
      .selectFrom('calendar_shares as s')
      .innerJoin('calendars as c', 'c.id', 's.calendar_id')
      .innerJoin('calendar_share_recipients as r', 'r.share_id', 's.id')
      .select(['s.id', 's.status'])
      .where('s.id', '=', shareId)
      .where('r.user_id', '=', userId)
      .where(provenAddressSql('r.user_id', 's.email'))
      .where('c.user_id', '<>', userId)
      .executeTakeFirst()) ?? null
  );
}

/** Ids of the calendars other people shared with the user and the user accepted. */
export async function acceptedCalendarIds(db: Database, userId: string): Promise<string[]> {
  const rows = await sharedWithUser(db, userId);
  return rows.filter((r) => r.status === 'active').map((r) => r.calendar_id);
}

// ── The public ICS feed ──

const unfold = (ical: string) => ical.replace(/\r?\n[ \t]/g, '');

/** Components of one resource worth publishing: everything between the VCALENDAR header and its end. */
function components(ical: string): string[][] {
  const out: string[][] = [];
  let cur: string[] | null = null;
  let depth = 0;
  for (const line of ical.split(/\r?\n/)) {
    const up = line.toUpperCase();
    if (!cur) {
      if (up.startsWith('BEGIN:') && up !== 'BEGIN:VCALENDAR') {
        cur = [line];
        depth = 1;
      }
      continue;
    }
    cur.push(line);
    if (up.startsWith('BEGIN:')) depth++;
    else if (up.startsWith('END:') && --depth === 0) {
      out.push(cur);
      cur = null;
    }
  }
  return out;
}

/** A class other than PUBLIC: one nobody here knows is private too (RFC 5545 3.8.1.3), and so is one not readable. */
const PRIVATE_CLASS = /^CLASS(?![A-Z0-9-])(?!(?:;[^:\r\n]*)?:[ \t]*PUBLIC[ \t]*$)/im;

/** An event its owner did not leave public: shared and published calendars leave it out. */
export const isPrivateEvent = (ical: string): boolean => PRIVATE_CLASS.test(unfold(ical));

/** Resources merged between two yields to the event loop, so a large feed does not stall other requests. */
const MERGE_BATCH = 200;

/**
 * One VCALENDAR with the events of many resources. Each VTIMEZONE appears once. A resource whose events
 * the owner gave a `CLASS` other than `PUBLIC` is left out whole, its exceptions (`RECURRENCE-ID`
 * overrides) included even when they carry no class of their own: a link anyone can open must not publish
 * them. The owner's own export (`calendar.exportIcs`) keeps those and has no METHOD (`{ owner: true }`).
 * Every `MERGE_BATCH` resources it yields to the event loop.
 */
export async function mergeIcs(
  name: string,
  icals: readonly string[],
  opts: { owner?: boolean } = {},
): Promise<string> {
  const zones = new Map<string, string>();
  const events: string[] = [];
  for (let i = 0; i < icals.length; i++) {
    if (i > 0 && i % MERGE_BATCH === 0) await new Promise<void>((r) => setImmediate(r));
    const ical = icals[i] as string;
    const hidden = !opts.owner && isPrivateEvent(ical);
    for (const block of components(ical)) {
      const text = block.join('\r\n');
      if (block[0]?.toUpperCase() === 'BEGIN:VTIMEZONE') {
        if (hidden && !opts.owner) continue;
        const tzid = /^TZID:(.+)$/m.exec(unfold(text))?.[1]?.trim() ?? text;
        if (!zones.has(tzid)) zones.set(tzid, text);
      } else if (block[0]?.toUpperCase() === 'BEGIN:VEVENT') {
        if (opts.owner || !hidden) events.push(text);
      }
    }
  }
  const safeName = name.replace(/[\r\n]+/g, ' ').replace(/([;,])/g, '\\$1');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Plimail//Calendar//EN',
    'CALSCALE:GREGORIAN',
    ...(opts.owner ? [] : ['METHOD:PUBLISH']),
    `X-WR-CALNAME:${safeName}`,
    ...zones.values(),
    ...events,
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

/** What the lookup of a public link compares: SHA-256 of the token, hex. The token itself is never stored. */
export const publicTokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');

/** The token of a stored link, to show it again: decrypted, or the clear one not yet sealed. Null if neither. */
export function publicLinkToken(
  row: { token: string | null; token_enc: string | null },
  encryptionKey: string,
): string | null {
  if (row.token_enc) return decrypt(row.token_enc, encryptionKey, { error: () => {} });
  return row.token;
}

/** The two stored forms of a new token: its hash (lookup) and its encrypted copy (display). */
export const sealedToken = (token: string, encryptionKey: string) => ({
  token: null,
  token_hash: publicTokenHash(token),
  token_enc: encrypt(token, encryptionKey),
});

/**
 * Seals the links that still hold a clear token (made before 0064, or by the old backend after a rollback):
 * hash and encrypted copy are written, the clear token is erased. Idempotent, safe with several replicas (each
 * row is updated only while it still holds its clear token). Returns how many links it sealed.
 */
export async function sealPublicLinkTokens(db: Database, encryptionKey: string): Promise<number> {
  const rows = await sharing(db)
    .selectFrom('calendar_public_links')
    .select(['calendar_id', 'token'])
    .where('token', 'is not', null)
    .execute();
  let sealed = 0;
  for (const r of rows) {
    const done = await sharing(db)
      .updateTable('calendar_public_links')
      .set(sealedToken(r.token as string, encryptionKey))
      .where('calendar_id', '=', r.calendar_id)
      .where('token', '=', r.token as string)
      .executeTakeFirst();
    sealed += Number(done.numUpdatedRows);
  }
  return sealed;
}
