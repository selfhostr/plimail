// /api/address-books: remote CardDAV address books (V1.1, specs/api/address-books.md). Accounts on a CardDAV
// server, their books synced into Postgres, cards written back under an etag precondition, and recipient
// suggestions. Contracts: packages/contract/src/api/address-books.ts.

import { randomUUID } from 'node:crypto';
import {
  bindCredentials,
  CarddavConflictError,
  CarddavError,
  type Contact,
  emptyContact,
  parseVCard,
  serializeVCard,
  suggestRecipients,
} from '@plimail/carddav';
import { addressBooksRoutes } from '@plimail/contract';
import { encrypt } from '@plimail/core';
import { sql } from 'kysely';
import { remoteDavClients } from '../addressBooks/clients.ts';
import { applyInput, type ContactInput, hasContent, photoDataUri } from '../addressBooks/contact.ts';
import { CARDDAV_READ_ONLY_CODE, CARDDAV_READ_ONLY_TEXT, carddavReadOnly } from '../addressBooks/readOnly.ts';
import { serverUrlError } from '../addressBooks/serverUrl.ts';
import {
  type CardSummary,
  listAccounts,
  listBooks,
  loadAccount,
  loadBook,
  loadCard,
  publicAccount,
  publicCard,
  saveAccount,
  tables,
  upsertCard,
} from '../addressBooks/store.ts';
import { AddressBookSync } from '../addressBooks/sync.ts';
import type { AppDeps } from '../env.ts';
import type { Api, RouteModule } from '../route.ts';
import { byId, type Ctx, UUID_RE } from './helpers.ts';

const R = byId(addressBooksRoutes);

const NAME_MAX = 100;
const SUGGEST_MAX = 50;

const notFound = (c: Ctx) => c.json({ error: 'Not found' }, 404);
const bad = (c: Ctx, error: string, code?: string) => c.json({ error, ...(code ? { code } : {}) }, 400);

/** `503 { code: "carddav_read_only" }` while address book writes are off; null otherwise. */
function writesOff(c: Ctx) {
  if (!carddavReadOnly()) return null;
  return c.json(
    { error: CARDDAV_READ_ONLY_TEXT, code: CARDDAV_READ_ONLY_CODE as typeof CARDDAV_READ_ONLY_CODE },
    503,
  );
}

/** The answer to a failed CardDAV write. */
function writeFailed(c: Ctx, err: unknown) {
  if (err instanceof CarddavConflictError) {
    return c.json(
      { error: 'This contact changed on the server: sync the address book and try again', code: 'conflict' },
      409,
    );
  }
  if ((err as { code?: unknown })?.code === CARDDAV_READ_ONLY_CODE) {
    return c.json(
      { error: CARDDAV_READ_ONLY_TEXT, code: CARDDAV_READ_ONLY_CODE as typeof CARDDAV_READ_ONLY_CODE },
      503,
    );
  }
  if (err instanceof CarddavError) return c.json({ error: err.message }, 502);
  throw err;
}

