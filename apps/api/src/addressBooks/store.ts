// The remote address books in Postgres (migration 0008): accounts, their books with the sync state of
// @plimail/carddav, and the cards. Every read and write is filtered on the session's user (INV-24).
import { type Contact, hrefKey, parseVCard, type SyncState } from '@plimail/carddav';
import type { Database } from '@plimail/core';
import type { Generated, Selectable } from 'kysely';
import { sql } from 'kysely';

type AccountsTable = {
  id: Generated<string>;
  user_id: string;
  name: string;
  server_url: string;
  username: string;
  password: string;
  last_sync_at: Date | null;
  last_error: string | null;
  created_at: Generated<Date>;
};

type BooksTable = {
  id: Generated<string>;
  account_id: string;
  user_id: string;
  url: string;
  name: string;
  description: string | null;
  read_only: Generated<boolean>;
  sync_state: SyncState | null;
  last_error: Generated<string | null>;
};

/** What lists and suggestions read of a card, kept beside its vCard text. */
export type CardSummary = {
  uid: string | null;
  formattedName: string;
  name: Contact['name'];
  emails: { value: string; types: string[]; pref: boolean }[];
  phones: { value: string; types: string[]; pref: boolean }[];
  organization: string | null;
  categories: string[];
  hasPhoto: boolean;
  /**
   * Name, given and family name, organization, addresses and numbers, case and accents folded, one per line:
   * what `listContacts` and `suggest` filter on in SQL. Not returned.
   */
  search?: string;
  /** The card could not be read, or was larger than the cap: kept so the sync state stays true, left out of lists. */
  invalid?: true;
};

type CardsTable = {
  id: Generated<string>;
  book_id: string;
  user_id: string;
  href: string;
  href_key: string;
  etag: string | null;
  vcard: string;
  summary: CardSummary;
};

type Tables = { carddav_accounts: AccountsTable; carddav_books: BooksTable; carddav_cards: CardsTable };

export const tables = (db: Database) => db.withTables<Tables>();

export type AccountRow = Selectable<AccountsTable> & { book_count: number; contact_count: number };
export type BookRow = Selectable<BooksTable> & { account_name: string };
export type CardRow = Selectable<CardsTable>;

/** Lower case without accents: "José" and "jose" are the same. */
export const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function summarize(contact: Contact): CardSummary {
  const value = (v: Contact['emails'][number]) => ({ value: v.value, types: v.types, pref: v.pref });
  const search = [
    contact.formattedName,
    contact.name?.given ?? '',
    contact.name?.family ?? '',
    contact.organization?.name ?? '',
    ...contact.emails.map((e) => e.value),
    ...contact.phones.map((p) => p.value),
  ]
    .map((h) => fold(h).replace(/[\r\n]+/g, ' '))
    .join('\n');
  return {
    uid: contact.uid,
    formattedName: contact.formattedName,
    name: contact.name,
    emails: contact.emails.map(value),
    phones: contact.phones.map(value),
    organization: contact.organization?.name || null,
    categories: contact.categories,
    hasPhoto: contact.photo !== null,
    search,
  };
}

/** The summary of a card that is kept but not shown (unreadable, or larger than the cap). */
export const INVALID_SUMMARY: CardSummary = {
  uid: null,
  formattedName: '',
  name: null,
  emails: [],
  phones: [],
  organization: null,
  categories: [],
  hasPhoto: false,
  invalid: true,
};

export function summaryOf(vcard: string): CardSummary {
  try {
    return summarize(parseVCard(vcard));
  } catch {
    return INVALID_SUMMARY;
  }
}

// ── Accounts ──

function accountsQuery(db: Database) {
  return tables(db)
    .selectFrom('carddav_accounts as a')
    .selectAll('a')
    .select([
      sql<number>`(SELECT COUNT(*)::int FROM carddav_books b WHERE b.account_id = a.id)`.as('book_count'),
      sql<number>`(SELECT COUNT(*)::int FROM carddav_cards c JOIN carddav_books b ON b.id = c.book_id WHERE b.account_id = a.id AND NOT (c.summary ? 'invalid'))`.as(
        'contact_count',
      ),
    ]);
}

export async function listAccounts(db: Database, userId: string): Promise<AccountRow[]> {
  return accountsQuery(db).where('a.user_id', '=', userId).orderBy('a.created_at').execute();
}

export async function loadAccount(db: Database, userId: string, id: string): Promise<AccountRow | null> {
  return (
    (await accountsQuery(db).where('a.id', '=', id).where('a.user_id', '=', userId).executeTakeFirst()) ??
    null
  );
}

export function publicAccount(a: AccountRow) {
  return {
    id: a.id,
    name: a.name,
    serverUrl: a.server_url,
    username: a.username,
    lastSyncAt: a.last_sync_at ? new Date(a.last_sync_at).toISOString() : null,
    lastError: a.last_error,
    bookCount: Number(a.book_count ?? 0),
    contactCount: Number(a.contact_count ?? 0),
  };
}

