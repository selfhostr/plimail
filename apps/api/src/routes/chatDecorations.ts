// chat.decorationImage, chat.decorationDirectory, chat.wearDecoration (specs/api/chat-decorations.md): the decoration
// around a user's avatar, chosen freely among those the server has images for, and who wears what in the
// organisation. The organisation is read on each request. The images are files of the server
// (chat/decorationFiles.ts), not of the code.
import { createHash } from 'node:crypto';
import { type ChatDecorationId, chatDecorationsRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import { availableIds, decorationsFeature, imageFile } from '../chat/decorationFiles.ts';
import { DecorationTakenError, directoryOf, takenIn, wear } from '../chat/decorations.ts';
import { placeOf } from '../chat/people.ts';
import { tellProfile } from '../chat/profile.ts';
import type { AppEnv } from '../env.ts';
import type { Api } from '../route.ts';
import { CHAT_NOT_FOUND } from './chat.ts';

type Ctx = Context<AppEnv>;

export function registerChatDecorationRoutes(api: Api): void {
  const { deps } = api;
  const [image, directory, wearRoute] = chatDecorationsRoutes;
  const off = () => ({ error: 'No decoration on this server', code: 'decorations_unavailable' });
  /** The 404 to answer, or null: the user is in an organisation and the server has decorations. */
  const gate = async (c: Ctx) => {
    if (!(await placeOf(deps.db, c.get('userId'))))
      return c.json({ error: 'Not found', code: CHAT_NOT_FOUND }, 404);
    if (availableIds().size === 0) return c.json(off(), 404);
    return null;
  };

  api.route(image, async (c, { params }) => {
    const refused = await gate(c);
    if (refused) return refused;
    const small = params.file.endsWith('-small.webp');
    const anim = /-anim(?:-small)?\.webp$/.test(params.file);
    const id = params.file.replace(/(?:-anim)?(?:-small)?\.webp$/, '') as ChatDecorationId;
    const bytes = imageFile(id, small, anim);
    if (!bytes) return c.json(off(), 404);
    const etag = `"${createHash('sha256').update(bytes).digest('base64url').slice(0, 22)}"`;
    const headers = {
      ETag: etag,
      // The URL carries the version of the files: a new image is a new URL.
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    const match = c.req.header('if-none-match');
    if (match?.split(',').some((m) => m.trim().replace(/^W\//, '') === etag)) {
      return c.body(null, 304, headers);
    }
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { ...headers, 'Content-Type': 'image/webp' });
  });

  // One small table for the whole session: the clients load it once and read it again on the `profile` event.
  api.route(directory, async (c) => {
    const refused = await gate(c);
    if (refused) return refused;
    const found = await placeOf(deps.db, c.get('userId'));
    if (!found) return c.json({ error: 'Not found', code: CHAT_NOT_FOUND }, 404);
    return c.json(
      {
        version: decorationsFeature()?.version ?? '',
        entries: await directoryOf(deps.db, found),
        taken: await takenIn(deps.db, found.orgId),
      },
      200,
    );
  });

  api.route(wearRoute, async (c, { body }) => {
    const refused = await gate(c);
    if (refused) return refused;
    if (body.decoration !== null && !availableIds().has(body.decoration)) return c.json(off(), 404);
    try {
      await wear(deps.db, c.get('userId'), body.decoration);
    } catch (err) {
      if (!(err instanceof DecorationTakenError)) throw err;
      // The name is the client's to find in the people it knows of: an external person is told no more than « taken ».
      const me = await placeOf(deps.db, c.get('userId'));
      const known =
        me && err.holder ? (await directoryOf(deps.db, me)).some((e) => e.userId === err.holder) : false;
      return c.json(
        {
          error: 'This decoration is worn by someone else',
          code: 'decoration_taken' as const,
          takenBy: known && err.holder ? { userId: err.holder } : null,
        },
        409,
      );
    }
    await tellProfile(deps, c.get('userId'));
    return c.json({ decoration: body.decoration }, 200);
  });
}
