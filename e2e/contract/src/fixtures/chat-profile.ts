import { NO_ID, stored } from './helpers.ts';
import { type Ctx, defineFixtures, type FixtureCase } from './types.ts';

/**
 * Fixtures of the chat profile photo (specs/api/chat-profile.md): new routes, the old backend has none. The reads
 * find the admin in no org (404); in the write phase the chat fixtures (chatAdmin.*, run first) have put the admin
 * in the run's org, and the admin sets, reads and removes their own photo.
 */
const NEW = 'new route (team chat profile): the old backend has none';

/** A 1 x 1 PNG. */
const PIXEL = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);

const w = <T extends FixtureCase>(c: T): T => ({ phase: 'write', legacySkip: NEW, ...c });
const me = (ctx: Ctx) => ({ userId: String(ctx.admin.id) });

export default defineFixtures({
  'chat.profiles': [{ name: 'in no org', expectStatus: 404, legacySkip: NEW }, w({ name: 'ok' })],
  'chat.uploadPhoto': [
    {
      name: 'in no org',
      phase: 'read',
      raw: { bytes: PIXEL, type: 'image/png' },
      expectStatus: 404,
      legacySkip: NEW,
    },
    w({
      name: 'ok',
      raw: { bytes: PIXEL, type: 'image/png' },
      after: (ctx, body) => {
        ctx.store.set('chat:photo', (body as { profile: { photoUrl: string } }).profile.photoUrl);
      },
    }),
    w({ name: 'not an image type', raw: { bytes: PIXEL, type: 'image/gif' }, expectStatus: 415 }),
    w({ name: 'not the declared image', raw: { bytes: PIXEL, type: 'image/jpeg' }, expectStatus: 400 }),
    w({
      name: 'over 5 MB',
      raw: () => {
        const big = new Uint8Array(5 * 1024 * 1024 + 1);
        big.set(PIXEL);
        return { bytes: big, type: 'image/png' };
      },
      expectStatus: 413,
    }),
  ],
  'chat.photo': [
    { name: 'in no org', params: { userId: NO_ID }, expectStatus: 404, legacySkip: NEW },
    w({ name: 'ok', params: me }),
    w({
      name: 'unchanged',
      params: me,
      headers: async (ctx) => {
        const res = await ctx.http.request('GET', stored<string>(ctx, 'chat:photo'));
        return { 'if-none-match': res.headers.get('etag') ?? '' };
      },
      expectStatus: 304,
    }),
    w({ name: 'malformed id', params: { userId: 'not-an-id' }, invalidInput: true, expectStatus: 400 }),
  ],
  'chat.deletePhoto': [
    { name: 'in no org', phase: 'read', expectStatus: 404, legacySkip: NEW },
    // write phase, after chat.photo: the destroy phase deletes the run's org first (chatAdmin.deleteOrg)
    w({ name: 'ok' }),
  ],
});