/** Adds an account, or for the same server and login replaces the password and name and clears the error. */
export async function saveAccount(
  db: Database,
  userId: string,
  v: { name: string; serverUrl: string; username: string; encryptedPassword: string },
): Promise<string> {
  const row = await tables(db)
    .insertInto('carddav_accounts')
    .values({
      user_id: userId,
      name: v.name,
      server_url: v.serverUrl,
      username: v.username,
      password: v.encryptedPassword,
    })
    .onConflict((oc) =>
      oc.columns(['user_id', 'server_url', 'username']).doUpdateSet((eb) => ({
        password: eb.ref('excluded.password'),
        name: eb.ref('excluded.name'),
        last_error: null,
      })),
    )
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

// ── Books ──

function booksQuery(db: Database) {
  return tables(db)
    .selectFrom('carddav_books as b')
    .innerJoin('carddav_accounts as a', 'a.id', 'b.account_id')
    .selectAll('b')
    .select('a.name as account_name');
}

export async function listBooks(db: Database, userId: string) {
  return booksQuery(db)
    .select(
      sql<number>`(SELECT COUNT(*)::int FROM carddav_cards c WHERE c.book_id = b.id AND NOT (c.summary ? 'invalid'))`.as(
        'contact_count',
      ),
    )
    .where('b.user_id', '=', userId)
    .orderBy('a.created_at')
    .orderBy('b.name')
    .execute();
}

/** A book as `addressBooks.list` shows it. */
export function publicBook(b: BookRow & { contact_count?: number | null }) {
  return {
    id: b.id,
    accountId: b.account_id,
    accountName: b.account_name,
    name: b.name,
    description: b.description,
    readOnly: b.read_only,
    contactCount: Number(b.contact_count ?? 0),
    lastError: b.last_error,
  };
}

export async function loadBook(db: Database, userId: string, id: string): Promise<BookRow | null> {
  return (
    (await booksQuery(db).where('b.id', '=', id).where('b.user_id', '=', userId).executeTakeFirst()) ?? null
  );
}

// ── Cards ──

export async function loadCard(
  db: Database,
  userId: string,
  id: string,
): Promise<(CardRow & { book: BookRow }) | null> {
  const card = await tables(db)
    .selectFrom('carddav_cards')
    .selectAll()
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  if (!card) return null;
  const book = await loadBook(db, userId, card.book_id);
  return book ? { ...card, book } : null;
}

/** The id of a card of the user: the row `id`, else the one that holds `uid`. */
export async function findCreatedCard(
  db: Database,
  userId: string,
  uid: string,
  id: string | null,
): Promise<string | null> {
  const row = await tables(db)
    .selectFrom('carddav_cards')
    .select('id')
    .where('user_id', '=', userId)
    .where((eb) => eb.or([sql<boolean>`summary->>'uid' = ${uid}`, ...(id ? [eb('id', '=', id)] : [])]))
    .limit(1)
    .executeTakeFirst();
  return row?.id ?? null;
}

/** The key of a card's address (hrefKey), without NUL: a `%00` in an href must not stop the sync. */
export const cardKey = (href: string): string => hrefKey(href).replaceAll('\0', '');

export type CardWrite = {
  bookId: string;
  userId: string;
  href: string;
  etag: string | null;
  vcard: string;
  /** Set for a card kept as a placeholder (larger than the cap): its summary is invalid. */
  summary?: CardSummary;
};

export async function upsertCard(db: Database, v: CardWrite): Promise<CardRow> {
  const [row] = await upsertCards(db, [v]);
  return row as CardRow;
}

/** Inserts or replaces several cards in one statement. */
export async function upsertCards(db: Database, cards: CardWrite[]): Promise<CardRow[]> {
  if (!cards.length) return [];
  return tables(db)
    .insertInto('carddav_cards')
    .values(
      cards.map((v) => ({
        book_id: v.bookId,
        user_id: v.userId,
        href: v.href,
        href_key: cardKey(v.href),
        etag: v.etag,
        vcard: v.vcard,
        summary: JSON.stringify(v.summary ?? summaryOf(v.vcard)) as never,
      })),
    )
    .onConflict((oc) =>
      oc.columns(['book_id', 'href_key']).doUpdateSet((eb) => ({
        href: eb.ref('excluded.href'),
        etag: eb.ref('excluded.etag'),
        vcard: eb.ref('excluded.vcard'),
        summary: eb.ref('excluded.summary'),
      })),
    )
    .returningAll()
    .execute();
}

export function publicCard(card: CardRow) {
  const s = card.summary;
  return {
    id: card.id,
    bookId: card.book_id,
    uid: s.uid,
    etag: card.etag,
    formattedName: s.formattedName,
    name: s.name,
    emails: s.emails,
    phones: s.phones,
    organization: s.organization,
    categories: s.categories,
    hasPhoto: s.hasPhoto,
  };
}
