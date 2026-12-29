// Contacts and address books on Postgres (specs/api/contacts.md). Shared by the REST routes and the
// CardDAV server, so both bump the same sync token and keep the same uniqueness rules.
import { createHash, randomUUID } from 'node:crypto';
import { generateVCard } from '@plimail/calendar';
import type { Database } from '@plimail/core';
import { sql } from 'kysely';
import { forgetCreated } from '../create/keys.ts';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const md5 = (text: string): string => createHash('md5').update(text).digest('hex');

/** True for a Postgres unique violation, from pg or PGlite. */
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';
}

/** True when a unique violation is the (book, uid) key, not the book's primary email. */
export const isUidConflict = (err: unknown): boolean =>
  isUniqueViolation(err) && String((err as { constraint?: unknown }).constraint ?? '').includes('uid');

/** The user's default address book id, created by the first write. */
export async function defaultAddressBook(db: Database, userId: string): Promise<string> {
  const row = await db
    .insertInto('address_books')
    .values({ user_id: userId, name: 'Personal' })
    .onConflict((oc) => oc.columns(['user_id', 'name']).doUpdateSet({ updated_at: sql`now()` }))
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/** A new random token: CardDAV clients see a changed ctag and sync-token. */
export async function bumpSyncToken(db: Database, addressBookId: string): Promise<void> {
  await db
    .updateTable('address_books')
    .set({ sync_token: sql<string>`gen_random_uuid()::text`, updated_at: sql`now()` })
    .where('id', '=', addressBookId)
    .execute();
}

const ROW_COLUMNS = [
  'id',
  'uid',
  'display_name',
  'first_name',
  'last_name',
  'primary_email',
  'emails',
  'phones',
  'organization',
  'notes',
  'is_auto',
  'send_count',
  'last_sent',
  'etag',
  'created_at',
  'updated_at',
] as const;

const likeOf = (q: string): string => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

export type ListOptions = { q?: string; limit: number; offset: number; isAuto: boolean | null };

/** The columns of a `contacts.list` row (`ContactListItem`). */
const LIST_SELECTION = [
  'c.id',
  'c.uid',
  'c.display_name',
  'c.first_name',
  'c.last_name',
  'c.primary_email',
  'c.emails',
  'c.phones',
  'c.organization',
  'c.notes',
  'c.is_auto',
  'c.send_count',
  'c.last_sent',
  'c.etag',
  'c.created_at',
  'c.updated_at',
  sql<boolean>`(c.photo_data IS NOT NULL)`.as('has_contact_photo'),
] as const;

/** The user's contacts among `ids`, as `contacts.list` rows (sync.changes payloads). */
export async function contactRows(db: Database, userId: string, ids: string[]) {
  if (ids.length === 0) return [];
  return db
    .selectFrom('contacts as c')
    .where('c.user_id', '=', userId)
    .where('c.id', 'in', ids)
    .select(LIST_SELECTION)
    .execute();
}

export async function listContacts(db: Database, userId: string, opts: ListOptions) {
  const q = opts.q?.trim();
  const base = () => {
    let qb = db.selectFrom('contacts as c').where('c.user_id', '=', userId);
    if (q) {
      const like = likeOf(q);
      qb = qb.where(
        sql<boolean>`(
          c.display_name ILIKE ${like}
          OR c.primary_email ILIKE ${like}
          OR c.organization ILIKE ${like}
          OR public.plimail_json_values(c.emails) ILIKE ${like}
          OR public.plimail_json_values(c.phones) ILIKE ${like}
        )`,
      );
    }
    if (opts.isAuto !== null) qb = qb.where('c.is_auto', '=', opts.isAuto);
    return qb;
  };
  const rows = await base()
    .select(LIST_SELECTION)
    .orderBy('c.is_auto', 'asc')
    .orderBy('c.send_count', 'desc')
    .orderBy(sql`lower(coalesce(c.display_name, c.primary_email, ''))`, 'asc')
    .limit(opts.limit)
    .offset(opts.offset)
    .execute();
  const count = await base().select(sql<string>`count(*)`.as('n')).executeTakeFirstOrThrow();
  return { contacts: rows, total: Number(count.n) };
}

export async function getContact(db: Database, userId: string, id: string) {
  if (!UUID_RE.test(id)) return null;
  const row = await db
    .selectFrom('contacts')
    .select([...ROW_COLUMNS, 'photo_data', 'vcard'])
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  return row ?? null;
}

/** A contact as `contacts.create` answers it: the row `id`, else the one that holds `uid`. */
export async function findCreated(db: Database, userId: string, uid: string, id: string | null) {
  const row = await db
    .selectFrom('contacts')
    .select([...ROW_COLUMNS])
    .where('user_id', '=', userId)
    .where((eb) => eb.or([eb('uid', '=', uid), ...(id ? [eb('id', '=', id)] : [])]))
    .limit(1)
    .executeTakeFirst();
  return row ?? null;
}

export async function photoDataFor(db: Database, userId: string, email: string): Promise<string | null> {
  const row = await db
    .selectFrom('contacts')
    .select('photo_data')
    .where('user_id', '=', userId)
    .where('primary_email', '=', email.trim().toLowerCase())
    .where('photo_data', 'is not', null)
    .limit(1)
    .executeTakeFirst();
  return row?.photo_data ?? null;
}

export type ContactFields = {
  displayName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  organization?: string | null;
  notes?: string | null;
  emails?: Record<string, unknown>[];
  phones?: Record<string, unknown>[];
};

const clean = (v: string | null | undefined): string | null => v || null;

export const primaryOf = (emails: Record<string, unknown>[] | undefined): string | null => {
  const value = emails?.[0]?.value;
  return typeof value === 'string' && value ? value.toLowerCase().trim() : null;
};

type CardEntries = { value?: string | null; type?: string | null }[];

export async function createContact(
  db: Database,
  userId: string,
  f: ContactFields,
  uid: string = randomUUID(),
) {
  const emails = f.emails ?? [];
  const phones = f.phones ?? [];
  const primary = primaryOf(emails);
  const bookId = await defaultAddressBook(db, userId);
  const vcard = generateVCard({
    uid,
    displayName: f.displayName,
    firstName: f.firstName,
    lastName: f.lastName,
    emails: emails as CardEntries,
    phones: phones as CardEntries,
    organization: f.organization,
    notes: f.notes,
  });
  const row = await db
    .insertInto('contacts')
    .values({
      address_book_id: bookId,
      user_id: userId,
      uid,
      vcard,
      etag: md5(vcard),
      display_name: clean(f.displayName),
      first_name: clean(f.firstName),
      last_name: clean(f.lastName),
      primary_email: primary,
      emails: JSON.stringify(emails),
      phones: JSON.stringify(phones),
      organization: clean(f.organization),
      notes: clean(f.notes),
      is_auto: false,
    })
    .returning([...ROW_COLUMNS])
    .executeTakeFirstOrThrow();
  await bumpSyncToken(db, bookId);
  return row;
}

/** Partial update: an absent field keeps its value. Null when the contact is not the user's. */
export async function updateContact(db: Database, userId: string, id: string, f: ContactFields) {
  const c = await getContact(db, userId, id);
  if (!c) return null;
  const emails = f.emails ?? (c.emails as Record<string, unknown>[]);
  const phones = f.phones ?? (c.phones as Record<string, unknown>[]);
  const display = f.displayName !== undefined ? f.displayName : c.display_name;
  const first = f.firstName !== undefined ? f.firstName : c.first_name;
  const last = f.lastName !== undefined ? f.lastName : c.last_name;
  const org = f.organization !== undefined ? f.organization : c.organization;
  const notes = f.notes !== undefined ? f.notes : c.notes;
  const primary = f.emails === undefined ? c.primary_email : primaryOf(emails);
  // CATEGORIES came from the address book's own client: keep the names of the groups made from them
  // (source 'category'; a 'local' group is a KIND:group card, not a category), case-insensitive order.
  const groups = await db
    .selectFrom('contact_group_members as m')
    .innerJoin('contact_groups as g', 'g.id', 'm.group_id')
    .select('g.name')
    .where('m.contact_id', '=', id)
    .where('g.user_id', '=', userId)
    .where('g.source', '=', 'category')
    .orderBy(sql`lower(g.name)`)
    .execute();
  const vcard = generateVCard({
    uid: c.uid,
    categories: groups.map((g) => g.name),
    displayName: display,
    firstName: first,
    lastName: last,
    emails: emails as CardEntries,
    phones: phones as CardEntries,
    organization: org,
    notes,
  });
  const row = await db
    .updateTable('contacts')
    .set({
      display_name: clean(display),
      first_name: clean(first),
      last_name: clean(last),
      primary_email: primary,
      emails: JSON.stringify(emails),
      phones: JSON.stringify(phones),
      organization: clean(org),
      notes: clean(notes),
      vcard,
      etag: md5(vcard),
      updated_at: sql`now()`,
      is_auto: false,
    })
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .returning([...ROW_COLUMNS])
    .executeTakeFirst();
  if (!row) return null;
  const book = await db
    .selectFrom('contacts')
    .select('address_book_id')
    .where('id', '=', id)
    .executeTakeFirst();
  if (book) await bumpSyncToken(db, book.address_book_id);
  return row;
}

export async function deleteContact(db: Database, userId: string, id: string): Promise<boolean> {
  if (!UUID_RE.test(id)) return false;
  const row = await db
    .deleteFrom('contacts')
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .returning(['address_book_id', 'uid'])
    .executeTakeFirst();
  if (!row) return false;
  await forgetCreated(db, userId, row.uid);
  await bumpSyncToken(db, row.address_book_id);
  return true;
}
