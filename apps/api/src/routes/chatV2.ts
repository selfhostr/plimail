// chat.* v2 (specs/api/chat.md): files, reactions, search and GIFs of the team chat. Same model as routes/chat.ts:
// the caller's org is read on each request, a conversation is reached only through the caller's membership, and
// what is not theirs answers the same 404 as what does not exist. Nothing here touches the mail engine.
import { CHAT_SEARCH_PAGE_MAX, CHAT_VOICE_MAX_BYTES, chatRoutes } from '@plimail/contract';
import type { Context } from 'hono';
import { tooMany } from '../auth/http.ts';
import { deletePendingFile, readFile, storeFile, UPLOADS_PER_MINUTE, VoiceTypeError } from '../chat/files.ts';
import { effectiveGiphyKey } from '../chat/gifKey.ts';
import {
  fetchGif,
  GIF_MEDIA_AT_ONCE,
  GIF_MEDIA_PER_MINUTE,
  GIF_PAGE_DEFAULT,
  GIF_SEARCH_PER_MINUTE,
  GifFailure,
  gifMediaUrl,
  searchGiphy,
  UserLimiter,
} from '../chat/gifs.ts';
import { previewImageUrl } from '../chat/linkPreviewStore.ts';
import { linkPreviews } from '../chat/linkPreviews.ts';
import { addReaction, ReactionLimitError, reactionsOf, removeReaction } from '../chat/reactions.ts';
import {
  conversationMemberIds,
  conversationOf,
  directIsOpen,
  messageOf,
  placeOf,
  SEARCH_DEFAULT,
  searchMessages,
} from '../chat/store.ts';
import { parseVoiceHeaders } from '../chat/voice.ts';
import type { AppEnv } from '../env.ts';
import { contentDisposition, servedAttachmentType } from '../mail/body.ts';
import { systemOutbound } from '../mail/outbound.ts';
import type { Api } from '../route.ts';
import { uploadName, uploadType } from '../send/uploads.ts';
import { maxFileBytes, notFound, tell } from './chat.ts';

export const SEARCH_PER_MINUTE = 30;
export const PREVIEW_IMAGES_PER_MINUTE = 240;

type Ctx = Context<AppEnv>;

/** Headers of every file and GIF the chat serves: never sniffed, sandboxed, same origin only. */
const SAFE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'private, max-age=86400',
  'Referrer-Policy': 'no-referrer',
} as const;

const rateLimited = (c: Ctx, resetMs: number, error = 'Too many requests') =>
  tooMany(c, resetMs, { error, code: 'rate_limited' });

