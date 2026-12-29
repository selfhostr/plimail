// Brings the address books of one CardDAV account up to date: discovery, the books the home lists (a book
// gone from the listing is dropped with its cards), then each book's incremental sync. A book's sync state
// is stored only after its changes are applied, in the same transaction, so a failed run starts again from
// the last state that matches the rows. A book that fails does not stop the others (INV-14): its error is
// stored on the book and named in the account's.
import {
  bindCredentials,
  type CarddavCredentials,
  CarddavError,
  type FetchedCard,
  type SyncState,
} from '@plimail/carddav';
import { type Database, decrypt, type Logger } from '@plimail/core';
import { UserLimiter } from '../mail/imageProxy.ts';
import type { CarddavApi } from './clients.ts';
import { type AccountRow, type CardWrite, cardKey, INVALID_SUMMARY, tables, upsertCards } from './store.ts';
import { withReadBudget } from './transport.ts';

const ERROR_MAX = 500;

/**
 * What one address book may hold. Past `cardsPerBook` or `bookBytes` the book's sync fails with an explicit
 * error and nothing of that run is kept; a single vCard past `vcardBytes` is kept as a placeholder left out
 * of lists (so the sync state stays true) and named in the book's error. `readBytes` bounds what one book's
 * sync downloads (listings included), so the run's memory is bounded before anything is stored.
 */
export const SYNC_LIMITS = {
  cardsPerBook: 20_000,
  vcardBytes: 1024 * 1024,
  bookBytes: 64 * 1024 * 1024,
  readBytes: 128 * 1024 * 1024,
};

/** Rows written per statement, and keys per `IN (...)` list (Postgres takes at most 65535 parameters). */
const WRITE_CHUNK = 50;
const KEY_CHUNK = 1000;

/** Postgres refuses NUL in text and JSON: a server that sends one must not block the account's sync. */
export const withoutNul = (s: string): string => s.replaceAll('\0', '');

// The sync state as JSON for a JSONB column, which refuses `\u0000` as well.
const stateJson = (state: SyncState): string =>
  JSON.stringify(state, (_key, v: unknown) => (typeof v === 'string' ? withoutNul(v) : v));

const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

/** A book past one of SYNC_LIMITS. */
export class AddressBookLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AddressBookLimitError';
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The words a user may see: a CardDAV or limit error's own, anything else a generic line (logged in full). */
export function syncErrorText(err: unknown): string {
  const known = err instanceof CarddavError || err instanceof AddressBookLimitError;
  const text = known ? (err as Error).message || 'Sync failed' : 'Sync failed';
  return withoutNul(text).slice(0, ERROR_MAX);
}

/**
 * Account syncs running at once in the process, whoever started them. Each one may hold up to
 * `SYNC_LIMITS.readBytes` of downloaded cards: without a bound, parallel syncs against a server that answers
 * at the caps would exhaust the API's memory. The others wait their turn.
 */
export const MAX_PARALLEL_SYNCS = 2;

export type AddressBookSyncDeps = {
  db: Database;
  client: CarddavApi;
  encryptionKey: string;
  allowPrivateHosts(): Promise<boolean>;
  log: Logger;
  limits?: typeof SYNC_LIMITS;
};

/** `unread`: the books (ids) this run could not bring up to date, or all of them. */
export type SyncOutcome = { ok: true } | { ok: false; error: string; unread: 'all' | string[] };

export class AddressBookSync {
  readonly #deps: AddressBookSyncDeps;
  readonly #limits: typeof SYNC_LIMITS;
  readonly #running = new Map<string, Promise<SyncOutcome>>();
  /** MAX_PARALLEL_SYNCS for the whole process: one key, every run. */
  readonly #slots = new UserLimiter(MAX_PARALLEL_SYNCS);

  constructor(deps: AddressBookSyncDeps) {
    this.#deps = deps;
    this.#limits = deps.limits ?? SYNC_LIMITS;
  }

  /** Whether a run of this account is in progress in this process (one API process serves the app). */
  isSyncing(accountId: string): boolean {
    return this.#running.has(accountId);
  }

