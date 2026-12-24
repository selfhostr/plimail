// The CardDAV server under `/carddav` and `/.well-known/carddav` (specs/api/contacts.md, contract:
// packages/contract/src/dav.ts). WebDAV verbs and XML do not fit `api.route`, so it is mounted on Hono
// directly, with its own auth (HTTP Basic) and its own checks.
import { parseVCard } from '@plimail/calendar';
import { VCardText } from '@plimail/contract';
import type { Database } from '@plimail/core';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { bumpSyncToken, isUniqueViolation, md5, UUID_RE } from '../contacts/store.ts';
import type { AppEnv } from '../env.ts';
import { runForUser } from '../guards.ts';
import { authenticate } from './auth.ts';
import {
  hrefProp,
  multistatus,
  notFoundResponse,
  response,
  syncMultistatus,
  tooLargeResponse,
  validSyncTokenError,
  xmlEscape,
  xmlUnescape,
} from './xml.ts';

/** A vCard with a large photo stays well under this; the same bound the old nginx put in front. */
export const CARDDAV_BODY_LIMIT_BYTES = 50 * 1024 * 1024;
/** A REPORT only names cards: this is tens of thousands of them. */
export const CARDDAV_REPORT_LIMIT_BYTES = 4 * 1024 * 1024;
/** The most card text one multiget answers, in characters; the cards after that are 507 (RFC 4918 11.5). */
export const CARDDAV_MULTIGET_MAX_CHARS = 100_000_000;

type DavEnv = { Variables: AppEnv['Variables'] & { davUserId: string } };
type DavContext = Context<DavEnv>;

const xml = (c: DavContext, status: 207, body: string) =>
  c.body(body, status, { 'Content-Type': 'application/xml; charset=utf-8' });

