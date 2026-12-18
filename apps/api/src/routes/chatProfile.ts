// chat.profiles, chat.updateProfile, chat.uploadPhoto, chat.deletePhoto, chat.photo (specs/api/chat-profile.md):
// the photo, custom status and job title a member shows in the team chat, and nowhere else. The organisation is read from `chat_org_members` on each request;
// a photo is served to the members of its owner's organisation only, and anything else is the chat's 404.
import {
  CHAT_PHOTO_MAX_BYTES,
  CHAT_PHOTO_MAX_PIXELS,
  CHAT_PHOTO_SIZE,
  chatProfileRoutes,
} from '@plimail/contract';
import type { Context } from 'hono';
import { tooMany } from '../auth/http.ts';
import { isDetailsError, parseUpdate, saveDetails } from '../chat/details.ts';
import { deletePhoto, listProfiles, ownProfile, photoInOrg, setPhoto, tellProfile } from '../chat/profile.ts';
import { orgOf } from '../chat/store.ts';
import type { AppEnv } from '../env.ts';
import { ThumbnailError, Thumbnails, thumbnailKind } from '../mail/thumbnails.ts';
import type { Api } from '../route.ts';
import { CHAT_NOT_FOUND } from './chat.ts';

/** Photo uploads one user may make per window. */
export const PHOTO_RATE_LIMIT = { max: 10, windowMs: 60 * 1000 };

type Ctx = Context<AppEnv>;

const notFound = (c: Ctx) => c.json({ error: 'Not found', code: CHAT_NOT_FOUND }, 404);

export function registerChatProfileRoutes(
  api: Api,
  thumbnails = new Thumbnails({ concurrency: 2, maxQueue: 8, maxPixels: CHAT_PHOTO_MAX_PIXELS }),
): void {
  const { deps } = api;
  const [profiles, upload, photo, update, remove] = chatProfileRoutes;

  api.route(profiles, async (c) => {
    const seat = await orgOf(deps.db, c.get('userId'));
    if (!seat) return notFound(c);
    return c.json({ profiles: await listProfiles(deps.db, seat.orgId) }, 200);
  });

  api.route(
    upload,
    async (c) => {
      const userId = c.get('userId');
      if (!(await orgOf(deps.db, userId))) return notFound(c);
      const rate = deps.auth.limiter.consume(
        `chat-photo:${userId}`,
        PHOTO_RATE_LIMIT.max,
        PHOTO_RATE_LIMIT.windowMs,
      );
      if (rate.limited) return tooMany(c, rate.resetMs, { error: 'Too many requests', code: 'rate_limited' });
      const kind = thumbnailKind(c.req.header('content-type'));
      if (!kind) return c.json({ error: 'The photo must be a JPEG or PNG image' }, 415);
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.byteLength === 0) return c.json({ error: 'The photo is empty' }, 400);
      if (bytes.byteLength > CHAT_PHOTO_MAX_BYTES) {
        return c.json({ error: 'The photo may be at most 5 MB', maxBytes: CHAT_PHOTO_MAX_BYTES }, 413);
      }
      let image: Uint8Array;
      try {
        image = await thumbnails.resize(bytes, kind, CHAT_PHOTO_SIZE, { square: true });
      } catch (err) {
        if (!(err instanceof ThumbnailError)) throw err;
        if (err.reason === 'busy') {
          c.header('Retry-After', '5');
          return c.json({ error: 'Busy, try again shortly' }, 503);
        }
        if (err.reason === 'too_large') return c.json({ error: 'The photo is too large' }, 413);
        return c.json({ error: 'The photo cannot be read' }, 400);
      }
      if (!(await setPhoto(deps.db, userId, image))) return notFound(c);
      const profile = await ownProfile(deps.db, userId);
      if (!profile) return notFound(c);
      await tellProfile(deps, userId);
      return c.json({ profile }, 200);
    },
    { rawBody: true },
  );

  api.route(update, async (c, { body }) => {
    const userId = c.get('userId');
    if (!(await orgOf(deps.db, userId))) return notFound(c);
    const change = parseUpdate(body);
    if (isDetailsError(change)) return c.json(change, 400);
    if (!(await saveDetails(deps.db, userId, change))) return notFound(c);
    const profile = await ownProfile(deps.db, userId);
    if (!profile) return notFound(c);
    await tellProfile(deps, userId);
    return c.json({ profile }, 200);
  });

  api.route(remove, async (c) => {
    const userId = c.get('userId');
    if (!(await orgOf(deps.db, userId))) return notFound(c);
    if (await deletePhoto(deps.db, userId)) await tellProfile(deps, userId);
    return c.json({ ok: true as const }, 200);
  });

  api.route(photo, async (c, { params }) => {
    const seat = await orgOf(deps.db, c.get('userId'));
    if (!seat) return notFound(c);
    const found = await photoInOrg(deps.db, seat.orgId, params.userId.toLowerCase());
    if (!found) return notFound(c);
    const etag = `"${found.etag}"`;
    const headers = {
      ETag: etag,
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    const match = c.req.header('if-none-match');
    if (match?.split(',').some((m) => m.trim().replace(/^W\//, '') === etag)) {
      return c.body(null, 304, headers);
    }
    return c.body(found.image as Uint8Array<ArrayBuffer>, 200, { ...headers, 'Content-Type': 'image/jpeg' });
  });
}
