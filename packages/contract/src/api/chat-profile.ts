// Team chat profile: the photo, custom status and job title a member shows in the chat only (never on the account,
// the mail accounts, the mail or the contacts), seen by the members of their organisation only. The name shown is the account's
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
import { ChatDecorationId } from './chat-decorations.ts';

const SPEC = 'specs/api/chat-profile.md';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/** Largest photo upload, before resizing. */
export const CHAT_PHOTO_MAX_BYTES = 5 * 1024 * 1024;
/** Most pixels of an uploaded photo (width x height). */
export const CHAT_PHOTO_MAX_PIXELS = 24_000_000;
/** Side of the stored photo: a square JPEG. */
export const CHAT_PHOTO_SIZE = 256;

/** Longest custom status text, in characters (graphemes), once trimmed. */
export const CHAT_STATUS_TEXT_MAX = 100;
/** Longest job title, in characters (graphemes), once trimmed. */
export const CHAT_JOB_TITLE_MAX = 60;
/** Furthest end of a custom status, in days from now. */
export const CHAT_STATUS_MAX_DAYS = 365;

/**
 * A custom status: a short text, one emoji, and when it ends (null: until changed). At least one of `text` and
 * `emoji` is set. Once `expiresAt` is past, the server no longer returns it (null instead).
 */
export const ChatCustomStatus = z.object({
  /** Empty when the status is an emoji only. */
  text: z.string(),
  emoji: z.string().nullable(),
  /** ISO 8601 instant. */
  expiresAt: z.string().nullable(),
});
export type ChatCustomStatus = z.infer<typeof ChatCustomStatus>;

/** What the chat shows of a member besides their name. */
export const ChatProfile = z.object({
  userId: z.string(),
  /** `/api/chat/photos/<userId>?v=<version>`, a new URL each time the photo changes; null: no photo. */
  photoUrl: z.string().nullable(),
  /** The current custom status; null: none or expired. Always sent by the server. */
  customStatus: ChatCustomStatus.nullable().optional(),
  /** The job title ("Manager"); null: none. Always sent by the server. */
  jobTitle: z.string().nullable().optional(),
  /** The decoration worn around the photo (specs/api/chat-decorations.md); null: none. Always sent by the server. */
  decoration: ChatDecorationId.nullable().optional(),
});
export type ChatProfile = z.infer<typeof ChatProfile>;

/** chat.updateProfile body: a field left out stays as it is, null clears it. */
export const ChatProfileUpdate = z
  .object({
    customStatus: z
      .object({
        text: z.string().max(1000).optional(),
        emoji: z.string().max(64).nullable().optional(),
        expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
      })
      .nullable()
      .optional(),
    jobTitle: z.string().max(1000).nullable().optional(),
  })
  .refine((b) => b.customStatus !== undefined || b.jobTitle !== undefined, 'Nothing to update');
export type ChatProfileUpdate = z.infer<typeof ChatProfileUpdate>;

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
    /** The raw image, sent with `Content-Type: image/jpeg` or `image/png` (415 otherwise). */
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
  {
    id: 'chat.updateProfile',
    method: 'PATCH',
    path: '/api/chat/profile',
    auth: 'session',
    body: ChatProfileUpdate,
    responses: {
      200: z.object({ profile: ChatProfile }),
      /** `code` set for the checks the schema cannot make (see the spec). */
      400: ErrorBody.extend({ code: z.string().optional() }),
      401: ErrorBody,
      404: CodedErrorBody,
    },
    spec: `${SPEC}#chatupdateprofile`,
  },
  {
    id: 'chat.deletePhoto',
    method: 'DELETE',
    path: '/api/chat/profile/photo',
    auth: 'session',
    responses: { 200: OkBody, 401: ErrorBody, 404: CodedErrorBody },
    spec: `${SPEC}#chatdeletephoto`,
  },
]);
