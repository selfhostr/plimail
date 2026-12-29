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
import { decrypt, encrypt } from '@plimail/core';
import { sql } from 'kysely';
import { remoteDavClients } from '../addressBooks/clients.ts';
import {
  applyInput,
  type ContactInput,
  ContactInputError,
  hasContent,
  photoDataUri,
  readDetails,
} from '../addressBooks/contact.ts';
import { davRoute } from '../addressBooks/davSlots.ts';
import { CARDDAV_READ_ONLY_CODE, CARDDAV_READ_ONLY_TEXT, carddavReadOnly } from '../addressBooks/readOnly.ts';
import { serverUrlError } from '../addressBooks/serverUrl.ts';
import {
  type CardRow,
  type CardSummary,
  findCreatedCard,
  fold,
  listAccounts,
  listBooks,
  loadAccount,
  loadBook,
  loadCard,
  publicAccount,
  publicBook,
  publicCard,
  saveAccount,
  tables,
  upsertCard,
} from '../addressBooks/store.ts';
import { AddressBookSync } from '../addressBooks/sync.ts';
import { exportBook, importCards } from '../addressBooks/vcf.ts';
import { findOwnedMailAccount, type OwnedMailAccount } from '../calendar/store.ts';
import {
  contentOf,
  createKeyOf,
  createOnce,
  createRefusal,
  forgetCreated,
  saidNo,
  uidOf,
} from '../create/keys.ts';
import { mailPasswordGate } from '../davDiscovery/mailPassword.ts';
import type { AppDeps } from '../env.ts';
import { unreachableAnswer } from '../remoteDavErrors.ts';
import type { Api, RouteModule } from '../route.ts';
import { DAV_TESTS_PER_MINUTE } from './calendar.ts';
import { byId, type Ctx, UUID_RE } from './helpers.ts';

const R = byId(addressBooksRoutes);

const NAME_MAX = 100;
const SUGGEST_MAX = 50;
/** Cards a list answers at most, by name (the front shows `truncated`). */
export const CONTACTS_MAX = 5000;
/** Cards with an address `suggest` ranks at most, after the SQL filter. */
const SUGGEST_CANDIDATES = 500;
/** Syncs a user may start per minute (each one asks the CardDAV server for every book). */
const SYNCS_PER_MINUTE = 10;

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

/**
 * Whether `err` is the transport's CARDDAV_READ_ONLY refusal, as thrown or wrapped by the CardDAV client
 * (which keeps it as the cause): a write the guard stopped, not a server failure.
 */
export function isCarddavReadOnly(err: unknown): boolean {
  for (let e = err, depth = 0; e && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    if ((e as { code?: unknown }).code === CARDDAV_READ_ONLY_CODE) return true;
  }
  return false;
}

/** The answer to a failed CardDAV write. */
function writeFailed(c: Ctx, err: unknown) {
  if (err instanceof CarddavConflictError) {
    return c.json(
      { error: 'This contact changed on the server: sync the address book and try again', code: 'conflict' },
      409,
    );
  }
  if (isCarddavReadOnly(err)) {
    return c.json(
      { error: CARDDAV_READ_ONLY_TEXT, code: CARDDAV_READ_ONLY_CODE as typeof CARDDAV_READ_ONLY_CODE },
      503,
    );
  }
  if (err instanceof CarddavError) return c.json({ error: err.message }, 502);
  throw err;
}

/** The detail of a card: the list fields, the photo as a data URI, addresses, birthday and note. */
const detailOf = (card: CardRow) => ({
  ...publicCard(card),
  photo: photoDataUri(card.vcard),
  ...readDetails(card.vcard),
});

/** The card with the write applied, or the 400 answer of a refused field. */
function applied(c: Ctx, contact: Contact, body: ContactInput): Contact | Response {
  try {
    return applyInput(contact, body);
  } catch (err) {
    if (err instanceof ContactInputError) return bad(c, err.message);
    throw err;
  }
}

