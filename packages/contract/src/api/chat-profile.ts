// Team chat profile: the photo a member shows in the chat only (never on the account, the mail accounts, the
// mail or the contacts), seen by the members of their organisation only. The name shown is the account's
// display name (`auth.updateProfile`). Behaviour: specs/api/chat-profile.md.
import { z } from 'zod';
import {
  BinaryBody,
  CodedErrorBody,
  conditionalHeaders,
  ErrorBody,
  etagHeader,
  NoBody,
  OkBody,
} from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/chat-profile.md';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/** Largest photo upload, before resizing. */
export const CHAT_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
/** Most pixels of an uploaded photo (width x height). */
export const CHAT_PHOTO_MAX_PIXELS = 24_000_000;
/** Side of the stored photo: a square JPEG. */
export const CHAT_PHOTO_SIZE = 256;

/** What the chat shows of a member besides their name. */
export const ChatProfile = z.object({
  userId: z.string(),
  /** `/api/chat/photos/<userId>?v=<version>`, a new URL each time the photo changes; null: no photo. */
  photoUrl: z.string().nullable(),
});
export type ChatProfile = z.infer<typeof ChatProfile>;

export const chatProfileRoutes = defineRoutes([
  {
    id: 'chat.profiles',
    method: 'GET',
    path: '/api/chat/profiles',
    auth: 'session',
    responses: {
      200: z.object({ profiles: z.array(ChatProfile) }),
      401: ErrorBody,
      404: CodedErrorBody,
    },
    spec: `${SPEC}#chatprofiles`,
  },
  {
    id: 'chat.uploadPhoto',
    method: 'PUT',
    path: '/api/chat/profile/photo',
    auth: 'session',
    headers: z.object({
      'Content-Type': z.string().meta({ description: '`image/jpeg` or `image/png`: 415 otherwise.' }),
    }),
    body: BinaryBody,
    responses: {
      200: z.object({ profile: ChatProfile }),
      400: ErrorBody,
      401: ErrorBody,
      404: CodedErrorBody,
      413: ErrorBody.extend({ maxBytes: z.number().int().optional() }),
      415: ErrorBody,
      429: CodedErrorBody,
      503: ErrorBody,
    },
    responseHeaders: {
      503: z.object({ 'Retry-After': z.int().meta({ description: 'Seconds to wait (5).' }) }),
    },
    spec: `${SPEC}#chatuploadphoto`,
  },
  {
    id: 'chat.deletePhoto',
    method: 'DELETE',
    path: '/api/chat/profile/photo',
    auth: 'session',
    responses: { 200: OkBody, 401: ErrorBody, 404: CodedErrorBody },
    spec: `${SPEC}#chatdeletephoto`,
  },
  {
    id: 'chat.photo',
    method: 'GET',
    path: '/api/chat/photos/:userId',
    auth: 'session',
    params: z.object({ userId: uuid }),
    query: z.object({ v: z.string().max(64).optional() }),
    headers: conditionalHeaders,
    responses: {
      /** `image/jpeg`. */
      200: BinaryBody,
      304: NoBody,
      400: ErrorBody,
      401: ErrorBody,
      404: CodedErrorBody,
    },
    responseHeaders: { 200: etagHeader, 304: etagHeader },
    spec: `${SPEC}#chatphoto`,
  },
]);
