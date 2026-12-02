import { card, PROPFIND, SYNC, vcard } from './dav.ts';
import { NO_ID } from './helpers.ts';
import type { Ctx, FixtureCase } from './types.ts';

/**
 * The refusals of the CardDAV routes: another user's id in the path (403), a book or a card nobody has (404), a card
 * that is not a vCard (400), a stale `If-Match` (412). Added to the route's fixtures by `withIdErrors`. The old backend
 * words them differently.
 */
const LEGACY = 'error answers of the new backend: the old one differs in wording or status (see the specs)';

const foreign = (ctx: Ctx) => ({ userId: `${String(ctx.admin.id)}-not-you`, bookId: NO_ID });
const noBook = (ctx: Ctx) => ({ userId: String(ctx.admin.id), bookId: NO_ID });

const refused = (
  status: number,
  name: string,
  rest: Omit<FixtureCase, 'name' | 'expectStatus'>,
): FixtureCase => ({
  name,
  expectStatus: status,
  legacySkip: LEGACY,
  ...rest,
});

export const DAV_ERRORS: Record<string, readonly FixtureCase[]> = {
  'dav.propfindPrincipal': [
    refused(403, "another user's principal", {
      params: (ctx) => ({ userId: `${String(ctx.admin.id)}-not-you` }),
      headers: { depth: '0' },
      body: PROPFIND,
    }),
  ],
  'dav.propfindBook': [
    refused(403, "another user's book", { params: foreign, headers: { depth: '0' }, body: PROPFIND }),
  ],
  'dav.report': [
    refused(403, "another user's book", { params: foreign, body: SYNC }),
    refused(404, 'unknown book', { params: noBook, body: SYNC }),
  ],
  'dav.getCard': [
    refused(403, "another user's card", { params: async (ctx) => ({ ...foreign(ctx), uid: 'x' }) }),
  ],
  'dav.putCard': [
    refused(403, "another user's book", {
      params: async (ctx) => ({ ...foreign(ctx), uid: 'x' }),
      body: (ctx) => vcard(ctx, 'refused'),
    }),
    refused(404, 'unknown book', {
      params: async (ctx) => ({ ...noBook(ctx), uid: 'x' }),
      body: (ctx) => vcard(ctx, 'refused'),
    }),
    refused(400, 'not a vCard', {
      params: card,
      body: 'this is not a vCard',
      phase: 'write',
      invalidInput: true,
    }),
    refused(412, 'stale If-Match', {
      params: card,
      headers: { 'if-match': '"not-the-etag"' },
      body: (ctx) => vcard(ctx, 'refused'),
      phase: 'write',
    }),
  ],
  'dav.deleteCard': [
    refused(403, "another user's card", { params: async (ctx) => ({ ...foreign(ctx), uid: 'x' }) }),
    refused(404, 'unknown card', { params: async (ctx) => ({ ...(await card(ctx)), uid: 'nope' }) }),
  ],
};