  /** The credentials of an account row, bound to its server's origin. */
  async credentials(
    account: Pick<AccountRow, 'server_url' | 'username' | 'password'>,
  ): Promise<CarddavCredentials> {
    const password = decrypt(account.password, this.#deps.encryptionKey, this.#deps.log);
    if (password === null) throw new CarddavError('The stored password cannot be read: enter it again');
    return bindCredentials(account.server_url, {
      username: account.username,
      password,
      allowPrivate: await this.#deps.allowPrivateHosts(),
    });
  }

  /** One run per account at a time: a second caller gets the run in progress. */
  syncAccount(account: AccountRow): Promise<SyncOutcome> {
    const running = this.#running.get(account.id);
    if (running) return running;
    const run = this.#slots
      .run('all', () => this.#run(account))
      .finally(() => this.#running.delete(account.id));
    this.#running.set(account.id, run);
    return run;
  }

  async #run(account: AccountRow): Promise<SyncOutcome> {
    const { db, client, log } = this.#deps;
    let outcome: SyncOutcome = { ok: true };
    try {
      const creds = await this.credentials(account);
      const { home } = await client.discover(account.server_url, creds);
      const { books } = await client.listAddressBooks(home, creds);
      const kept: string[] = [];
      const failed: string[] = [];
      const unread: string[] = [];
      for (const book of books) {
        let bookId: string | null = null;
        try {
          const row = await tables(db)
            .insertInto('carddav_books')
            .values({
              account_id: account.id,
              user_id: account.user_id,
              url: book.url,
              name: withoutNul(book.name).slice(0, 200),
              description: book.description == null ? null : withoutNul(book.description).slice(0, 1000),
              read_only: book.readOnly,
              sync_state: null,
            })
            .onConflict((oc) =>
              oc.columns(['account_id', 'url']).doUpdateSet((eb) => ({
                name: eb.ref('excluded.name'),
                description: eb.ref('excluded.description'),
                read_only: eb.ref('excluded.read_only'),
              })),
            )
            .returning(['id', 'name', 'sync_state'])
            .executeTakeFirstOrThrow();
          bookId = row.id;
          kept.push(row.id);
          const warning = await this.#syncBook(row.id, book.url, account.user_id, row.sync_state, creds);
          if (warning) failed.push(`${row.name}: ${warning}`);
        } catch (err) {
          const error = syncErrorText(err);
          log.warn({ err, accountId: account.id, bookId }, 'address books: book sync failed');
          failed.push(`${withoutNul(book.name).slice(0, 200)}: ${error}`);
          if (bookId) {
            unread.push(bookId);
            await tables(db)
              .updateTable('carddav_books')
              .set({ last_error: error })
              .where('id', '=', bookId)
              .execute();
          }
        }
      }
      // A book the home still lists is kept even if its sync failed; only an unlisted one goes.
      let gone = tables(db).deleteFrom('carddav_books').where('account_id', '=', account.id);
      if (kept.length) gone = gone.where('id', 'not in', kept);
      await gone.execute();
      if (failed.length) {
        const head = failed.length === 1 ? '1 address book' : `${failed.length} address books`;
        outcome = {
          ok: false,
          error: withoutNul(`${head} not synced: ${failed.join('; ')}`).slice(0, ERROR_MAX),
          unread,
        };
      }
    } catch (err) {
      log.warn({ err, accountId: account.id }, 'address books: sync failed');
      outcome = { ok: false, error: syncErrorText(err), unread: 'all' };
    }
    await tables(db)
      .updateTable('carddav_accounts')
      .set(outcome.ok ? { last_sync_at: new Date(), last_error: null } : { last_error: outcome.error })
      .where('id', '=', account.id)
      .execute();
    return outcome;
  }

  // Applies one book's changes. Returns the warning stored on the book (vCards left out), or null.
  async #syncBook(
    bookId: string,
    url: string,
    userId: string,
    previous: SyncState | null,
    creds: CarddavCredentials,
  ): Promise<string | null> {
    const { db, client } = this.#deps;
    const limits = this.#limits;
    // The etag of every row as the run starts: a row a route wrote since (create, update, delete) is newer than
    // what this run downloaded, and is left as the route wrote it. The next sync settles it with the server.
    const start = new Map(
      (
        await tables(db)
          .selectFrom('carddav_cards')
          .select(['href_key', 'etag'])
          .where('book_id', '=', bookId)
          .execute()
      ).map((r) => [r.href_key, r.etag]),
    );
    const result = await withReadBudget(limits.readBytes, () => client.syncAddressBook(url, previous, creds));
    const total = Object.keys(result.state.cards).length;
    if (total > limits.cardsPerBook) {
      throw new AddressBookLimitError(
        `This address book has ${total} cards; Plimail keeps at most ${limits.cardsPerBook}`,
      );
    }
    if (result.method === 'unchanged' && previous?.syncToken === result.state.syncToken) return null;
    let tooLarge = 0;
    const warning = () =>
      tooLarge
        ? `${tooLarge === 1 ? '1 card' : `${tooLarge} cards`} larger than ${mb(limits.vcardBytes)} left out`
        : null;
    // Whether the row of `key` is still as the run found it (absent then, absent now; or the same etag).
    const untouched = (key: string, now: { etag: string | null } | undefined) =>
      start.has(key) ? now !== undefined && now.etag === start.get(key) : now === undefined;

    await db.transaction().execute(async (trx) => {
      const current = async (keys: string[]) =>
        new Map(
          (
            await tables(trx)
              .selectFrom('carddav_cards')
              .select(['id', 'href_key', 'etag'])
              .where('book_id', '=', bookId)
              .where('href_key', 'in', keys)
              .forUpdate()
              .execute()
          ).map((r) => [r.href_key, r]),
        );
      for (const keys of chunks([...new Set(result.removed.map(cardKey))], KEY_CHUNK)) {
        const rows = await current(keys);
        const ids = keys.flatMap((k) => {
          const row = rows.get(k);
          return row && untouched(k, row) ? [row.id] : [];
        });
        if (ids.length) await tables(trx).deleteFrom('carddav_cards').where('id', 'in', ids).execute();
      }
      // One row per address, the last the server sent.
      const changed = [...new Map(result.changed.map((c) => [cardKey(c.url), c])).values()];
      for (const batch of chunks(changed, WRITE_CHUNK)) {
        const rows = await current(batch.map((c) => cardKey(c.url)));
        const writes: CardWrite[] = [];
        for (const card of batch) {
          const key = cardKey(card.url);
          if (!untouched(key, rows.get(key))) continue;
          writes.push(this.#write(bookId, userId, card, () => tooLarge++));
        }
        await upsertCards(trx, writes);
      }
      const size = await tables(trx)
        .selectFrom('carddav_cards')
        .select((eb) =>
          eb.fn.coalesce(eb.fn.sum<string>(eb.fn('octet_length', ['vcard'])), eb.val('0')).as('n'),
        )
        .where('book_id', '=', bookId)
        .executeTakeFirstOrThrow();
      if (Number(size.n) > limits.bookBytes) {
        throw new AddressBookLimitError(
          `This address book holds more than ${mb(limits.bookBytes)} of cards; Plimail keeps at most that`,
        );
      }
      await tables(trx)
        .updateTable('carddav_books')
        .set({ sync_state: stateJson(result.state) as never, last_error: warning() })
        .where('id', '=', bookId)
        .execute();
    });
    return warning();
  }

  #write(bookId: string, userId: string, card: FetchedCard, onTooLarge: () => void): CardWrite {
    const vcard = withoutNul(card.vcard);
    const base = { bookId, userId, href: card.url, etag: card.etag && withoutNul(card.etag) };
    if (Buffer.byteLength(vcard) > this.#limits.vcardBytes) {
      onTooLarge();
      return { ...base, vcard: '', summary: INVALID_SUMMARY };
    }
    return { ...base, vcard };
  }
}