/** The sync machinery and the background runs of one app. */
class AddressBookRuntime {
  readonly sync: AddressBookSync;
  readonly #background = new Set<Promise<unknown>>();
  constructor(deps: AppDeps) {
    this.sync = new AddressBookSync({
      db: deps.db,
      client: remoteDavClients(deps).carddav,
      encryptionKey: deps.calendar.encryptionKey,
      allowPrivateHosts: () => deps.calendar.allowPrivateHosts(),
      log: deps.log,
    });
  }
  background(work: Promise<unknown>): void {
    const tracked = work.catch(() => {});
    this.#background.add(tracked);
    void tracked.finally(() => this.#background.delete(tracked));
  }
  async idle(): Promise<void> {
    while (this.#background.size) await Promise.all([...this.#background]);
  }
}

const runtimes = new WeakMap<AppDeps, AddressBookRuntime>();

export function addressBookRuntime(deps: AppDeps): AddressBookRuntime {
  let rt = runtimes.get(deps);
  if (!rt) {
    rt = new AddressBookRuntime(deps);
    runtimes.set(deps, rt);
  }
  return rt;
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function matches(s: CardSummary, q: string): boolean {
  const hay = [
    s.formattedName,
    s.organization ?? '',
    ...s.emails.map((e) => e.value),
    ...s.phones.map((p) => p.value),
  ];
  return hay.some((h) => fold(h).includes(q));
}

// A Contact with what suggestRecipients reads, from a stored summary.
function contactOf(s: CardSummary): Contact {
  return {
    ...emptyContact(s.uid ?? ''),
    uid: s.uid,
    formattedName: s.formattedName,
    name: s.name,
    emails: s.emails,
    organization: s.organization ? { name: s.organization, units: [] } : null,
  };
}

export const registerAddressBookRoutes: RouteModule = (api: Api) => {
  const { deps } = api;
  const { db } = deps;
  const services = deps.calendar;
  const rt = addressBookRuntime(deps);
  const client = () => remoteDavClients(deps).carddav;

  const reloadAccount = async (userId: string, id: string) =>
    publicAccount(
      (await loadAccount(db, userId, id)) as NonNullable<Awaited<ReturnType<typeof loadAccount>>>,
    );

  // ── Accounts ──

  api.route(R['addressBooks.listAccounts'], async (c) => {
    return c.json((await listAccounts(db, c.get('userId'))).map(publicAccount), 200);
  });

  api.route(R['addressBooks.addAccount'], async (c, { body }) => {
    const userId = c.get('userId');
    const { serverUrl, username, password } = body;
    if (!serverUrl || !username || !password)
      return bad(c, 'Server URL, username, and password are required');
    const allowPrivate = await services.allowPrivateHosts();
    const urlErr = await serverUrlError(serverUrl, allowPrivate, services.transport.validateHost);
    if (urlErr) return bad(c, urlErr);
    // The server must answer as CardDAV with these credentials before anything is stored.
    try {
      const creds = bindCredentials(serverUrl, { username, password, allowPrivate });
      const { home } = await client().discover(serverUrl, creds);
      await client().listAddressBooks(home, creds);
    } catch (err) {
      return bad(c, (err as Error).message);
    }
    const id = await saveAccount(db, userId, {
      name: body.name?.trim().slice(0, NAME_MAX) || new URL(serverUrl).hostname,
      serverUrl,
      username,
      encryptedPassword: encrypt(password, services.encryptionKey) as string,
    });
    const account = await loadAccount(db, userId, id);
    if (account) rt.background(rt.sync.syncAccount(account));
    return c.json(await reloadAccount(userId, id), 200);
  });

  api.route(R['addressBooks.updateAccount'], async (c, { params, body }) => {
    const userId = c.get('userId');
    if (!UUID_RE.test(params.id) || !(await loadAccount(db, userId, params.id))) return notFound(c);
    const set: { name?: string; password?: string; last_error?: null } = {};
    if (body.name?.trim()) set.name = body.name.trim().slice(0, NAME_MAX);
    if (body.password) {
      set.password = encrypt(body.password, services.encryptionKey) as string;
      set.last_error = null;
    }
    if (Object.keys(set).length) {
      await tables(db)
        .updateTable('carddav_accounts')
        .set(set)
        .where('id', '=', params.id)
        .where('user_id', '=', userId)
        .execute();
    }
    return c.json(await reloadAccount(userId, params.id), 200);
  });

  api.route(R['addressBooks.syncAccount'], async (c, { params }) => {
    const userId = c.get('userId');
    const account = UUID_RE.test(params.id) ? await loadAccount(db, userId, params.id) : null;
    if (!account) return notFound(c);
    if (rt.sync.isSyncing(account.id)) return c.json({ error: 'A sync is already in progress' }, 409);
    const result = await rt.sync.syncAccount(account);
    return c.json(
      {
        ok: result.ok,
        ...(result.ok ? {} : { error: result.error }),
        account: await reloadAccount(userId, account.id),
      },
      200,
    );
  });

  api.route(R['addressBooks.removeAccount'], async (c, { params }) => {
    if (!UUID_RE.test(params.id)) return notFound(c);
    const res = await tables(db)
      .deleteFrom('carddav_accounts')
      .where('id', '=', params.id)
      .where('user_id', '=', c.get('userId'))
      .executeTakeFirst();
    if (!res.numDeletedRows) return notFound(c);
    return c.json({ ok: true as const }, 200);
  });

  // ── Books and cards ──

  api.route(R['addressBooks.list'], async (c) => {
    const rows = await listBooks(db, c.get('userId'));
    return c.json(
      rows.map((b) => ({
        id: b.id,
        accountId: b.account_id,
        accountName: b.account_name,
        name: b.name,
        description: b.description,
        readOnly: b.read_only,
        contactCount: Number(b.contact_count ?? 0),
      })),
      200,
    );
  });

  api.route(R['addressBooks.listContacts'], async (c, { params, query }) => {
    const userId = c.get('userId');
    if (!UUID_RE.test(params.id) || !(await loadBook(db, userId, params.id))) return notFound(c);
    const rows = await tables(db)
      .selectFrom('carddav_cards')
      .select(['id', 'book_id', 'user_id', 'href', 'href_key', 'etag', 'summary'])
      .where('book_id', '=', params.id)
      .where('user_id', '=', userId)
      .execute();
    const q = fold(query.q?.trim().slice(0, 200) ?? '');
    const contacts = rows
      .filter((r) => !r.summary.invalid && (!q || matches(r.summary, q)))
      .map((r) => publicCard({ ...r, vcard: '' }))
      .sort(
        (a, b) =>
          (a.formattedName || a.emails[0]?.value || '').localeCompare(
            b.formattedName || b.emails[0]?.value || '',
          ) || a.id.localeCompare(b.id),
      );
    return c.json({ contacts }, 200);
  });

  api.route(R['addressBooks.getContact'], async (c, { params }) => {
    const card = UUID_RE.test(params.id) ? await loadCard(db, c.get('userId'), params.id) : null;
    if (!card || card.summary.invalid) return notFound(c);
    return c.json({ ...publicCard(card), photo: photoDataUri(card.vcard) }, 200);
  });

  api.route(R['addressBooks.createContact'], async (c, { params, body }) => {
    const userId = c.get('userId');
    const book = UUID_RE.test(params.id) ? await loadBook(db, userId, params.id) : null;
    if (!book) return notFound(c);
    const off = writesOff(c);
    if (off) return off;
    if (book.read_only) return bad(c, 'This address book is read-only', 'read_only_book');
    const contact = applyInput(emptyContact(randomUUID()), body as ContactInput);
    if (!hasContent(contact))
      return bad(c, 'Give a name, an organization, an email address or a phone number');
    const account = await loadAccount(db, userId, book.account_id);
    if (!account) return notFound(c);
    const vcard = serializeVCard(contact);
    try {
      const creds = await rt.sync.credentials(account);
      const saved = await client().createCard(book.url, vcard, creds, { uid: contact.uid ?? undefined });
      const row = await upsertCard(db, { bookId: book.id, userId, href: saved.url, etag: saved.etag, vcard });
      return c.json(publicCard(row), 201);
    } catch (err) {
      return writeFailed(c, err);
    }
  });

  api.route(R['addressBooks.updateContact'], async (c, { params, body }) => {
    const userId = c.get('userId');
    const card = UUID_RE.test(params.id) ? await loadCard(db, userId, params.id) : null;
    if (!card || card.summary.invalid) return notFound(c);
    const off = writesOff(c);
    if (off) return off;
    if (card.book.read_only) return bad(c, 'This address book is read-only', 'read_only_book');
    // The client edits the version it read; a newer one here (a sync ran since) is its conflict to settle.
    if (body.etag !== card.etag || !card.etag) {
      return c.json(
        {
          error: 'This contact changed on the server: sync the address book and try again',
          code: 'conflict',
        },
        409,
      );
    }
    const contact = applyInput(parseVCard(card.vcard), body as ContactInput);
    if (!hasContent(contact))
      return bad(c, 'Give a name, an organization, an email address or a phone number');
    const account = await loadAccount(db, userId, card.book.account_id);
    if (!account) return notFound(c);
    const vcard = serializeVCard(contact);
    try {
      const creds = await rt.sync.credentials(account);
      const saved = await client().updateCard(card.href, vcard, card.etag, creds);
      const row = await upsertCard(db, {
        bookId: card.book_id,
        userId,
        href: card.href,
        etag: saved.etag,
        vcard,
      });
      return c.json(publicCard(row), 200);
    } catch (err) {
      if (err instanceof CarddavError && err.notFound && !(err instanceof CarddavConflictError))
        return notFound(c);
      return writeFailed(c, err);
    }
  });

  api.route(R['addressBooks.deleteContact'], async (c, { params, query }) => {
    const userId = c.get('userId');
    const card = UUID_RE.test(params.id) ? await loadCard(db, userId, params.id) : null;
    if (!card) return notFound(c);
    const off = writesOff(c);
    if (off) return off;
    if (card.book.read_only) return bad(c, 'This address book is read-only', 'read_only_book');
    if (query.etag !== (card.etag ?? '') || !card.etag) {
      return c.json(
        {
          error: 'This contact changed on the server: sync the address book and try again',
          code: 'conflict',
        },
        409,
      );
    }
    const account = await loadAccount(db, userId, card.book.account_id);
    if (!account) return notFound(c);
    try {
      const creds = await rt.sync.credentials(account);
      await client().deleteCard(card.href, card.etag, creds);
    } catch (err) {
      // Already gone on the server: the local row goes too.
      if (!(err instanceof CarddavError && err.notFound && !(err instanceof CarddavConflictError))) {
        return writeFailed(c, err);
      }
    }
    await tables(db)
      .deleteFrom('carddav_cards')
      .where('id', '=', card.id)
      .where('user_id', '=', userId)
      .execute();
    return c.json({ ok: true as const }, 200);
  });

  api.route(R['addressBooks.suggest'], async (c, { query }) => {
    const q = query.q?.trim().slice(0, 200) ?? '';
    if (!q) return c.json({ suggestions: [] }, 200);
    const n = Number.parseInt(query.limit ?? '', 10);
    const limit = Number.isFinite(n) && n > 0 ? Math.min(n, SUGGEST_MAX) : 10;
    const exclude = (
      Array.isArray(query.exclude) ? query.exclude : query.exclude ? [query.exclude] : []
    ).slice(0, 500);
    const rows = await tables(db)
      .selectFrom('carddav_cards')
      .select('summary')
      .where('user_id', '=', c.get('userId'))
      .where(sql<boolean>`jsonb_array_length(summary->'emails') > 0`)
      .execute();
    const contacts = rows.filter((r) => !r.summary.invalid).map((r) => contactOf(r.summary));
    return c.json({ suggestions: suggestRecipients(contacts, q, { limit, exclude }) }, 200);
  });
};
