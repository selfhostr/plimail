import { basicAuth } from '../execute.ts';
import { stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

// CardDAV under /carddav: Basic auth with the admin's username and password (the harness adds it).
export const PROPFIND = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">
  <d:prop><d:current-user-principal/><card:addressbook-home-set/><d:displayname/><d:getetag/></d:prop>
</d:propfind>`;
export const SYNC = `<?xml version="1.0" encoding="utf-8"?>
<d:sync-collection xmlns:d="DAV:"><d:sync-token/><d:sync-level>1</d:sync-level>
  <d:prop><d:getetag/></d:prop></d:sync-collection>`;
const QUERY = `<?xml version="1.0" encoding="utf-8"?>
<card:addressbook-query xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav">
  <d:prop><d:getetag/><card:address-data/></d:prop></card:addressbook-query>`;

const uid = (ctx: Ctx) => `dav-${ctx.runId}`;
export const vcard = (ctx: Ctx, note: string) =>
  [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `UID:${uid(ctx)}`,
    `FN:Dav Contract ${ctx.runId}`,
    `N:${ctx.runId};Dav;;;`,
    `EMAIL;TYPE=INTERNET:dav.${ctx.runId}@contract.plimail.test`,
    `NOTE:${note}`,
    'END:VCARD',
    '',
  ].join('\r\n');

/** The user's first address book, as the principal's addressbook-home-set names it. */
async function book(ctx: Ctx): Promise<{ userId: string; bookId: string }> {
  const cached = ctx.store.get('davBook') as { userId: string; bookId: string } | undefined;
  if (cached) return cached;
  const userId = String(ctx.admin.id);
  const response = await ctx.http.request('PROPFIND', `/carddav/${userId}/`, {
    headers: { authorization: basicAuth(ctx.admin.username, ctx.admin.password), depth: '0' },
    raw: { bytes: new TextEncoder().encode(PROPFIND), type: 'application/xml; charset=utf-8' },
    asText: true,
  });
  const href = new RegExp(`/carddav/${userId}/([^/<]+)/`).exec(String(response.body))?.[1];
  if (!href)
    throw new Error(`no address book in the principal (${response.status}); contacts.create makes one`);
  const found = { userId, bookId: href };
  ctx.store.set('davBook', found);
  return found;
}

export const card = async (ctx: Ctx) => ({ ...(await book(ctx)), uid: uid(ctx) });

/**
 * Fixtures of the CardDAV routes, by route id. See e2e/README.md. The address book exists once
 * contacts.create ran, so every case that needs it runs in the write phase or later.
 */
export default defineFixtures({
  'dav.wellKnownGet': { anonymous: true, expectStatus: 308 },
  'dav.wellKnownPropfind': { anonymous: true, expectStatus: 308 },
  'dav.options': {},
  'dav.propfindRoot': { headers: { depth: '0' }, body: PROPFIND, expectStatus: 207 },
  'dav.propfindPrincipal': {
    phase: 'write',
    params: (ctx) => ({ userId: String(ctx.admin.id) }),
    headers: { depth: '0' },
    body: PROPFIND,
    expectStatus: 207,
  },
  'dav.propfindBook': [
    {
      name: 'depth 0',
      phase: 'write',
      params: book,
      headers: { depth: '0' },
      body: PROPFIND,
      expectStatus: 207,
    },
    {
      name: 'depth 1',
      phase: 'write',
      params: book,
      headers: { depth: '1' },
      body: PROPFIND,
      expectStatus: 207,
    },
    {
      name: 'unknown book',
      params: (ctx) => ({ userId: String(ctx.admin.id), bookId: '00000000-0000-4000-8000-000000000000' }),
      body: PROPFIND,
      expectStatus: 404,
    },
  ],
  'dav.report': [
    { name: 'sync-collection', phase: 'write', params: book, body: SYNC, expectStatus: 207 },
    { name: 'addressbook-query', phase: 'write', params: book, body: QUERY, expectStatus: 207 },
  ],
  'dav.putCard': [
    {
      name: 'new',
      params: card,
      body: (ctx) => vcard(ctx, 'made over CardDAV'),
      expectStatus: 201,
      after: (ctx) => {
        ctx.store.set('davCard', true);
      },
    },
    {
      name: 'update',
      params: card,
      headers: { 'if-match': '*' },
      body: (ctx) => vcard(ctx, 'updated over CardDAV'),
      expectStatus: 204,
    },
  ],
  // After putCard: in the destroy phase, before deleteCard.
  'dav.getCard': [
    {
      name: 'stored',
      phase: 'destroy',
      params: async (ctx) => {
        stored(ctx, 'davCard');
        return card(ctx);
      },
      expectStatus: 200,
    },
    {
      name: 'unknown',
      phase: 'destroy',
      params: async (ctx) => ({ ...(await card(ctx)), uid: 'nope' }),
      expectStatus: 404,
    },
  ],
  // In order: the stale If-Match first, while the card is still there (a gone card is 404 whatever the
  // conditions), then the delete.
  'dav.deleteCard': [
    {
      name: 'stale If-Match',
      params: card,
      headers: { 'if-match': '"stale-etag"' },
      expectStatus: 412,
    },
    { name: 'delete', params: card, expectStatus: 204 },
  ],
});
