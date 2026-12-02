// Brings the address books of one CardDAV account up to date: discovery, the books the home lists (a book
// gone from the listing is dropped with its cards), then each book's incremental sync. A book's sync state
// is stored only after its changes are applied, in the same transaction, so a failed run starts again from
// the last state that matches the rows.
import { bindCredentials, type CarddavCredentials, hrefKey, type SyncState } from '@plimail/carddav';
import { type Database, decrypt, type Logger } from '@plimail/core';
import type { CarddavApi } from './clients.ts';
import { type AccountRow, tables, upsertCard } from './store.ts';

const ERROR_MAX = 500;

export type AddressBookSyncDeps = {
  db: Database;
  client: CarddavApi;
  encryptionKey: string;
  allowPrivateHosts(): Promise<boolean>;
  log: Logger;
};

export type SyncOutcome = { ok: true } | { ok: false; error: string };

export class AddressBookSync {
  readonly #deps: AddressBookSyncDeps;
  readonly #running = new Map<string, Promise<SyncOutcome>>();

  constructor(deps: AddressBookSyncDeps) {
    this.#deps = deps;
  }

  isSyncing(accountId: string): boolean {
    return this.#running.has(accountId);
  }

  /** The credentials of an account row, bound to its server's origin. */
  async credentials(
    account: Pick<AccountRow, 'server_url' | 'username' | 'password'>,
  ): Promise<CarddavCredentials> {
    const password = decrypt(account.password, this.#deps.encryptionKey, this.#deps.log);
    if (password === null) throw new Error('The stored password cannot be read: enter it again');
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
    const run = this.#run(account).finally(() => this.#running.delete(account.id));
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
      for (const book of books) {
        const row = await tables(db)
          .insertInto('carddav_books')
          .values({
            account_id: account.id,
            user_id: account.user_id,
            url: book.url,
            name: book.name.slice(0, 200),
            description: book.description?.slice(0, 1000) ?? null,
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
          .returning(['id', 'sync_state'])
          .executeTakeFirstOrThrow();
        kept.push(row.id);
        await this.#syncBook(row.id, book.url, account.user_id, row.sync_state, creds);
      }
      let gone = tables(db).deleteFrom('carddav_books').where('account_id', '=', account.id);
      if (kept.length) gone = gone.where('id', 'not in', kept);
      await gone.execute();
    } catch (err) {
      const error = ((err as Error).message || 'Sync failed').slice(0, ERROR_MAX);
      log.warn({ err, accountId: account.id }, 'address books: sync failed');
      outcome = { ok: false, error };
    }
    await tables(db)
      .updateTable('carddav_accounts')
      .set(outcome.ok ? { last_sync_at: new Date(), last_error: null } : { last_error: outcome.error })
      .where('id', '=', account.id)
      .execute();
    return outcome;
  }

  async #syncBook(
    bookId: string,
    url: string,
    userId: string,
    previous: SyncState | null,
    creds: CarddavCredentials,
  ): Promise<void> {
    const result = await this.#deps.client.syncAddressBook(url, previous, creds);
    if (result.method === 'unchanged' && previous?.syncToken === result.state.syncToken) return;
    await this.#deps.db.transaction().execute(async (trx) => {
      if (result.removed.length) {
        await tables(trx)
          .deleteFrom('carddav_cards')
          .where('book_id', '=', bookId)
          .where('href_key', 'in', result.removed.map(hrefKey))
          .execute();
      }
      for (const card of result.changed) {
        await upsertCard(trx, { bookId, userId, href: card.url, etag: card.etag, vcard: card.vcard });
      }
      await tables(trx)
        .updateTable('carddav_books')
        .set({ sync_state: JSON.stringify(result.state) as never })
        .where('id', '=', bookId)
        .execute();
    });
  }
}