export function registerChatV2Routes(api: Api): void {
  const { deps } = api;
  const { db } = deps;
  const byId = Object.fromEntries(chatRoutes.map((r) => [r.id, r])) as {
    [R in (typeof chatRoutes)[number] as R['id']]: R;
  };
  const limiter = deps.auth.limiter;
  const outbound = () => deps.chatOutbound ?? systemOutbound();
  const gifFetches = new UserLimiter(GIF_MEDIA_AT_ONCE);

  async function inConversation(c: Ctx, id: string) {
    const seat = await placeOf(db, c.get('userId'));
    if (!seat) return null;
    const conversation = await conversationOf(db, seat.orgId, c.get('userId'), id);
    return conversation ? { seat, conversation } : null;
  }

  // ── Files ──

  api.route(
    byId['chat.uploadAttachment'],
    async (c, { params }) => {
      const userId = c.get('userId');
      const found = await inConversation(c, params.id);
      if (!found) return notFound(c);
      const rate = limiter.consume(`chat-upload:${userId}`, UPLOADS_PER_MINUTE, 60_000);
      if (rate.limited) return rateLimited(c, rate.resetMs, 'Too many uploads. Try again in a minute.');
      if (found.conversation.kind === 'direct' && !(await directIsOpen(db, found.seat.orgId, params.id))) {
        return c.json(
          { error: 'The other person is no longer in this conversation', code: 'chat_direct_closed' },
          409,
        );
      }
      const filename = uploadName(c.req.header('x-filename'));
      if (!filename) return c.json({ error: 'Invalid attachment filename' }, 400);
      const max = maxFileBytes(deps);
      // A voice note (specs/api/chat-voice.md#upload): its headers first, then the size, then the bytes' type.
      const voiceHeader = c.req.header('x-voice-duration-ms');
      const voice =
        voiceHeader === undefined
          ? undefined
          : (parseVoiceHeaders(voiceHeader, c.req.header('x-voice-waveform')) ?? null);
      if (voice === null) {
        return c.json({ error: 'Invalid voice note', code: 'chat_voice_invalid' }, 400);
      }
      const limit = voice ? Math.min(max, CHAT_VOICE_MAX_BYTES) : max;
      const data = Buffer.from(await c.req.arrayBuffer());
      if (!data.length) return c.json({ error: 'The file is empty' }, 415);
      if (data.length > limit) {
        return c.json(
          {
            error: 'File too large',
            code: voice ? 'chat_voice_too_large' : 'chat_attachment_too_large',
            maxBytes: limit,
          },
          413,
        );
      }
      let stored: Awaited<ReturnType<typeof storeFile>>;
      try {
        stored = await storeFile(
          db,
          found.seat.orgId,
          params.id,
          userId,
          { filename, declaredType: uploadType(c.req.header('content-type')), data, voice },
          max,
          new Date(),
        );
      } catch (err) {
        if (err instanceof VoiceTypeError) {
          return c.json({ error: 'Not a supported audio file', code: 'chat_voice_type' }, 415);
        }
        throw err;
      }
      if (stored === 'full') {
        return c.json(
          { error: 'Too many files waiting to be sent', code: 'chat_attachment_storage_full', maxBytes: max },
          413,
        );
      }
      return c.json({ attachment: stored }, 201);
    },
    { rawBody: true },
  );

  api.route(byId['chat.deleteAttachment'], async (c, { params }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const gone = await deletePendingFile(
      db,
      found.seat.orgId,
      params.id,
      c.get('userId'),
      params.attachmentId,
    );
    return gone ? c.json({ ok: true as const }, 200) : notFound(c);
  });

  api.route(byId['chat.getAttachment'], async (c, { params }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const file = await readFile(
      db,
      found.seat.orgId,
      params.id,
      c.get('userId'),
      params.attachmentId,
      new Date(),
    );
    if (!file) return notFound(c);
    // Only a sniffed raster image is shown in the page; anything else is a download, and a type a browser would
    // run or apply is served as opaque bytes.
    const type = file.inline ? file.contentType : servedAttachmentType(file.contentType);
    return c.body(new Uint8Array(file.data), 200, {
      ...SAFE_HEADERS,
      'Content-Type': type,
      'Content-Length': String(file.data.length),
      'Content-Disposition': contentDisposition(file.filename, file.inline ? 'inline' : 'attachment'),
    });
  });

  // ── Reactions ──

  async function reactionTarget(c: Ctx, id: string, messageId: string) {
    const found = await inConversation(c, id);
    if (!found) return null;
    const message = await messageOf(db, found.seat.orgId, id, messageId, c.get('userId'));
    return message ? { ...found, deleted: message.deletedAt != null } : null;
  }

  const deletedMessage = (c: Ctx) =>
    c.json({ error: 'This message was deleted', code: 'chat_message_deleted' }, 409);

  /** Tells every member the message's reactions, each with their own `me`. */
  async function tellReactions(orgId: string, conversationId: string, messageId: string) {
    const memberIds = await conversationMemberIds(db, orgId, conversationId);
    for (const userId of memberIds) {
      const reactions = (await reactionsOf(db, orgId, [messageId], userId)).get(messageId) ?? [];
      tell(deps, [userId], { type: 'chat', kind: 'reaction', conversationId, messageId, reactions });
    }
  }

  api.route(byId['chat.addReaction'], async (c, { params }) => {
    const found = await reactionTarget(c, params.id, params.messageId);
    if (!found) return notFound(c);
    if (found.deleted) return deletedMessage(c);
    const userId = c.get('userId');
    let changed: boolean;
    try {
      changed = await addReaction(db, found.seat.orgId, params.id, params.messageId, userId, params.emoji);
    } catch (err) {
      if (err instanceof ReactionLimitError) {
        return c.json({ error: 'Too many reactions', code: 'chat_reaction_limit' }, 409);
      }
      throw err;
    }
    if (changed) await tellReactions(found.seat.orgId, params.id, params.messageId);
    const reactions = (await reactionsOf(db, found.seat.orgId, [params.messageId], userId)).get(
      params.messageId,
    );
    return c.json({ reactions: reactions ?? [] }, 200);
  });

  api.route(byId['chat.removeReaction'], async (c, { params }) => {
    const found = await reactionTarget(c, params.id, params.messageId);
    if (!found) return notFound(c);
    const userId = c.get('userId');
    if (await removeReaction(db, found.seat.orgId, params.messageId, userId, params.emoji)) {
      await tellReactions(found.seat.orgId, params.id, params.messageId);
    }
    const reactions = (await reactionsOf(db, found.seat.orgId, [params.messageId], userId)).get(
      params.messageId,
    );
    return c.json({ reactions: reactions ?? [] }, 200);
  });

  // ── Search ──

  api.route(byId['chat.search'], async (c, { query }) => {
    const userId = c.get('userId');
    const seat = await placeOf(db, userId);
    if (!seat) return notFound(c);
    if (query.conversationId && !(await conversationOf(db, seat.orgId, userId, query.conversationId))) {
      return notFound(c);
    }
    const rate = limiter.consume(`chat-search:${userId}`, SEARCH_PER_MINUTE, 60_000);
    if (rate.limited) return rateLimited(c, rate.resetMs);
    const limit =
      query.limit === undefined
        ? SEARCH_DEFAULT
        : Math.min(Math.max(Number(query.limit), 1), CHAT_SEARCH_PAGE_MAX);
    const result = await searchMessages(db, seat.orgId, userId, query.q, {
      conversationId: query.conversationId,
      before: query.before,
      limit,
    });
    return c.json(result, 200);
  });

  // ── GIFs ──

  api.route(byId['chat.gifSearch'], async (c, { query }) => {
    const userId = c.get('userId');
    if (!(await placeOf(db, userId))) return notFound(c);
    const { key } = await effectiveGiphyKey(db, deps.config, deps.log);
    if (!key) return c.json({ error: 'GIF search is not set up', code: 'chat_gifs_disabled' }, 404);
    const rate = limiter.consume(`chat-gifs:${userId}`, GIF_SEARCH_PER_MINUTE, 60_000);
    if (rate.limited) return rateLimited(c, rate.resetMs);
    const offset = Math.min(Number(query.offset ?? 0), 4999);
    const limit =
      query.limit === undefined ? GIF_PAGE_DEFAULT : Math.min(Math.max(Number(query.limit), 1), 50);
    try {
      return c.json(await searchGiphy(outbound(), key, query.q ?? '', offset, limit), 200);
    } catch (err) {
      deps.log.warn({ reason: err instanceof Error ? err.message : 'unknown' }, 'chat gif search failed');
      return c.json({ error: 'GIF search failed', code: 'chat_gifs_unavailable' }, 502);
    }
  });

  api.route(byId['chat.gifMedia'], async (c, { query }) => {
    const userId = c.get('userId');
    if (!(await placeOf(db, userId))) return notFound(c);
    const url = gifMediaUrl(query.u);
    if (!url) return c.json({ error: 'Not a GIF link' }, 400);
    const rate = limiter.consume(`chat-gif-media:${userId}`, GIF_MEDIA_PER_MINUTE, 60_000);
    if (rate.limited) return rateLimited(c, rate.resetMs);
    try {
      const gif = await gifFetches.run(userId, () => fetchGif(outbound(), url));
      return c.body(gif.bytes as Uint8Array<ArrayBuffer>, 200, {
        ...SAFE_HEADERS,
        'Content-Type': gif.type,
        'Content-Length': String(gif.bytes.length),
      });
    } catch (err) {
      const status = err instanceof GifFailure ? err.status : 502;
      if (status === 404) return c.json({ error: 'Not found', code: 'chat_not_found' }, 404);
      if (status === 413) return c.json({ error: 'GIF too large' }, 413);
      if (status === 415) return c.json({ error: 'Not a GIF' }, 415);
      return c.json({ error: 'GIF could not be loaded', code: 'chat_gifs_unavailable' }, 502);
    }
  });

  // ── Pictures of link previews ──

  api.route(byId['chat.previewImage'], async (c, { params }) => {
    const found = await inConversation(c, params.id);
    if (!found) return notFound(c);
    const userId = c.get('userId');
    const url = await previewImageUrl(db, found.seat.orgId, params.id, params.messageId, params.previewId);
    if (!url) return notFound(c);
    const rate = limiter.consume(`chat-preview-image:${userId}`, PREVIEW_IMAGES_PER_MINUTE, 60_000);
    if (rate.limited) return rateLimited(c, rate.resetMs);
    try {
      const image = await linkPreviews(deps).image(url, userId);
      return c.body(image.bytes as Uint8Array<ArrayBuffer>, 200, {
        ...SAFE_HEADERS,
        'Content-Type': image.type,
        'Content-Length': String(image.bytes.length),
      });
    } catch {
      return c.json({ error: 'Image could not be loaded', code: 'chat_preview_unavailable' }, 502);
    }
  });
}
