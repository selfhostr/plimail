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
import { authenticate } from './auth.ts';
import { WindowLimiter } from './limiter.ts';
import { hrefProp, multistatus, response, syncMultistatus, xmlEscape } from './xml.ts';

/** A vCard with a large photo stays well under this; the same bound the old nginx put in front. */
export const CARDDAV_BODY_LIMIT_BYTES = 50 * 1024 * 1024;

type DavEnv = { Variables: AppEnv['Variables'] & { davUserId: string } };
type DavContext = Context<DavEnv>;

export type DavOptions = { now?: () => number };

const xml = (c: DavContext, status: 207, body: string) =>
  c.body(body, status, { 'Content-Type': 'application/xml; charset=utf-8' });

/** The request body as text; null (after a 413 was prepared by the caller) when over the limit. */
async function readBody(c: DavContext): Promise<string | null> {
  const declared = Number(c.req.header('content-length'));
  if (declared > CARDDAV_BODY_LIMIT_BYTES) return null;
  const stream = c.req.raw.body;
  if (!stream) return '';
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.length;
    if (received > CARDDAV_BODY_LIMIT_BYTES) {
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

const uidOf = (filename: string): string => filename.replace(/\.vcf$/i, '');
const cardHref = (bookPath: string, uid: string): string => `${bookPath}${encodeURIComponent(uid)}.vcf`;
const etagProp = (etag: string): string => `<D:getetag>"${xmlEscape(etag)}"</D:getetag>`;
const TYPE_PROP = '<D:getcontenttype>text/vcard;charset=utf-8</D:getcontenttype>';

export function mountDav(app: Hono<AppEnv>, opts: DavOptions = {}): void {
  const state = { ceiling: new WindowLimiter(opts.now), logins: new WindowLimiter(opts.now) };
  const dav = new Hono<DavEnv>();
  const deps = (c: DavContext) => (c as unknown as Context<AppEnv>).get('deps');

  // Any method, PROPFIND probes included, without credentials.
  dav.all('/.well-known/carddav', (c) => c.body(null, 308, { Location: '/carddav/' }));

  dav.use('/carddav/*', async (c, next) => {
    const out = await authenticate(c as unknown as Context<AppEnv>, state);
    if (typeof out !== 'string') return out;
    c.set('davUserId', out);
    return next();
  });

  dav.on('OPTIONS', '/carddav/*', (c) =>
    c.body(null, 200, { Allow: 'OPTIONS, GET, PUT, DELETE, PROPFIND, REPORT', DAV: '1, 2, 3, addressbook' }),
  );

  dav.on('PROPFIND', '/carddav/', (c) => {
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

  dav.on('PROPFIND', '/carddav/:userId/', async (c) => {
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

  dav.on('PROPFIND', '/carddav/:userId/:bookId/', async (c) => {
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

  // Filters are ignored: every card comes back, and the token only tells the client something changed.
  dav.on('REPORT', '/carddav/:userId/:bookId/', async (c) => {
    const userId = c.get('davUserId');
    if (c.req.param('userId') !== userId) return c.body(null, 403);
    const { db } = deps(c);
    const book = await ownedBook(db, userId, c.req.param('bookId'));
    if (!book) return c.body(null, 404);
    const body = await readBody(c);
    if (body === null) return c.body(null, 413);
    const bookPath = `/carddav/${userId}/${book.id}/`;
    const cards = await db
      .selectFrom('contacts')
      .select(['uid', 'vcard', 'etag'])
      .where('address_book_id', '=', book.id)
      .execute();
    const responses = cards.map((card) =>
      response(cardHref(bookPath, card.uid), [
        '<D:resourcetype/>',
        etagProp(card.etag),
        TYPE_PROP,
        `<C:address-data>${xmlEscape(card.vcard ?? '')}</C:address-data>`,
      ]),
    );
    return xml(
      c,
      207,
      body.includes('sync-collection') ? syncMultistatus(responses, book.sync_token) : multistatus(responses),
    );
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
      const existing = await db
        .selectFrom('contacts')
        .select(['id', 'etag'])
        .where('address_book_id', '=', book.id)
        .where('uid', '=', uid)
        .executeTakeFirst();
      if (existing) {
        const ifMatch = c.req.header('if-match');
        if (ifMatch && ifMatch !== '*' && ifMatch.replace(/^"(.*)"$/, '$1') !== existing.etag) {
          return c.body(null, 412);
        }
        await db
          .updateTable('contacts')
          .set({ ...fields, updated_at: new Date() })
          .where('id', '=', existing.id)
          .execute();
        await bumpSyncToken(db, book.id);
        return c.body(null, 204, { ETag: `"${etag}"` });
      }
      await db
        .insertInto('contacts')
        .values({ ...fields, address_book_id: book.id, user_id: userId, uid })
        .execute();
      await bumpSyncToken(db, book.id);
      return c.body(null, 201, { ETag: `"${etag}"` });
    } catch (err) {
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
      const gone = await db
        .deleteFrom('contacts')
        .where('address_book_id', '=', book.id)
        .where('uid', '=', uidOf(c.req.param('filename')))
        .returning('id')
        .executeTakeFirst();
      if (!gone) return c.body(null, 404);
      await bumpSyncToken(db, book.id);
      return c.body(null, 204);
    } catch (err) {
      log.error({ err }, 'carddav delete failed');
      return c.body(null, 500);
    }
  });

  app.route('/', dav as unknown as Hono<AppEnv>);
}
