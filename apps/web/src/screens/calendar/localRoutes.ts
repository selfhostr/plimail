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

/** Recurrence beyond the contract's `{freq, interval, until, count}`, asked of Theroxat on issue #49 ([noe] DEMANDE, récurrence). */
const RecurDay = z.enum(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']);
export const WireRuleT = z.object({
  freq: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']),
  interval: z.number().int().min(1).max(1000),
  /** `n` is the Nth weekday of the month (1 to 4, or -1 for the last), null for a plain weekday. */
  byDay: z.array(z.object({ n: z.number().int().nullable(), day: RecurDay })).optional(),
  byMonthDay: z.array(z.number().int()).optional(),
  count: z.number().int().min(1).max(10000).nullish(),
  until: z.string().nullish(),
});
export const SeriesException = z.object({
  recurrenceId: z.string(),
  kind: z.enum(['cancelled', 'moved', 'edited']),
  summary: z.string(),
  /** The slot the occurrence had in the series (instants, or `YYYY-MM-DD` when all-day). */
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  /** Where a moved or edited occurrence is now. */
  newStart: z.string().nullable(),
});

export const recurrenceRoutes = defineRoutes([
  {
    id: 'calendar.recurrenceSupport',
    method: 'GET',
    path: '/api/calendar/recurrence-support',
    auth: 'session',
    responses: {
      200: z.object({ rules: z.boolean(), following: z.boolean(), exceptions: z.boolean() }),
      401: ErrorBody,
    },
    spec: `${SPEC}#calendarrecurrencesupport`,
  },
  {
    id: 'calendar.getEventRecurrence',
    method: 'GET',
    path: '/api/calendar/events/:eventId/recurrence',
    auth: 'session',
    params: z.object({ eventId: z.string() }),
    responses: {
      200: z.object({ rule: WireRuleT.nullable(), exceptions: z.array(SeriesException) }),
      401: ErrorBody,
      404: ErrorBody,
    },
    spec: `${SPEC}#calendargeteventrecurrence`,
  },
  {
    id: 'calendar.setEventRecurrence',
    method: 'PUT',
    path: '/api/calendar/events/:eventId/recurrence',
    auth: 'session',
    params: z.object({ eventId: z.string() }),
    body: z.object({
      rule: WireRuleT.nullable(),
      scope: z.string().optional(),
      recurrenceId: z.string().nullish(),
    }),
    responses: {
      200: Ok,
      400: Coded,
      401: ErrorBody,
      403: Coded,
      404: ErrorBody,
      409: Coded,
      502: ErrorBody,
      503: Coded,
    },
    spec: `${SPEC}#calendarseteventrecurrence`,
  },
]);

export const recRoutes = {
  support: recurrenceRoutes[0],
  get: recurrenceRoutes[1],
  set: recurrenceRoutes[2],
};
export type SeriesExceptionT = z.output<typeof SeriesException>;
export type SupportT = z.output<(typeof recurrenceRoutes)[0]['responses'][200]>;

/** Importing and exporting an agenda as .ics, asked of Theroxat on issue #49 ([noe] DEMANDE, import et export ICS). */
export const ImportItem = z.object({
  uid: z.string(),
  summary: z.string(),
  /** An instant, or `YYYY-MM-DD` for an all-day event. */
  start: z.string(),
  allDay: z.boolean(),
  recurring: z.boolean(),
  /** An event with this UID is already in the calendar. */
  duplicate: z.boolean(),
});
export const ImportReport = z.object({
  /** True for the preview: nothing was written, `created` is what the import would create. */
  dryRun: z.boolean(),
  /** The events of the file (a series counts once). */
  total: z.number().int(),
  created: z.number().int(),
  /** Skipped because an event with the same UID is already there. */
  skipped: z.number().int(),
  failed: z.array(z.object({ summary: z.string(), reason: z.string() })),
  /** At most the first 50 events of the file. */
  items: z.array(ImportItem),
});

export const icsRoutes = defineRoutes([
  {
    id: 'calendar.importIcs',
    method: 'POST',
    path: '/api/calendar/calendars/:id/import',
    auth: 'session',
    params: IdParams,
    body: z.object({ ics: z.string().max(5_000_000), dryRun: z.boolean() }),
    responses: {
      200: ImportReport,
      400: Coded,
      401: ErrorBody,
      403: Coded,
      404: ErrorBody,
      413: ErrorBody,
      502: ErrorBody,
      503: Coded,
    },
    spec: `${SPEC}#calendarimportics`,
  },
  {
    id: 'calendar.exportIcs',
    method: 'GET',
    path: '/api/calendar/calendars/:id/export',
    auth: 'session',
    params: IdParams,
    responses: { 200: z.string(), 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#calendarexportics`,
  },
]);

export const icsRoute = { import: icsRoutes[0], export: icsRoutes[1] };
export type ImportReportT = z.output<typeof ImportReport>;