/** Imports a user may start per minute (each one may write up to IMPORT_MAX_CARDS cards). */
const IMPORTS_PER_MINUTE = 5;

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

/** The search text typed, folded like `CardSummary.search`, without control characters. */
const searchText = (q: string | undefined): string =>
  fold(
    (q ?? '')
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
      .replace(/[\x00-\x1f\x7f]+/g, ' ')
      .trim()
      .slice(0, 200),
  );

/** `summary.search` holds `needle` (no LIKE pattern: `%` and `_` are plain characters here). */
const searchHas = (needle: string) =>
  sql<boolean>`position(${needle} in coalesce(summary->>'search', '')) > 0`;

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
  // The routes that ask the CardDAV server: at most DAV_PER_USER at once per user (with the task routes).
  const davRouted = davRoute(api);

  const reloadAccount = async (userId: string, id: string) =>
    publicAccount(
      (await loadAccount(db, userId, id)) as NonNullable<Awaited<ReturnType<typeof loadAccount>>>,
    );

  // ── Accounts ──

  api.route(R['addressBooks.listAccounts'], async (c) => {
    return c.json((await listAccounts(db, c.get('userId'))).map(publicAccount), 200);
  });

  davRouted(R['addressBooks.addAccount'], async (c, { body }) => {
    const userId = c.get('userId');
    const { serverUrl, mailAccountId } = body;
    let { username, password } = body;
    let fromMail: OwnedMailAccount | null = null;
    if (mailAccountId != null) {
      // The mail account's stored password stands in for a typed one; it never leaves the server.
      if (password != null) return bad(c, 'Send either a password or a mail account, not both');
      fromMail = await findOwnedMailAccount(db, userId, mailAccountId);
      if (!fromMail) return notFound(c);
      const stored =
        fromMail.oauth_provider || !fromMail.auth_pass
          ? null
          : decrypt(fromMail.auth_pass, services.encryptionKey, deps.log);
      if (!stored) return bad(c, 'This mail account has no password to connect with');
      password = stored;
      if (username == null || username === '') username = fromMail.auth_user ?? undefined;
    }
    if (!serverUrl || !username || !password)
      return bad(c, 'Server URL, username, and password are required');
    // Each new account is checked against the server and then synced: it counts as a sync.
    const rate = deps.mailAccounts.rateLimiter.consume(`carddav-sync:${userId}`, SYNCS_PER_MINUTE, 60_000);
    if (rate.limited) {
      c.header('Retry-After', String(Math.ceil(rate.resetMs / 1000)));
      return c.json({ error: 'Too many syncs, try again in a minute' }, 429);
    }
    const allowPrivate = await services.allowPrivateHosts();
    const urlErr = await serverUrlError(serverUrl, allowPrivate, services.transport.validateHost);
    if (urlErr) return bad(c, urlErr);
    if (fromMail && mailAccountId != null) {
      const { refusal } = await mailPasswordGate(deps, { userId, mailAccountId }, fromMail, serverUrl, {
        allowPrivate,
        storedPassword: password,
        confirmPassword: body.confirmPassword,
      });
      if (refusal) return c.json(refusal.body, refusal.status);
    }
    // The server must answer as CardDAV with these credentials before anything is stored.
    try {
      const creds = bindCredentials(serverUrl, { username, password, allowPrivate });
      const { home } = await client().discover(serverUrl, creds);
      await client().listAddressBooks(home, creds);
    } catch (err) {
      if (err instanceof CarddavError) {
        const unreachable = unreachableAnswer(err.message);
        if (!unreachable) return bad(c, err.message);
        deps.log.warn({ err }, 'address books: account check could not reach the server');
        return bad(c, unreachable);
      }
      deps.log.warn({ err }, 'address books: account check failed');
      return bad(c, 'Could not check the CardDAV server');
    }
    const id = await saveAccount(db, userId, {
      name: body.name?.trim().slice(0, NAME_MAX) || new URL(serverUrl).hostname,
      serverUrl,
      username,
      encryptedPassword: encrypt(password, services.encryptionKey) as string,
    });
    const account = await loadAccount(db, userId, id);
    // Its books and contacts are there once this ends: the user's open windows read them then.
    if (account) {
      rt.background(
        rt.sync
          .syncAccount(account)
          .finally(() => deps.hub.send(userId, { type: 'accounts_changed', kind: 'contacts' })),
      );
    }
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

  davRouted(R['addressBooks.syncAccount'], async (c, { params }) => {
    const userId = c.get('userId');
    const account = UUID_RE.test(params.id) ? await loadAccount(db, userId, params.id) : null;
    if (!account) return notFound(c);
    if (rt.sync.isSyncing(account.id)) return c.json({ error: 'A sync is already in progress' }, 409);
    const rate = deps.mailAccounts.rateLimiter.consume(`carddav-sync:${userId}`, SYNCS_PER_MINUTE, 60_000);
    if (rate.limited) {
      c.header('Retry-After', String(Math.ceil(rate.resetMs / 1000)));
      return c.json({ error: 'Too many syncs, try again in a minute' }, 429);
    }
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

  davRouted(R['addressBooks.testAccount'], async (c, { params, body }) => {
    const userId = c.get('userId');
    const account = UUID_RE.test(params.id) ? await loadAccount(db, userId, params.id) : null;
    if (!account) return notFound(c);
    const rate = deps.mailAccounts.rateLimiter.consume(`dav-test:${userId}`, DAV_TESTS_PER_MINUTE, 60_000);
    if (rate.limited) {
      c.header('Retry-After', String(Math.ceil(rate.resetMs / 1000)));
      return c.json({ error: 'Too many connection tests, try again in a minute' }, 429);
    }
    try {
      // The server of the saved account only: the stored password goes nowhere new.
      const creds = body.password
        ? bindCredentials(account.server_url, {
            username: account.username,
            password: body.password,
            allowPrivate: await services.allowPrivateHosts(),
          })
        : await rt.sync.credentials(account);
      const { home } = await client().discover(account.server_url, creds);
      await client().listAddressBooks(home, creds);
      return c.json({ ok: true }, 200);
    } catch (err) {
      if (!(err instanceof CarddavError)) {
        deps.log.warn({ err }, 'address books: account test failed');
        return c.json({ ok: false, error: 'Could not check the CardDAV server' }, 200);
      }
      return c.json({ ok: false, error: unreachableAnswer(err.message) ?? err.message }, 200);
    }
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
    return c.json(rows.map(publicBook), 200);
  });

  api.route(R['addressBooks.listContacts'], async (c, { params, query }) => {
    const userId = c.get('userId');
    if (!UUID_RE.test(params.id) || !(await loadBook(db, userId, params.id))) return notFound(c);
    const q = searchText(query.q);
    let select = tables(db)
      .selectFrom('carddav_cards')
      .select(['id', 'book_id', 'user_id', 'href', 'href_key', 'etag', 'summary'])
      .where('book_id', '=', params.id)
      .where('user_id', '=', userId)
      .where(sql<boolean>`NOT (summary ? 'invalid')`);
    if (q) select = select.where(searchHas(q));
    const rows = await select
      .orderBy(sql`lower(summary->>'formattedName')`)
      .orderBy('id')
      .limit(CONTACTS_MAX + 1)
      .execute();
    const truncated = rows.length > CONTACTS_MAX;
    const contacts = rows
      .slice(0, CONTACTS_MAX)
      .map((r) => publicCard({ ...r, vcard: '' }))
      .sort(
        (a, b) =>
          (a.formattedName || a.emails[0]?.value || '').localeCompare(
            b.formattedName || b.emails[0]?.value || '',
          ) || a.id.localeCompare(b.id),
      );
    return c.json({ contacts, truncated }, 200);
  });

  api.route(R['addressBooks.getContact'], async (c, { params }) => {
    const card = UUID_RE.test(params.id) ? await loadCard(db, c.get('userId'), params.id) : null;
    if (!card || card.summary.invalid) return notFound(c);
    return c.json(detailOf(card), 200);
  });

  /** The card `uid` on the server of the book `place`: at its address, else wherever the server put it. */
  async function lookForCard(userId: string, uid: string, place: string | null): Promise<string | null> {
    const book = place ? await loadBook(db, userId, place) : null;
    const account = book ? await loadAccount(db, userId, book.account_id) : null;
    if (!book || !account) return null;
    const there = await client().getCreated(book.url, uid, await rt.sync.credentials(account));
    if (there) {
      const { url: href, etag, vcard } = there;
      return (await upsertCard(db, { bookId: book.id, userId, href, etag, vcard })).id;
    }
    // A run in progress may have read the server before the card was there.
    if (rt.sync.isSyncing(account.id)) await rt.sync.syncAccount(account);
    const synced = await rt.sync.syncAccount(account);
    const found = await findCreatedCard(db, userId, uid, null);
    // A book that was not read does not say that the card is missing.
    if (!found && !synced.ok && (synced.unread === 'all' || synced.unread.includes(book.id))) {
      throw new CarddavError(synced.error);
    }
    return found;
  }

  davRouted(R['addressBooks.createContact'], async (c, { params, body }) => {
    const userId = c.get('userId');
    const book = UUID_RE.test(params.id) ? await loadBook(db, userId, params.id) : null;
    if (!book) return notFound(c);
    const off = writesOff(c);
    if (off) return off;
    if (book.read_only) return bad(c, 'This address book is read-only', 'read_only_book');
    const key = createKeyOf(c);
    if (key instanceof Response) return key;
    const { encryptionKey } = deps.config;
    const uid = key ? uidOf(encryptionKey, userId, key) : randomUUID();
    const contact = applied(c, emptyContact(uid), body as ContactInput);
    if (contact instanceof Response) return contact;
    if (!hasContent(contact))
      return bad(c, 'Give a name, an organization, an email address or a phone number');
    const account = await loadAccount(db, userId, book.account_id);
    if (!account) return notFound(c);
    const create = async () => {
      const vcard = serializeVCard(contact);
      const creds = await rt.sync.credentials(account);
      const saved = await client().createCard(book.url, vcard, creds, { uid });
      return upsertCard(db, { bookId: book.id, userId, href: saved.url, etag: saved.etag, vcard });
    };
    try {
      if (!key) return c.json(detailOf(await create()), 201);
      const made = await createOnce(
        db,
        {
          userId,
          key,
          kind: 'card',
          uid,
          place: book.id,
          content: contentOf(encryptionKey, { book: book.id, ...body }),
        },
        {
          find: (u, id) => findCreatedCard(db, userId, u, id),
          look: (u, place) => lookForCard(userId, u, place),
          create: async () => (await create()).id,
          taken: (err) => err instanceof CarddavConflictError,
          refused: (err) => isCarddavReadOnly(err) || (err instanceof CarddavError && saidNo(err.status)),
        },
      );
      if (!made.made) return c.json(createRefusal(made), 409);
      const card = await loadCard(db, userId, made.id);
      return card
        ? c.json(detailOf(card), 201)
        : c.json(createRefusal({ made: false, code: 'create_gone' }), 409);
    } catch (err) {
      return writeFailed(c, err);
    }
  });

  davRouted(R['addressBooks.updateContact'], async (c, { params, body }) => {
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
    const contact = applied(c, parseVCard(card.vcard), body as ContactInput);
    if (contact instanceof Response) return contact;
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
      return c.json(detailOf(row), 200);
    } catch (err) {
      if (err instanceof CarddavError && err.notFound && !(err instanceof CarddavConflictError))
        return notFound(c);
      return writeFailed(c, err);
    }
  });

  davRouted(R['addressBooks.deleteContact'], async (c, { params, query }) => {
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
    await forgetCreated(db, userId, card.summary.uid);
    return c.json({ ok: true as const }, 200);
  });

  api.route(R['addressBooks.exportContacts'], async (c, { params }) => {
    const userId = c.get('userId');
    const book = UUID_RE.test(params.id) ? await loadBook(db, userId, params.id) : null;
    if (!book) return notFound(c);
    const { text, filename } = await exportBook(db, userId, book);
    return c.body(text, 200, {
      'Content-Type': 'text/vcard; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename.ascii}"; filename*=UTF-8''${encodeURIComponent(filename.utf8)}`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
  });

  const importing = new Set<string>();
  api.route(R['addressBooks.importContacts'], async (c, { params, body }) => {
    const userId = c.get('userId');
    const book = UUID_RE.test(params.id) ? await loadBook(db, userId, params.id) : null;
    if (!book) return notFound(c);
    const off = writesOff(c);
    if (off) return off;
    if (book.read_only) return bad(c, 'This address book is read-only', 'read_only_book');
    const account = await loadAccount(db, userId, book.account_id);
    if (!account) return notFound(c);
    if (importing.has(userId)) return c.json({ error: 'An import is already in progress' }, 409);
    const rate = deps.mailAccounts.rateLimiter.consume(
      `carddav-import:${userId}`,
      IMPORTS_PER_MINUTE,
      60_000,
    );
    if (rate.limited) {
      c.header('Retry-After', String(Math.ceil(rate.resetMs / 1000)));
      return c.json({ error: 'Too many imports, try again in a minute' }, 429);
    }
    importing.add(userId);
    try {
      let creds: Awaited<ReturnType<typeof rt.sync.credentials>>;
      try {
        creds = await rt.sync.credentials(account);
      } catch (err) {
        return writeFailed(c, err);
      }
      const result = await importCards({ db, client: client(), userId, book, creds }, body.vcf);
      if ('error' in result) return bad(c, result.error);
      if (result.imported === 0 && result.failed > 0 && result.lastError) {
        if (isCarddavReadOnly(result.lastError)) return writeFailed(c, result.lastError);
        return c.json({ error: (result.lastError as Error).message }, 502);
      }
      const { imported, skipped, failed } = result;
      return c.json({ imported, skipped, failed }, 200);
    } finally {
      importing.delete(userId);
    }
  });

  api.route(R['addressBooks.suggest'], async (c, { query }) => {
    const q =
      query.q
        // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
        ?.replace(/[\x00-\x1f\x7f]+/g, ' ')
        .trim()
        .slice(0, 200) ?? '';
    // The words suggestRecipients matches each appear in the folded text of a card it keeps.
    const words = searchText(q)
      .split(/[\s.,;:_+@()"'-]+/)
      .filter(Boolean)
      .slice(0, 10);
    if (!words.length) return c.json({ suggestions: [] }, 200);
    const n = Number.parseInt(query.limit ?? '', 10);
    const limit = Number.isFinite(n) && n > 0 ? Math.min(n, SUGGEST_MAX) : 10;
    const exclude = (
      Array.isArray(query.exclude) ? query.exclude : query.exclude ? [query.exclude] : []
    ).slice(0, 500);
    let select = tables(db)
      .selectFrom('carddav_cards')
      .select('summary')
      .where('user_id', '=', c.get('userId'))
      .where(sql<boolean>`NOT (summary ? 'invalid')`)
      .where(sql<boolean>`jsonb_array_length(summary->'emails') > 0`);
    for (const w of words) select = select.where(searchHas(w));
    const rows = await select.orderBy('id').limit(SUGGEST_CANDIDATES).execute();
    const contacts = rows.map((r) => contactOf(r.summary));
    return c.json({ suggestions: suggestRecipients(contacts, q, { limit, exclude }) }, 200);
  });
};