/** The request body as text; null (after a 413 was prepared by the caller) when over the limit. */
async function readBody(c: DavContext, limit = CARDDAV_BODY_LIMIT_BYTES): Promise<string | null> {
  const declared = Number(c.req.header('content-length'));
  if (declared > limit) return null;
  const stream = c.req.raw.body;
  if (!stream) return '';
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.length;
    if (received > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

type Book = { id: string; name: string; sync_token: string };

async function ownedBook(db: Database, userId: string, bookId: string): Promise<Book | null> {
  if (!UUID_RE.test(bookId)) return null;
  const row = await db
    .selectFrom('address_books')
    .select(['id', 'name', 'sync_token'])
    .where('id', '=', bookId)
    .where('user_id', '=', userId)
    .executeTakeFirst();
  return row ?? null;
}

/** True when a unique violation is the (book, uid) key, not the book's primary email. */
const uidConflict = (err: unknown): boolean =>
  String((err as { constraint?: unknown }).constraint ?? '').includes('uid');

const uidOf = (filename: string): string => filename.replace(/\.vcf$/i, '');
const cardHref = (bookPath: string, uid: string): string => `${bookPath}${encodeURIComponent(uid)}.vcf`;
const etagProp = (etag: string): string => `<D:getetag>"${xmlEscape(etag)}"</D:getetag>`;
const TYPE_PROP = '<D:getcontenttype>text/vcard;charset=utf-8</D:getcontenttype>';

/**
 * The entity tags of an `If-Match` or `If-None-Match` header: null when absent, `'*'` for any, else the
 * unquoted tags (a weak `W/` prefix is dropped: the stored etag is an md5 of the exact body).
 */
export function etagList(header: string | undefined): string[] | '*' | null {
  if (header === undefined) return null;
  if (header.trim() === '*') return '*';
  return header
    .split(',')
    .map((t) =>
      t
        .trim()
        .replace(/^W\//, '')
        .replace(/^"(.*)"$/, '$1'),
    )
    .filter(Boolean);
}

/**
 * The texts of the elements `name` of a body, whatever their prefix, in one pass: each search goes on from
 * where the one before ended, and an element left open ends the reading.
 */
function* elementTexts(body: string, name: string): Generator<string> {
  const open = new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^<>]*)?>`, 'g');
  const close = new RegExp(`</(?:[\\w-]+:)?${name}\\s*>`, 'g');
  for (let start = open.exec(body); start; start = open.exec(body)) {
    close.lastIndex = open.lastIndex;
    const end = close.exec(body);
    if (!end) return;
    yield xmlUnescape(body.slice(open.lastIndex, end.index)).trim();
    open.lastIndex = close.lastIndex;
  }
}

/** The text of the `sync-token` element of a sync-collection body; '' for an initial sync. */
export function sentSyncToken(body: string): string {
  for (const token of elementTexts(body, 'sync-token')) return token;
  return '';
}

/** The `href` elements of an addressbook-multiget body, as sent, each one once. */
export function multigetHrefs(body: string): string[] {
  const out = new Set<string>();
  for (const href of elementTexts(body, 'href')) if (href) out.add(href);
  return [...out];
}

/** The card uid an href names (absolute URL or path, percent-encoded); null when it is not a .vcf member. */
function uidOfHref(href: string): string | null {
  let path = href;
  try {
    path = new URL(href, 'http://x').pathname;
  } catch {
    return null;
  }
  const last = path.split('/').pop() ?? '';
  if (!/\.vcf$/i.test(last)) return null;
  try {
    return uidOf(decodeURIComponent(last));
  } catch {
    return null;
  }
}

export function mountDav(app: Hono<AppEnv>): void {
  const dav = new Hono<DavEnv>();
  const deps = (c: DavContext) => (c as unknown as Context<AppEnv>).get('deps');

  // Any method, PROPFIND probes included, without credentials.
  dav.all('/.well-known/carddav', (c) => c.body(null, 308, { Location: '/carddav/' }));

  dav.use('/carddav/*', async (c, next) => {
    const out = await authenticate(c as unknown as Context<AppEnv>);
    if (typeof out !== 'string') return out;
    c.set('davUserId', out);
    await runForUser(c as unknown as Context<AppEnv>, out, next);
  });

  dav.on('OPTIONS', '/carddav/*', (c) =>
    c.body(null, 200, { Allow: 'OPTIONS, GET, PUT, DELETE, PROPFIND, REPORT', DAV: '1, 2, 3, addressbook' }),
  );

  // Collections answer with and without their trailing slash, as Express (not strict) did.
  dav.on('PROPFIND', ['/carddav/', '/carddav'], (c) => {
    const principal = `/carddav/${c.get('davUserId')}/`;
    return xml(
      c,
      207,
      multistatus([
        response('/carddav/', [
          '<D:resourcetype><D:collection/></D:resourcetype>',
          hrefProp('D:current-user-principal', principal),
        ]),
      ]),
    );
  });

  dav.on('PROPFIND', ['/carddav/:userId/', '/carddav/:userId'], async (c) => {
    const userId = c.get('davUserId');
    if (c.req.param('userId') !== userId) return c.body(null, 403);
    const principal = `/carddav/${userId}/`;
    const first = await deps(c)
      .db.selectFrom('address_books')
      .select('id')
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .limit(1)
      .executeTakeFirst();
    const home = first ? `/carddav/${userId}/${first.id}/` : principal;
    return xml(
      c,
      207,
      multistatus([
        response(principal, [
          '<D:resourcetype><D:principal/><D:collection/></D:resourcetype>',
          `<D:displayname>${xmlEscape(userId)}</D:displayname>`,
          hrefProp('D:principal-URL', principal),
          hrefProp('C:addressbook-home-set', home),
          hrefProp('D:current-user-principal', principal),
        ]),
      ]),
    );
  });

  dav.on('PROPFIND', ['/carddav/:userId/:bookId/', '/carddav/:userId/:bookId'], async (c) => {
    const userId = c.get('davUserId');
    if (c.req.param('userId') !== userId) return c.body(null, 403);
    const { db } = deps(c);
    const book = await ownedBook(db, userId, c.req.param('bookId'));
    if (!book) return c.body(null, 404);
    const bookPath = `/carddav/${userId}/${book.id}/`;
    const responses = [
      response(bookPath, [
        '<D:resourcetype><D:collection/><C:addressbook/></D:resourcetype>',
        `<D:displayname>${xmlEscape(book.name)}</D:displayname>`,
        `<D:sync-token>${xmlEscape(book.sync_token)}</D:sync-token>`,
        `<CS:getctag>${xmlEscape(book.sync_token)}</CS:getctag>`,
      ]),
    ];
    const depth = c.req.header('depth') ?? '0';
    if (depth !== '0') {
      const cards = await db
        .selectFrom('contacts')
        .select(['uid', 'etag'])
        .where('address_book_id', '=', book.id)
        .execute();
      for (const card of cards) {
        responses.push(
          response(cardHref(bookPath, card.uid), ['<D:resourcetype/>', etagProp(card.etag), TYPE_PROP]),
        );
      }
    }
    return xml(c, 207, multistatus(responses));
  });

  // addressbook-query filters are ignored (every card comes back). sync-collection (RFC 6578) keeps no
  // change history: an empty token is an initial sync (every card), the current token is "nothing changed",
  // and any other token fails the DAV:valid-sync-token precondition, so the client syncs again from scratch
  // and drops the cards it no longer sees. The book (and its token) is read before the cards, and every
  // writer bumps the token in the same transaction as the change: a token handed out never covers a change
  // the cards read missed (at worst the client gets newer cards and one extra full sync).
  dav.on('REPORT', ['/carddav/:userId/:bookId/', '/carddav/:userId/:bookId'], async (c) => {
    const userId = c.get('davUserId');
    if (c.req.param('userId') !== userId) return c.body(null, 403);
    const { db } = deps(c);
    const book = await ownedBook(db, userId, c.req.param('bookId'));
    if (!book) return c.body(null, 404);
    const body = await readBody(c, CARDDAV_REPORT_LIMIT_BYTES);
    if (body === null) return c.body(null, 413);
    const bookPath = `/carddav/${userId}/${book.id}/`;
    const isSync = body.includes('sync-collection');
    if (isSync) {
      const sent = sentSyncToken(body);
      if (sent && sent !== book.sync_token) {
        return c.body(validSyncTokenError(), 403, { 'Content-Type': 'application/xml; charset=utf-8' });
      }
      if (sent) return xml(c, 207, syncMultistatus([], book.sync_token));
    }
    const asked = !isSync && body.includes('addressbook-multiget') ? multigetHrefs(body) : null;
    const askedUids = asked
      ? [...new Set(asked.map(uidOfHref).filter((u): u is string => u !== null))]
      : null;
    const cards =
      askedUids && askedUids.length === 0
        ? []
        : await db
            .selectFrom('contacts')
            .select(['uid', 'vcard', 'etag'])
            .where('address_book_id', '=', book.id)
            .$if(askedUids !== null, (q) => q.where('uid', 'in', askedUids ?? []))
            .execute();
    const cardResponse = (href: string, card: { vcard: string | null; etag: string }) =>
      response(href, [
        '<D:resourcetype/>',
        etagProp(card.etag),
        TYPE_PROP,
        `<C:address-data>${xmlEscape(card.vcard ?? '')}</C:address-data>`,
      ]);
    let responses: string[];
    if (asked) {
      // A multiget answers each href it was sent, as sent: 404 for a card that is gone (or never was). One card
      // may be named by many spellings of its href, and each gets a copy: the total is bounded.
      let chars = 0;
      const byUid = new Map(cards.map((card) => [card.uid, card]));
      responses = asked.map((href) => {
        const uid = uidOfHref(href);
        const card = uid === null ? undefined : byUid.get(uid);
        if (!card) return notFoundResponse(href);
        if (chars > CARDDAV_MULTIGET_MAX_CHARS) return tooLargeResponse(href);
        const answer = cardResponse(href, card);
        chars += answer.length;
        return answer;
      });
    } else {
      responses = cards.map((card) => cardResponse(cardHref(bookPath, card.uid), card));
    }
    return xml(c, 207, isSync ? syncMultistatus(responses, book.sync_token) : multistatus(responses));
  });

  dav.on('GET', '/carddav/:userId/:bookId/:filename', async (c) => {
    const userId = c.get('davUserId');
    if (c.req.param('userId') !== userId) return c.body(null, 403);
    const book = await ownedBook(deps(c).db, userId, c.req.param('bookId'));
    if (!book) return c.body(null, 404);
    const card = await deps(c)
      .db.selectFrom('contacts')
      .select(['vcard', 'etag'])
      .where('address_book_id', '=', book.id)
      .where('uid', '=', uidOf(c.req.param('filename')))
      .executeTakeFirst();
    if (!card) return c.body(null, 404);
    return c.body(card.vcard ?? '', 200, {
      'Content-Type': 'text/vcard;charset=utf-8',
      ETag: `"${card.etag}"`,
    });
  });

  dav.on('PUT', '/carddav/:userId/:bookId/:filename', async (c) => {
    const userId = c.get('davUserId');
    if (c.req.param('userId') !== userId) return c.body(null, 403);
    const { db, log } = deps(c);
    const uid = uidOf(c.req.param('filename'));
    const body = await readBody(c);
    if (body === null) return c.body(null, 413);
    if (!body.trim() || !VCardText.safeParse(body).success) return c.body(null, 400);
    try {
      const book = await ownedBook(db, userId, c.req.param('bookId'));
      if (!book) return c.body(null, 404);
      const parsed = parseVCard(body);
      const etag = md5(body);
      // Groups are V1.1: the card is accepted and ignored. It never creates a contact.
      if (parsed.kind === 'group') return c.body(null, 201, { ETag: `"${etag}"` });

      const fields = {
        vcard: body,
        etag,
        display_name: parsed.displayName,
        first_name: parsed.firstName,
        last_name: parsed.lastName,
        primary_email: parsed.emails[0]?.value?.toLowerCase() || null,
        emails: JSON.stringify(parsed.emails),
        phones: JSON.stringify(parsed.phones),
        organization: parsed.organization,
        notes: parsed.notes,
        photo_data: parsed.photoData,
        is_auto: false,
      };
      // Conditional requests (RFC 9110 section 13): the row is locked, compared and written, and the token
      // bumped, in one transaction, so two clients with the same etag cannot both win. If-Match on a card
      // that does not exist fails (412): a stale client never brings back a card deleted elsewhere.
      const ifMatch = etagList(c.req.header('if-match'));
      const ifNoneMatch = etagList(c.req.header('if-none-match'));
      const status = await db.transaction().execute(async (trx) => {
        const existing = await trx
          .selectFrom('contacts')
          .select(['id', 'etag'])
          .where('address_book_id', '=', book.id)
          .where('uid', '=', uid)
          .forUpdate()
          .executeTakeFirst();
        if (existing) {
          if (ifNoneMatch === '*' || (Array.isArray(ifNoneMatch) && ifNoneMatch.includes(existing.etag)))
            return 412;
          if (Array.isArray(ifMatch) && !ifMatch.includes(existing.etag)) return 412;
          await trx
            .updateTable('contacts')
            .set({ ...fields, updated_at: new Date() })
            .where('id', '=', existing.id)
            .execute();
          await bumpSyncToken(trx, book.id);
          return 204;
        }
        if (ifMatch !== null) return 412;
        await trx
          .insertInto('contacts')
          .values({ ...fields, address_book_id: book.id, user_id: userId, uid })
          .execute();
        await bumpSyncToken(trx, book.id);
        return 201;
      });
      if (status === 412) return c.body(null, 412);
      return c.body(null, status, { ETag: `"${etag}"` });
    } catch (err) {
      // Two creates of the same uid at once: the loser of an If-None-Match: * create failed its condition.
      if (isUniqueViolation(err) && uidConflict(err) && c.req.header('if-none-match')?.trim() === '*') {
        return c.body(null, 412);
      }
      if (isUniqueViolation(err)) return c.body(null, 409);
      log.error({ err }, 'carddav put failed');
      return c.body(null, 500);
    }
  });

  dav.on('DELETE', '/carddav/:userId/:bookId/:filename', async (c) => {
    const userId = c.get('davUserId');
    if (c.req.param('userId') !== userId) return c.body(null, 403);
    const { db, log } = deps(c);
    try {
      const book = await ownedBook(db, userId, c.req.param('bookId'));
      if (!book) return c.body(null, 404);
      // A card that is gone is 404 whatever the conditions (RFC 9110 section 13.2.1); else If-Match must
      // name its current etag, checked under the row lock with the delete and the token bump.
      const ifMatch = etagList(c.req.header('if-match'));
      const uid = uidOf(c.req.param('filename'));
      const status = await db.transaction().execute(async (trx) => {
        const row = await trx
          .selectFrom('contacts')
          .select(['id', 'etag'])
          .where('address_book_id', '=', book.id)
          .where('uid', '=', uid)
          .forUpdate()
          .executeTakeFirst();
        if (!row) return 404;
        if (Array.isArray(ifMatch) && !ifMatch.includes(row.etag)) return 412;
        await trx.deleteFrom('contacts').where('id', '=', row.id).execute();
        await bumpSyncToken(trx, book.id);
        return 204;
      });
      return c.body(null, status);
    } catch (err) {
      log.error({ err }, 'carddav delete failed');
      return c.body(null, 500);
    }
  });

  app.route('/', dav as unknown as Hono<AppEnv>);
}
