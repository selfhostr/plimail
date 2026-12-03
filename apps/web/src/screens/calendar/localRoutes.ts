// Calendar routes that are not in the contract yet, asked of Theroxat on issue #49 ([noe] DEMANDE, agenda 2e tour).
// Same style as `screens/contacts/routes.ts`: once they exist in `@plimail/contract`, delete this file.
import {
  Calendar,
  calendarRoutes,
  defineRoutes,
  ErrorBody,
  Invitation,
  InvitationConflict,
  PublicLink,
  type RecurrenceSupport,
  SeriesException,
  Share,
  SharedWithMe,
  SharePermission,
  WireRule,
} from '@plimail/contract';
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

/** Calendar sharing: in the contract since the API implemented it (`calendar.listShares` and the routes after it). */
export const Permission = SharePermission;
export { PublicLink, Share, SharedWithMe };

const sharing = (id: string) => {
  const route = calendarRoutes.find((r) => r.id === id);
  if (!route) throw new Error(`calendar route ${id} is missing from the contract`);
  return route;
};
export const shRoutes = {
  list: sharing('calendar.listShares') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.listShares' }
  >,
  add: sharing('calendar.addShare') as Extract<(typeof calendarRoutes)[number], { id: 'calendar.addShare' }>,
  update: sharing('calendar.updateShare') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.updateShare' }
  >,
  remove: sharing('calendar.removeShare') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.removeShare' }
  >,
  createLink: sharing('calendar.createPublicLink') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.createPublicLink' }
  >,
  revokeLink: sharing('calendar.revokePublicLink') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.revokePublicLink' }
  >,
  sharedWithMe: sharing('calendar.listSharedWithMe') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.listSharedWithMe' }
  >,
  answer: sharing('calendar.answerShare') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.answerShare' }
  >,
  leave: sharing('calendar.leaveShare') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.leaveShare' }
  >,
  targets: sharing('calendar.shareTargets') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.shareTargets' }
  >,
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

/** Recurrence beyond `{freq, interval, until, count}`: in the contract since the API implemented it. */
export const WireRuleT = WireRule;
export { SeriesException };

const recurrence = (id: string) => {
  const route = calendarRoutes.find((r) => r.id === id);
  if (!route) throw new Error(`calendar route ${id} is missing from the contract`);
  return route;
};
export const recRoutes = {
  support: recurrence('calendar.recurrenceSupport') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.recurrenceSupport' }
  >,
  get: recurrence('calendar.getEventRecurrence') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.getEventRecurrence' }
  >,
  set: recurrence('calendar.setEventRecurrence') as Extract<
    (typeof calendarRoutes)[number],
    { id: 'calendar.setEventRecurrence' }
  >,
};
export type SeriesExceptionT = z.output<typeof SeriesException>;
export type SupportT = z.output<typeof RecurrenceSupport>;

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
