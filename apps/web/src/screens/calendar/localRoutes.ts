// Calendar routes that are not in the contract yet, asked of Theroxat on issue #49 ([noe] DEMANDE, agenda 2e tour).
// Same style as `screens/contacts/routes.ts`: once they exist in `@plimail/contract`, delete this file.
import { Calendar, defineRoutes, ErrorBody, Invitation, InvitationConflict } from '@plimail/contract';
import { z } from 'zod';

const SPEC = 'specs/api/calendar.md';
const Coded = ErrorBody.extend({ code: z.string().optional() });
const Ok = z.object({ ok: z.literal(true) });
const IdParams = z.object({ id: z.string() });

/** The invitation a mail carries (iMIP), with what the card needs beyond `Invitation`. */
export const MessageInvitation = Invitation.extend({
  conflicts: z.array(InvitationConflict),
  /** iMIP method of the latest message about this event. */
  method: z.enum(['REQUEST', 'CANCEL', 'REPLY']),
  /** A REQUEST that changes one already received (higher SEQUENCE). */
  updated: z.boolean(),
  /** The start before the change, when `updated`. */
  previousStart: z.string().nullable(),
  /** For a REPLY: who answered, with what. */
  replier: z.object({ name: z.string().nullable(), email: z.string(), status: z.string() }).nullable(),
});

export const localCalendarRoutes = defineRoutes([
  {
    id: 'calendar.getMessageInvitation',
    method: 'GET',
    path: '/api/calendar/invitations/by-message/:id',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ invitation: MessageInvitation.nullable() }),
      401: ErrorBody,
      404: ErrorBody,
    },
    spec: `${SPEC}#calendargetmessageinvitation`,
  },
  {
    id: 'calendar.addInvitation',
    method: 'POST',
    path: '/api/calendar/invitations/add',
    auth: 'session',
    body: z.object({
      uid: z.string(),
      recurrenceId: z.string().nullable().optional(),
      calendarId: z.string().optional(),
    }),
    responses: {
      200: z.object({ ok: z.literal(true), eventId: z.string() }),
      400: Coded,
      401: ErrorBody,
      404: Coded,
    },
    spec: `${SPEC}#calendaraddinvitation`,
  },
  {
    id: 'calendar.createCalendar',
    method: 'POST',
    path: '/api/calendar/calendars',
    auth: 'session',
    body: z.object({ accountId: z.string(), name: z.string().min(1).max(200), color: z.string().optional() }),
    responses: { 200: Calendar, 400: Coded, 401: ErrorBody, 403: Coded, 404: ErrorBody, 502: ErrorBody },
    spec: `${SPEC}#calendarcreatecalendar`,
  },
  {
    id: 'calendar.deleteCalendar',
    method: 'DELETE',
    path: '/api/calendar/calendars/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: Ok, 401: ErrorBody, 403: Coded, 404: ErrorBody, 502: ErrorBody },
    spec: `${SPEC}#calendardeletecalendar`,
  },
  {
    id: 'calendar.subscribeIcs',
    method: 'POST',
    path: '/api/calendar/subscriptions',
    auth: 'session',
    body: z.object({
      url: z.string().url(),
      name: z.string().max(200).optional(),
      color: z.string().optional(),
    }),
    responses: { 200: Calendar, 400: Coded, 401: ErrorBody, 502: ErrorBody },
    spec: `${SPEC}#calendarsubscribeics`,
  },
]);

/** Calendar sharing, asked of Theroxat on issue #49 ([noe] DEMANDE, partage d'agenda). */
export const Permission = z.enum(['read', 'write']);
export const Share = z.object({
  id: z.string(),
  /** An account of this instance, or just an address (an invitation by mail). */
  kind: z.enum(['user', 'email']),
  email: z.string(),
  name: z.string().nullable(),
  permission: Permission,
  /** `pending`: the person has not accepted yet. */
  status: z.enum(['active', 'pending']),
});
export const PublicLink = z.object({ url: z.string(), createdAt: z.string() });
export const SharedWithMe = z.object({
  /** The id of the share. */
  id: z.string(),
  calendarId: z.string(),
  name: z.string(),
  color: z.string(),
  ownerName: z.string().nullable(),
  ownerEmail: z.string(),
  permission: Permission,
  status: z.enum(['active', 'pending']),
});

