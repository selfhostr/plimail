// Team chat presence: the status each member shows to the others of their organisation (online, away,
// do-not-disturb, offline), chosen by the member or worked out by the server from their sockets and their
// calendar. Behaviour: specs/api/chat-presence.md.
import { z } from 'zod';
import { CodedErrorBody, ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/chat-presence.md';

export const ChatPresenceStatus = z.enum(['online', 'away', 'dnd', 'offline']);
export type ChatPresenceStatus = z.infer<typeof ChatPresenceStatus>;

/**
 * Where a status comes from: `manual` the member chose it, `calendar` an event of their calendar is in progress
 * (do-not-disturb), `auto` their open sockets (online with one, offline without).
 */
export const ChatPresenceSource = z.enum(['manual', 'auto', 'calendar']);
export type ChatPresenceSource = z.infer<typeof ChatPresenceSource>;

/** The status a member shows, as the other members of the organisation see it. */
export const ChatPresence = z.object({
  userId: z.string(),
  status: ChatPresenceStatus,
  source: ChatPresenceSource,
});
export type ChatPresence = z.infer<typeof ChatPresence>;

/** The caller's own presence settings and what they show now. */
export const ChatPresenceSettings = z.object({
  /** The status the member chose; null: automatic. */
  status: ChatPresenceStatus.nullable(),
  /** Show do-not-disturb while an event of the member's calendar is in progress. On by default. */
  calendarDnd: z.boolean(),
  effective: ChatPresence,
});
export type ChatPresenceSettings = z.infer<typeof ChatPresenceSettings>;

export const chatPresenceRoutes = defineRoutes([
  {
    id: 'chat.presence',
    method: 'GET',
    path: '/api/chat/presence',
    auth: 'session',
    responses: {
      200: z.object({ presence: z.array(ChatPresence) }),
      401: ErrorBody,
      404: CodedErrorBody,
    },
    spec: `${SPEC}#chatpresence`,
  },
  {
    id: 'chat.presenceSettings',
    method: 'GET',
    path: '/api/chat/presence/settings',
    auth: 'session',
    responses: { 200: ChatPresenceSettings, 401: ErrorBody, 404: CodedErrorBody },
    spec: `${SPEC}#chatpresencesettings`,
  },
  {
    id: 'chat.updatePresenceSettings',
    method: 'PATCH',
    path: '/api/chat/presence/settings',
    auth: 'session',
    body: z
      .object({ status: ChatPresenceStatus.nullable().optional(), calendarDnd: z.boolean().optional() })
      .refine((b) => b.status !== undefined || b.calendarDnd !== undefined, 'Nothing to update'),
    responses: { 200: ChatPresenceSettings, 400: ErrorBody, 401: ErrorBody, 404: CodedErrorBody },
    spec: `${SPEC}#chatupdatepresencesettings`,
  },
]);
