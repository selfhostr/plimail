// Calendar sharing (specs/api/calendar.md#sharing): shares and public links live in Postgres, because CalDAV has
// no sharing standard. A share names an address; its recipient is whoever owns that address as a mail account of
// theirs (never an address a CalDAV server merely lists, which a remote server could claim).
import type { Database } from '@plimail/core';
import { type ColumnType, type Generated, sql } from 'kysely';
import { FALLBACK_COLOR } from './store.ts';

type SharesTable = {
  id: Generated<string>;
  calendar_id: string;
  email: string;
  permission: string;
  status: ColumnType<string, string | undefined, string>;
  created_at: Generated<Date>;
};
type LinksTable = { calendar_id: string; token: string; created_at: Generated<Date> };
type Tables = { calendar_shares: SharesTable; calendar_public_links: LinksTable };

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

/** Who owns each address, from the mail accounts of this instance (the one used to tell `user` from `email`). */
async function accountHolders(db: Database, emails: string[]) {
  if (!emails.length) return new Map<string, { userId: string; name: string | null }>();
  const rows = await db
    .selectFrom('email_accounts as e')
    .innerJoin('users as u', 'u.id', 'e.user_id')
    .select([sql<string>`lower(e.email_address)`.as('email'), 'u.id as user_id', 'u.display_name'])
    .where(sql<boolean>`lower(e.email_address) = ANY(${emails}::text[])`)
    .execute();
  const out = new Map<string, { userId: string; name: string | null }>();
  for (const r of rows) if (!out.has(r.email)) out.set(r.email, { userId: r.user_id, name: r.display_name });
  return out;
}

type ShareRow = { id: string; email: string; permission: string; status: string };

export async function viewShares(db: Database, rows: ShareRow[]): Promise<ShareView[]> {
  const holders = await accountHolders(
    db,
    rows.map((r) => r.email),
  );
  return rows.map((r) => {
    const holder = holders.get(r.email);
    return {
      id: r.id,
      kind: holder ? 'user' : 'email',
      email: r.email,
      name: holder?.name ?? null,
      permission: r.permission === 'write' ? 'write' : 'read',
      status: r.status === 'active' ? 'active' : 'pending',
    };
  });
}

export async function sharesOf(db: Database, calendarId: string): Promise<ShareView[]> {
  const rows = await sharing(db)
    .selectFrom('calendar_shares')
    .select(['id', 'email', 'permission', 'status'])
    .where('calendar_id', '=', calendarId)
    .orderBy('created_at')
    .execute();
  return viewShares(db, rows);
}

/** The addresses of the user's own mail accounts, lower case. */
export async function ownMailAddresses(db: Database, userId: string): Promise<string[]> {
  const rows = await db
    .selectFrom('email_accounts')
    .select(sql<string>`lower(email_address)`.as('email'))
    .where('user_id', '=', userId)
    .execute();
  return [...new Set(rows.map((r) => r.email))];
}

export type SharedCalendarRow = {
  share_id: string;
  calendar_id: string;
  name: string;
  color: string;
  owner_name: string | null;
  owner_email: string;
  permission: string;
  status: string;
};

/** The shares addressed to the user (pending and active) on calendars that are still there. */
export async function sharedWithUser(db: Database, userId: string): Promise<SharedCalendarRow[]> {
  const addresses = await ownMailAddresses(db, userId);
  if (!addresses.length) return [];
  const rows = await sharing(db)
    .selectFrom('calendar_shares as s')
    .innerJoin('calendars as c', 'c.id', 's.calendar_id')
    .innerJoin('users as o', 'o.id', 'c.user_id')
    .select([
      's.id as share_id',
      'c.id as calendar_id',
      sql<string>`COALESCE(c.display_name, c.name)`.as('name'),
      sql<string>`COALESCE(c.color, c.server_color, ${FALLBACK_COLOR})`.as('color'),
      'o.display_name as owner_name',
      sql<string>`COALESCE(
        (SELECT lower(e.email_address) FROM email_accounts e WHERE e.user_id = o.id ORDER BY e.created_at LIMIT 1),
        o.username)`.as('owner_email'),
      's.permission',
      's.status',
    ])
    .where(sql<boolean>`s.email = ANY(${addresses}::text[])`)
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
  permission: r.permission === 'write' ? ('write' as const) : ('read' as const),
  status: r.status === 'active' ? ('active' as const) : ('pending' as const),
});

/** One share addressed to the user, by the share's id: absent when it is someone else's. */
export async function shareForUser(db: Database, userId: string, shareId: string) {
  const addresses = await ownMailAddresses(db, userId);
  if (!addresses.length) return null;
  return (
    (await sharing(db)
      .selectFrom('calendar_shares as s')
      .innerJoin('calendars as c', 'c.id', 's.calendar_id')
      .select(['s.id', 's.status'])
      .where('s.id', '=', shareId)
      .where(sql<boolean>`s.email = ANY(${addresses}::text[])`)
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

const PRIVATE_CLASS = /^CLASS(?:;[^:\r\n]*)?:(PRIVATE|CONFIDENTIAL)\s*$/im;

/** An event its owner marked private: shared and published calendars leave it out. */
export const isPrivateEvent = (ical: string): boolean => PRIVATE_CLASS.test(unfold(ical));

/** Resources merged between two yields to the event loop, so a large feed does not stall other requests. */
const MERGE_BATCH = 200;

/**
 * One VCALENDAR with the events of many resources. Each VTIMEZONE appears once. A resource whose events
 * the owner marked `CLASS:PRIVATE` or `CONFIDENTIAL` is left out whole, its exceptions (`RECURRENCE-ID`
 * overrides) included even when they carry no class of their own: a link anyone can open must not publish
 * them. Every `MERGE_BATCH` resources it yields to the event loop.
 */
export async function mergeIcs(name: string, icals: readonly string[]): Promise<string> {
  const zones = new Map<string, string>();
  const events: string[] = [];
  for (let i = 0; i < icals.length; i++) {
    if (i > 0 && i % MERGE_BATCH === 0) await new Promise<void>((r) => setImmediate(r));
    const ical = icals[i] as string;
    const hidden = isPrivateEvent(ical);
    for (const block of components(ical)) {
      const text = block.join('\r\n');
      if (block[0]?.toUpperCase() === 'BEGIN:VTIMEZONE') {
        if (hidden) continue;
        const tzid = /^TZID:(.+)$/m.exec(unfold(text))?.[1]?.trim() ?? text;
        if (!zones.has(tzid)) zones.set(tzid, text);
      } else if (block[0]?.toUpperCase() === 'BEGIN:VEVENT') {
        if (!hidden) events.push(text);
      }
    }
  }
  const safeName = name.replace(/[\r\n]+/g, ' ').replace(/([;,])/g, '\\$1');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Plimail//Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${safeName}`,
    ...zones.values(),
    ...events,
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}
