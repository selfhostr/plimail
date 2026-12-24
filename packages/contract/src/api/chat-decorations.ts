// Team chat decorations: the frame a user wears around their avatar, seen by the members of their organisation all over
// the app, and the table that tells which address is which member (so a mail shows its sender's frame). Behaviour:
// specs/api/chat-decorations.md.
import { z } from 'zod';
import { BinaryBody, CodedErrorBody, conditionalHeaders, ErrorBody, etagHeader, NoBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/chat-decorations.md';

/** Every decoration, in the order the picker shows them (the images are `<id>.webp` and `<id>-small.webp`). */
export const CHAT_DECORATIONS = [
  'cuivre',
  'argent',
  'or',
  'emeraude',
  'amethyste',
  'diamant',
  'ocean',
  'foudre',
  'inferno',
  'phenix',
  'cyber',
  'samourai',
  'faucheuse',
  'cosmos',
  'mythique',
] as const;

export const ChatDecorationId = z.enum(CHAT_DECORATIONS);
export type ChatDecorationId = z.infer<typeof ChatDecorationId>;

/** The file name of an image: `<id>.webp` (480 px) or `<id>-small.webp` (the lists); `<id>-anim[-small].webp`, the same animated. */
export const ChatDecorationFile = z
  .string()
  .regex(new RegExp(`^(?:${CHAT_DECORATIONS.join('|')})(?:-anim)?(?:-small)?\\.webp$`));

/**
 * What a server offers (`ChatFeatures.decorations`): the decorations whose two images are on the server, and the
 * version that goes in their URLs (`/api/chat/decorations/images/<file>?v=<version>`). Absent or null: the server has
 * none, the clients show no decoration and offer none.
 */
export const ChatDecorationsFeature = z.object({
  version: z.string(),
  available: z.array(ChatDecorationId),
  /** Those of `available` whose two animated images are on the server too (`<id>-anim[-small].webp`). Absent: none. */
  animated: z.array(ChatDecorationId).optional(),
});
export type ChatDecorationsFeature = z.infer<typeof ChatDecorationsFeature>;

/** A member of the caller's organisation who wears a decoration, and the mail address an admin gave them (null: none). */
export const ChatDecorationEntry = z.object({
  userId: z.string(),
  /** Normalized (lower case, ASCII domain). Only for showing a frame beside a mail: it opens no access. */
  address: z.string().nullable(),
  decoration: ChatDecorationId,
});
export type ChatDecorationEntry = z.infer<typeof ChatDecorationEntry>;

/**
 * 409: the decoration is worn by someone else of the organisation (a decoration is unique in an organisation, the first
 * to wear it keeps it). `takenBy` is that person when the caller may know of them, else null.
 */
export const ChatDecorationTakenBody = z.object({
  error: z.string(),
  code: z.literal('decoration_taken'),
  takenBy: z.object({ userId: z.string() }).nullable(),
});
export type ChatDecorationTakenBody = z.infer<typeof ChatDecorationTakenBody>;

export const chatDecorationsRoutes = defineRoutes([
  {
    id: 'chat.decorationImage',
    method: 'GET',
    path: '/api/chat/decorations/images/:file',
    auth: 'session',
    params: z.object({ file: ChatDecorationFile }),
    query: z.object({ v: z.string().max(64).optional() }),
    headers: conditionalHeaders,
    responses: {
      /** `image/webp`. */
      200: BinaryBody,
      304: NoBody,
      400: ErrorBody,
      401: ErrorBody,
      404: CodedErrorBody,
    },
    responseHeaders: { 200: etagHeader, 304: etagHeader },
    spec: `${SPEC}#chatdecorationimage`,
  },
  {
    id: 'chat.decorationDirectory',
    method: 'GET',
    path: '/api/chat/decorations/directory',
    auth: 'session',
    responses: {
      200: z.object({
        /** The version of the images (`ChatDecorationsFeature.version`): the clients build their URLs with it. */
        version: z.string(),
        /** Who wears what, among the people the caller may know of. */
        entries: z.array(ChatDecorationEntry),
        /**
         * Every decoration worn in the organisation, the wearers the caller does not know of included (an external
         * person sees such a decoration as « already taken », without a name). Absent: an older server, the
         * entries alone tell.
         */
        taken: z.array(ChatDecorationId).optional(),
      }),
      401: ErrorBody,
      404: CodedErrorBody,
    },
    spec: `${SPEC}#chatdecorationdirectory`,
  },
  {
    id: 'chat.wearDecoration',
    method: 'PUT',
    path: '/api/chat/profile/decoration',
    auth: 'session',
    body: z.object({ decoration: ChatDecorationId.nullable() }),
    responses: {
      200: z.object({ decoration: ChatDecorationId.nullable() }),
      401: ErrorBody,
      404: CodedErrorBody,
      409: ChatDecorationTakenBody,
    },
    spec: `${SPEC}#chatweardecoration`,
  },
]);