export const shareRoutes = defineRoutes([
  {
    id: 'calendar.listShares',
    method: 'GET',
    path: '/api/calendar/calendars/:id/shares',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ shares: z.array(Share), publicLink: PublicLink.nullable() }),
      401: ErrorBody,
      403: Coded,
      404: ErrorBody,
    },
    spec: `${SPEC}#calendarlistshares`,
  },
  {
    id: 'calendar.addShare',
    method: 'POST',
    path: '/api/calendar/calendars/:id/shares',
    auth: 'session',
    params: IdParams,
    body: z.object({ email: z.string(), permission: Permission }),
    responses: {
      200: Share,
      400: Coded,
      401: ErrorBody,
      403: Coded,
      404: ErrorBody,
      409: Coded,
      502: ErrorBody,
    },
    spec: `${SPEC}#calendaraddshare`,
  },
  {
    id: 'calendar.updateShare',
    method: 'PATCH',
    path: '/api/calendar/calendars/:id/shares/:shareId',
    auth: 'session',
    params: z.object({ id: z.string(), shareId: z.string() }),
    body: z.object({ permission: Permission }),
    responses: { 200: Share, 401: ErrorBody, 403: Coded, 404: ErrorBody, 502: ErrorBody },
    spec: `${SPEC}#calendarupdateshare`,
  },
  {
    id: 'calendar.removeShare',
    method: 'DELETE',
    path: '/api/calendar/calendars/:id/shares/:shareId',
    auth: 'session',
    params: z.object({ id: z.string(), shareId: z.string() }),
    responses: { 200: Ok, 401: ErrorBody, 403: Coded, 404: ErrorBody, 502: ErrorBody },
    spec: `${SPEC}#calendarremoveshare`,
  },
  {
    id: 'calendar.createPublicLink',
    method: 'PUT',
    path: '/api/calendar/calendars/:id/public-link',
    auth: 'session',
    params: IdParams,
    responses: { 200: PublicLink, 401: ErrorBody, 403: Coded, 404: ErrorBody },
    spec: `${SPEC}#calendarcreatepubliclink`,
  },
  {
    id: 'calendar.revokePublicLink',
    method: 'DELETE',
    path: '/api/calendar/calendars/:id/public-link',
    auth: 'session',
    params: IdParams,
    responses: { 200: Ok, 401: ErrorBody, 403: Coded, 404: ErrorBody },
    spec: `${SPEC}#calendarrevokepubliclink`,
  },
  {
    id: 'calendar.listSharedWithMe',
    method: 'GET',
    path: '/api/calendar/shared-with-me',
    auth: 'session',
    responses: { 200: z.object({ calendars: z.array(SharedWithMe) }), 401: ErrorBody },
    spec: `${SPEC}#calendarlistsharedwithme`,
  },
  {
    id: 'calendar.answerShare',
    method: 'POST',
    path: '/api/calendar/shared-with-me/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({ accept: z.boolean() }),
    responses: { 200: Ok, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#calendaranswershare`,
  },
  {
    id: 'calendar.leaveShare',
    method: 'DELETE',
    path: '/api/calendar/shared-with-me/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: Ok, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#calendarleaveshare`,
  },
  {
    id: 'calendar.shareTargets',
    method: 'GET',
    path: '/api/calendar/share-targets',
    auth: 'session',
    query: z.object({ q: z.string() }),
    responses: {
      200: z.object({ users: z.array(z.object({ name: z.string().nullable(), email: z.string() })) }),
      401: ErrorBody,
    },
    spec: `${SPEC}#calendarsharetargets`,
  },
]);

export const shRoutes = {
  list: shareRoutes[0],
  add: shareRoutes[1],
  update: shareRoutes[2],
  remove: shareRoutes[3],
  createLink: shareRoutes[4],
  revokeLink: shareRoutes[5],
  sharedWithMe: shareRoutes[6],
  answer: shareRoutes[7],
  leave: shareRoutes[8],
  targets: shareRoutes[9],
};
export type ShareT = z.output<typeof Share>;
export type PublicLinkT = z.output<typeof PublicLink>;
export type SharedWithMeT = z.output<typeof SharedWithMe>;

export const calRoutes = {
  messageInvitation: localCalendarRoutes[0],
  addInvitation: localCalendarRoutes[1],
  createCalendar: localCalendarRoutes[2],
  deleteCalendar: localCalendarRoutes[3],
  subscribeIcs: localCalendarRoutes[4],
};

export type MessageInvitationT = z.output<typeof MessageInvitation>;
