import { z } from 'zod';
import {
  BinaryBody,
  CaldavReadOnlyBody,
  CreateHeaders,
  CreateRefusedBody,
  conditionalHeaders,
  ErrorBody,
  etagHeader,
  NoBody,
  SmtpDisabledBody,
} from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/calendar.md';

const Uuid = z.string();
/** A message id the server looks up in a uuid column: refused here rather than by Postgres. */
const MessageId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const IsoInstant = z.string();
const Partstat = z.enum(['ACCEPTED', 'DECLINED', 'TENTATIVE']);

/** Error body that may carry a machine code the front switches on. */
export const CodedError = ErrorBody.extend({ code: z.string().optional() });

export const CalendarAccount = z.object({
  id: Uuid,
  name: z.string(),
  serverUrl: z.string(),
  username: z.string(),
  intervalMin: z.number().int(),
  lastSyncAt: IsoInstant.nullable(),
  lastError: z.string().nullable(),
  calendarCount: z.number().int(),
  eventCount: z.number().int(),
  /** False when the reminders of all its calendars are switched off. */
  reminders: z.boolean(),
});

export const MailAccountForCalendar = z.object({
  id: Uuid,
  email: z.string(),
  host: z.string(),
  username: z.string(),
  connected: z.boolean(),
});

/**
 * How a calendar subscribed to by URL (`calendar.subscribeIcs`) is kept up to date. The URL itself is not
 * sent back: it may hold a private token.
 */
export const CalendarSubscription = z.object({
  /** The host of the feed. */
  host: z.string(),
  /** The last fetch that succeeded (the feed read, or unchanged since). */
  lastRefreshAt: IsoInstant.nullable(),
  /** Why the last fetch failed; null once one succeeds. The events of the last good fetch are kept. */
  lastError: z.string().nullable(),
  /** When the server fetches it next (later after each failure in a row). */
  nextRefreshAt: IsoInstant.nullable(),
});

/**
 * The fixed palette of the apps, `#rrggbb`: the presets a calendar is coloured with, and the only colours an
 * event may wear of its own (minus those of the user's other calendars, see `Calendar.eventColors`).
 */
export const CALENDAR_COLORS = [
  '#4b6bff',
  '#2fd17c',
  '#f2b033',
  '#ef5b5b',
  '#a36bff',
  '#2cc4d6',
  '#ff7ab8',
  '#c9cdd3',
] as const;

export const Calendar = z.object({
  id: Uuid,
  accountId: Uuid,
  accountName: z.string(),
  name: z.string(),
  serverName: z.string(),
  displayName: z.string().nullable(),
  ignored: z.boolean(),
  color: z.string(),
  visible: z.boolean(),
  readOnly: z.boolean(),
  /**
   * The calendar's own reminders switch (push, WebSocket, the page's toast); they ring only when
   * `accountReminders` is on too. Absent on a subscribed or shared calendar: it has no reminders to switch.
   */
  reminders: z.boolean().optional(),
  /** Whether the reminders of the whole CalDAV account of this calendar are on (`calendar.updateAccount`). */
  accountReminders: z.boolean().optional(),
  /** Only on a calendar subscribed to by URL: always `readOnly`, its own account (`accountId` is its id). */
  subscription: CalendarSubscription.optional(),
  /**
   * On `calendar.listCalendars`: the colours an event of this calendar may be given, in palette order
   * (`CALENDAR_COLORS` minus the colours of the user's other calendars). Any other is refused with 400.
   */
  eventColors: z.array(z.string()).optional(),
});

export const Person = z.object({
  name: z.string().nullable(),
  email: z.string().nullable(),
});

export const Attendee = Person.extend({ status: z.string().nullable() });

export const Recurrence = z.object({
  freq: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']),
  interval: z.number().int(),
  until: z.string().nullable(),
  count: z.number().int().nullable(),
});

/** One expanded occurrence. Timed: UTC ISO instants. All-day: `YYYY-MM-DD`, exclusive end. */
export const Occurrence = z.object({
  id: z.string(),
  eventId: Uuid,
  calendarId: Uuid,
  readOnly: z.boolean(),
  summary: z.string(),
  location: z.string().nullable(),
  description: z.string().nullable(),
  url: z.string().nullable(),
  allDay: z.boolean(),
  start: z.string(),
  end: z.string(),
  timezone: z.string().nullable(),
  status: z.string().nullable(),
  organizer: Person.nullable(),
  attendees: z.array(Attendee),
  /** Guests of this event came with an imported file: they are told of no change and no cancellation. */
  guestsImported: z.boolean().optional(),
  reminderMinutes: z.number().int().nullable(),
  /** The event's own colour (iCalendar COLOR, RFC 7986) as `#rrggbb`; null: it wears its calendar's. */
  color: z.string().nullable(),
  recurrenceId: z.string().nullable(),
  isRecurring: z.boolean(),
  recurrence: Recurrence.nullable(),
  recurrenceCustom: z.boolean(),
  organizerIsMe: z.boolean(),
  myStatus: z.string().nullable(),
});

export const SearchOccurrence = Occurrence.extend({ upcoming: z.boolean() });

/** One reminder of one occurrence (`calendar.dueReminders`). */
export const DueReminder = z.object({
  /** `<eventId>|<recurrenceId or empty>|<minute of at since the epoch>`: what dismissing and snoozing are keyed on. */
  key: z.string(),
  eventId: Uuid,
  calendarId: Uuid,
  recurrenceId: z.string().nullable(),
  summary: z.string(),
  location: z.string().nullable(),
  allDay: z.boolean(),
  /** As in Occurrence: a UTC instant, or a plain date for an all-day event (end exclusive). */
  start: z.string(),
  end: z.string(),
  /** The UTC instant the reminder is due. */
  at: IsoInstant,
});

/**
 * One reminder of an event as the web edits it (`calendar.getEventReminders`): minutes before the start
 * (a VALARM `TRIGGER:-PT<n>M`), or a UTC instant (`TRIGGER;VALUE=DATE-TIME`).
 */
export const Reminder = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('relative'), minutes: z.number().int().min(0).max(100000) })
    .meta({ id: 'ReminderRelative' }),
  z.object({ kind: z.literal('absolute'), at: IsoInstant }).meta({ id: 'ReminderAbsolute' }),
]);

/** The default reminders of one calendar (`calendar.listReminderDefaults`), relative ones only. */
export const ReminderDefaults = z.object({ calendarId: Uuid, reminders: z.array(Reminder) });

export const InvitationConflict = z.object({ summary: z.string(), start: z.string(), end: z.string() });

export const Invitation = z.object({
  key: z.string(),
  uid: z.string(),
  recurrenceId: z.string().nullable(),
  sequence: z.number().int(),
  source: z.enum(['mail', 'calendar']),
  status: z.enum(['NEEDS-ACTION', 'ACCEPTED', 'DECLINED', 'TENTATIVE']),
  answeredAt: IsoInstant.nullable(),
  summary: z.string(),
  location: z.string().nullable(),
  description: z.string().nullable(),
  allDay: z.boolean(),
  start: z.string(),
  end: z.string(),
  timezone: z.string().nullable(),
  isRecurring: z.boolean(),
  organizer: Person,
  invitedAs: z.string(),
  messageId: Uuid.nullable(),
  messageIds: z.array(Uuid),
  accountId: Uuid.nullable(),
  accountEmail: z.string().nullable(),
  accountName: z.string().nullable(),
  eventId: Uuid.nullable(),
  calendarId: Uuid.nullable(),
  readOnly: z.boolean(),
  /**
   * False when nothing vouches that the mail comes from the ORGANIZER (for a REPLY: from the attendee it answers
   * for). To be said in words; such a mail never revises, cancels or takes over a known meeting by itself.
   */
  verified: z.boolean(),
});

export const PendingInvitation = Invitation.extend({ conflicts: z.array(InvitationConflict) });

/** The invitation one mail carries (iMIP), with what its card shows beyond `Invitation`. */
export const MessageInvitation = PendingInvitation.extend({
  /** iMIP method of this mail. */
  method: z.enum(['REQUEST', 'CANCEL', 'REPLY']),
  /** A REQUEST that changes one already received (a higher SEQUENCE than an earlier copy). */
  updated: z.boolean(),
  /** The start of the earlier revision, when `updated`. */
  previousStart: z.string().nullable(),
  /**
   * What the calendar's own copy still holds when it is of an older revision than this mail (it follows only when
   * the person answers again); null when there is no copy or it is current. Absent from an older server.
   */
  agendaHas: z
    .object({ start: z.string(), end: z.string(), location: z.string().nullable() })
    .nullable()
    .optional(),
  /** For a REPLY: who answered, with what. */
  replier: z.object({ name: z.string().nullable(), email: z.string(), status: z.string() }).nullable(),
});

/** Options the front adds to every write that may send mail. */
const MailOptions = {
  lang: z.string().optional(),
  timezone: z.string().optional(),
  mailLabels: z.record(z.string(), z.string()).optional(),
};

/** What a write that may mail invitations adds to `{ ok: true }`. */
const MailResult = {
  invitesSent: z.number().int().optional(),
  inviteError: z.string().optional(),
  inviteErrorCode: z.string().optional(),
};

export const EventRecurrenceInput = z.object({
  freq: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']),
  interval: z.number().int().min(1).max(1000).nullish(),
  until: z.string().nullish(),
  count: z.number().int().min(1).max(10000).nullish(),
});

// `timezone` is both the event's zone and the zone the mail's "when" line is written in.
const EventFields = {
  ...MailOptions,
  summary: z.string().max(1000).optional(),
  location: z.string().max(100000).nullable().optional(),
  description: z.string().max(100000).nullable().optional(),
  allDay: z.boolean().optional(),
  start: z.string().optional(),
  end: z.string().optional(),
  timezone: z.string().nullish(),
  recurrence: EventRecurrenceInput.nullable().optional(),
  attendees: z
    .array(z.object({ email: z.string(), name: z.string().nullish() }))
    .max(200)
    .optional(),
  reminderMinutes: z.number().int().min(0).max(100000).nullable().optional(),
  /**
   * `#rrggbb` of `Calendar.eventColors` of the event's calendar (after a move, the new one); null: the calendar's
   * colour again; absent: unchanged. Another colour is refused with 400 `color_unavailable`.
   */
  color: z.string().nullable().optional(),
};

export const CreateEventBody = z.object({ calendarId: Uuid, ...EventFields });
export const UpdateEventBody = z.object({
  ...EventFields,
  /** `this`, `following` or `all` (absent); anything else is refused with 400 `scope_unsupported`. */
  scope: z.string().optional(),
  recurrenceId: z.string().nullish(),
  /** Another calendar of the same account; one of another account is refused with 400 `other_account`. */
  calendarId: Uuid.optional(),
});

const IdParams = z.object({ id: Uuid });
const EventParams = z.object({ eventId: Uuid });
const Ok = z.object({ ok: z.literal(true) });
const NotFound = ErrorBody;

export const SharePermission = z.enum(['read', 'write']);
export const Share = z.object({
  id: Uuid,
  /** An account of this instance, or just an address (an invitation by mail). */
  kind: z.enum(['user', 'email']),
  email: z.string(),
  name: z.string().nullable(),
  permission: SharePermission,
  /** `pending`: the person has not accepted yet. */
  status: z.enum(['active', 'pending']),
  /** Somebody else proved this address after the person the calendar is shared with (`calendar.updateShare` `toNewHolder`). */
  newHolder: z.object({ name: z.string().nullable() }).optional(),
});
export const PublicLink = z.object({ url: z.string(), createdAt: IsoInstant });
export const SharedWithMe = z.object({
  /** The id of the share. */
  id: Uuid,
  calendarId: Uuid,
  name: z.string(),
  color: z.string(),
  ownerName: z.string().nullable(),
  /** An address the owner proved, else their user name (`ownerEmailVerified` false), which may look like one. */
  ownerEmail: z.string(),
  ownerEmailVerified: z.boolean().optional(),
  permission: SharePermission,
  status: z.enum(['active', 'pending']),
});
export const ShareTarget = z.object({ name: z.string().nullable(), email: z.string() });
export const WeekDay = z.enum(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']);
/** The whole RRULE of a series as the web edits it. `byDay[].n`: the Nth such day of the month (1 to 4, or -1 for the last). */
export const WireRule = z.object({
  freq: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']),
  interval: z.number().int().min(1).max(1000),
  byDay: z.array(z.object({ n: z.number().int().nullable(), day: WeekDay })).optional(),
  byMonthDay: z.array(z.number().int()).optional(),
  count: z.number().int().min(1).max(10_000).nullish(),
  /** `YYYY-MM-DD`, the last day the series may occur on. */
  until: z.string().nullish(),
});
/** An occurrence of a series that was cancelled (EXDATE), moved or edited (an override). */
export const SeriesException = z.object({
  recurrenceId: z.string(),
  kind: z.enum(['cancelled', 'moved', 'edited']),
  summary: z.string(),
  /** The original slot (the EXDATE or RECURRENCE-ID): UTC ISO instants, or `YYYY-MM-DD` for an all-day event. */
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  /** Where a moved occurrence is now. */
  newStart: z.string().nullable(),
});
/** What the server accepts of the recurrence the web can edit; a 404 reads as nothing. */
/** One event of an imported .ics file, as the import dialog lists it. */
export const ImportItem = z.object({
  uid: z.string(),
  summary: z.string(),
  /** An instant (ISO, UTC), or `YYYY-MM-DD` for an all-day event. */
  start: z.string(),
  allDay: z.boolean(),
  recurring: z.boolean(),
  /** An event with this UID is already in the calendar. */
  duplicate: z.boolean(),
});
export const ImportReport = z.object({
  /** True for the preview: nothing was written, `created` is what the import would create. */
  dryRun: z.boolean(),
  /** The events of the file (a series with its exceptions counts once). */
  total: z.number().int(),
  created: z.number().int(),
  /** Skipped because an event with the same UID is already there. */
  skipped: z.number().int(),
  failed: z.array(z.object({ summary: z.string(), reason: z.string() })),
  /** At most the first 50 readable events of the file. */
  items: z.array(ImportItem),
});

export const RecurrenceSupport = z.object({
  rules: z.boolean(),
  following: z.boolean(),
  exceptions: z.boolean(),
});

export const calendarRoutes = defineRoutes([
  {
    id: 'calendar.listAccounts',
    method: 'GET',
    path: '/api/calendar/accounts',
    auth: 'session',
    responses: { 200: z.array(CalendarAccount), 401: ErrorBody },
    spec: `${SPEC}#calendarlistaccounts`,
  },
  {
    id: 'calendar.addAccount',
    method: 'POST',
    path: '/api/calendar/accounts',
    auth: 'session',
    body: z.object({
      serverUrl: z.string().optional(),
      username: z.string().optional(),
      password: z.string().optional(),
      name: z.string().optional(),
      intervalMin: z.number().optional(),
      mailAccountId: Uuid.optional(),
      /**
       * The mail account's password typed again: needed (code `mail_password_confirm`) when the server is an SRV
       * target outside the mail domain. Checked against the stored one, never sent anywhere.
       */
      confirmPassword: z.string().max(1000).optional(),
    }),
    responses: { 200: CalendarAccount, 400: CodedError, 401: ErrorBody, 404: NotFound, 429: ErrorBody },
    spec: `${SPEC}#calendaraddaccount`,
  },
  {
    id: 'calendar.listMailAccounts',
    method: 'GET',
    path: '/api/calendar/mail-accounts',
    auth: 'session',
    responses: { 200: z.array(MailAccountForCalendar), 401: ErrorBody },
    spec: `${SPEC}#calendarlistmailaccounts`,
  },
  {
    id: 'calendar.addAccountFromMail',
    method: 'POST',
    path: '/api/calendar/accounts/from-mail',
    auth: 'session',
    body: z.object({
      accountId: Uuid,
      serverUrl: z.string().optional(),
      /** As in `calendar.addAccount`. */
      confirmPassword: z.string().max(1000).optional(),
    }),
    responses: { 200: CalendarAccount, 400: CodedError, 401: ErrorBody, 404: NotFound, 429: ErrorBody },
    spec: `${SPEC}#calendaraddaccountfrommail`,
  },
  {
    id: 'calendar.updateAccount',
    method: 'PATCH',
    path: '/api/calendar/accounts/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({
      name: z.string().optional(),
      intervalMin: z.number().optional(),
      password: z.string().optional(),
      /** Turns the reminders of every calendar of the account off or on (a calendar's own switch is kept). */
      reminders: z.boolean().optional(),
    }),
    responses: { 200: CalendarAccount, 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#calendarupdateaccount`,
  },
  {
    id: 'calendar.syncAccount',
    method: 'POST',
    path: '/api/calendar/accounts/:id/sync',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ ok: z.boolean(), error: z.string().optional(), account: CalendarAccount }),
      401: ErrorBody,
      404: NotFound,
      409: ErrorBody,
    },
    spec: `${SPEC}#calendarsyncaccount`,
  },
  {
    /** Signs in to the account's server and looks for its calendars; nothing is saved or synced. */
    id: 'calendar.testAccount',
    method: 'POST',
    path: '/api/calendar/accounts/:id/test',
    auth: 'session',
    params: IdParams,
    /** Without a password, the stored one. */
    body: z.object({ password: z.string().max(1000).optional() }),
    responses: {
      200: z.object({ ok: z.boolean(), error: z.string().optional() }),
      401: ErrorBody,
      404: NotFound,
      429: ErrorBody,
    },
    spec: `${SPEC}#calendartestaccount`,
  },
  {
    id: 'calendar.removeAccount',
    method: 'DELETE',
    path: '/api/calendar/accounts/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: Ok, 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#calendarremoveaccount`,
  },
  {
    id: 'calendar.listCalendars',
    method: 'GET',
    path: '/api/calendar/calendars',
    auth: 'session',
    query: z.object({ all: z.string().optional() }),
    responses: { 200: z.array(Calendar), 401: ErrorBody },
    spec: `${SPEC}#calendarlistcalendars`,
  },
  {
    id: 'calendar.updateCalendar',
    method: 'PATCH',
    path: '/api/calendar/calendars/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({
      visible: z.boolean().optional(),
      color: z.string().optional(),
      displayName: z.string().max(200).nullable().optional(),
      ignored: z.boolean().optional(),
      /** Turns the reminders of this calendar off or on. */
      reminders: z.boolean().optional(),
    }),
    responses: { 200: Calendar, 400: ErrorBody, 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#calendarupdatecalendar`,
  },
  {
    id: 'calendar.createCalendar',
    method: 'POST',
    path: '/api/calendar/calendars',
    auth: 'session',
    // The name is checked after the trim (1..200) by the route, the color against #RRGGBB.
    body: z.object({ accountId: z.string(), name: z.string(), color: z.string().optional() }),
    responses: {
      200: Calendar,
      400: ErrorBody,
      401: ErrorBody,
      403: CodedError,
      404: NotFound,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: `${SPEC}#calendarcreatecalendar`,
  },
  {
    id: 'calendar.deleteCalendar',
    method: 'DELETE',
    path: '/api/calendar/calendars/:id',
    auth: 'session',
    params: IdParams,
    responses: {
      200: Ok,
      401: ErrorBody,
      403: CodedError,
      404: NotFound,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: `${SPEC}#calendardeletecalendar`,
  },
  {
    id: 'calendar.listEvents',
    method: 'GET',
    path: '/api/calendar/events',
    auth: 'session',
    query: z.object({ from: z.string(), to: z.string(), tz: z.string().optional() }),
    responses: {
      /** `truncated`: the calendars hold more occurrences in the window than one answer takes; some are left out. */
      200: z.object({ events: z.array(Occurrence), truncated: z.boolean().optional() }),
      400: ErrorBody,
      401: ErrorBody,
    },
    spec: `${SPEC}#calendarlistevents`,
  },
  {
    id: 'calendar.searchEvents',
    method: 'GET',
    path: '/api/calendar/events/search',
    auth: 'session',
    // Length (2..200) is checked after the trim, by the route.
    query: z.object({ q: z.string(), tz: z.string().optional() }),
    responses: {
      200: z.object({ events: z.array(SearchOccurrence), truncated: z.boolean() }),
      400: ErrorBody,
      401: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#calendarsearchevents`,
  },
  {
    id: 'calendar.createEvent',
    method: 'POST',
    path: '/api/calendar/events',
    auth: 'session',
    headers: CreateHeaders,
    body: CreateEventBody,
    responses: {
      200: z.object({ ok: z.literal(true), eventId: Uuid, ...MailResult }),
      400: CodedError,
      401: ErrorBody,
      403: CodedError,
      404: NotFound,
      409: CreateRefusedBody,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: `${SPEC}#calendarcreateevent`,
  },
  {
    id: 'calendar.dueReminders',
    method: 'GET',
    path: '/api/calendar/reminders/due',
    auth: 'session',
    query: z.object({ from: z.string(), to: z.string(), tz: z.string().optional() }),
    responses: { 200: z.object({ reminders: z.array(DueReminder) }), 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#calendarduereminders`,
  },
  {
    id: 'calendar.getEventReminders',
    method: 'GET',
    path: '/api/calendar/events/:eventId/reminders',
    auth: 'session',
    params: EventParams,
    query: z.object({ recurrenceId: z.string().optional() }),
    responses: { 200: z.object({ reminders: z.array(Reminder) }), 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#calendargeteventreminders`,
  },
  {
    id: 'calendar.setEventReminders',
    method: 'PUT',
    path: '/api/calendar/events/:eventId/reminders',
    auth: 'session',
    params: EventParams,
    body: z.object({
      reminders: z.array(Reminder).max(5),
      /** `this` or `all` (absent); anything else is refused with 400 `scope_unsupported`. */
      scope: z.string().optional(),
      recurrenceId: z.string().nullish(),
    }),
    responses: {
      200: Ok,
      400: CodedError,
      401: ErrorBody,
      403: CodedError,
      404: NotFound,
      409: CodedError,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: `${SPEC}#calendarseteventreminders`,
  },
  {
    id: 'calendar.listReminderDefaults',
    method: 'GET',
    path: '/api/calendar/reminder-defaults',
    auth: 'session',
    responses: { 200: z.object({ defaults: z.array(ReminderDefaults) }), 401: ErrorBody },
    spec: `${SPEC}#calendarlistreminderdefaults`,
  },
  {
    id: 'calendar.setReminderDefaults',
    method: 'PUT',
    path: '/api/calendar/calendars/:id/reminder-defaults',
    auth: 'session',
    params: IdParams,
    body: z.object({ reminders: z.array(Reminder).max(5) }),
    responses: { 200: Ok, 400: ErrorBody, 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#calendarsetreminderdefaults`,
  },
  {
    id: 'calendar.updateEvent',
    method: 'PATCH',
    path: '/api/calendar/events/:eventId',
    auth: 'session',
    params: EventParams,
    body: UpdateEventBody,
    responses: {
      /** `eventId`: the new series a `following` edit split off, where the edited occurrences now are. */
      200: z.object({ ok: z.literal(true), eventId: Uuid.optional(), ...MailResult }),
      400: CodedError,
      401: ErrorBody,
      403: CodedError,
      404: NotFound,
      409: CodedError,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: `${SPEC}#calendarupdateevent`,
  },
  {
    id: 'calendar.recurrenceSupport',
    method: 'GET',
    path: '/api/calendar/recurrence-support',
    auth: 'session',
    responses: { 200: RecurrenceSupport, 401: ErrorBody },
    spec: `${SPEC}#calendarrecurrencesupport`,
  },
  {
    id: 'calendar.getEventRecurrence',
    method: 'GET',
    path: '/api/calendar/events/:eventId/recurrence',
    auth: 'session',
    params: EventParams,
    responses: {
      200: z.object({ rule: WireRule.nullable(), exceptions: z.array(SeriesException) }),
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#calendargeteventrecurrence`,
  },
  {
    id: 'calendar.setEventRecurrence',
    method: 'PUT',
    path: '/api/calendar/events/:eventId/recurrence',
    auth: 'session',
    params: EventParams,
    body: z.object({
      rule: WireRule.nullable(),
      scope: z.string().optional(),
      recurrenceId: z.string().nullish(),
    }),
    responses: {
      200: Ok,
      400: CodedError,
      401: ErrorBody,
      403: CodedError,
      404: NotFound,
      409: CodedError,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: `${SPEC}#calendarseteventrecurrence`,
  },
  {
    id: 'calendar.deleteEvent',
    method: 'DELETE',
    path: '/api/calendar/events/:eventId',
    auth: 'session',
    params: EventParams,
    query: z.object({ scope: z.string().optional(), recurrenceId: z.string().optional() }),
    body: z.object(MailOptions).optional(),
    responses: {
      200: z.object({ ok: z.literal(true), ...MailResult }),
      400: CodedError,
      401: ErrorBody,
      403: CodedError,
      404: NotFound,
      409: CodedError,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: `${SPEC}#calendardeleteevent`,
  },
  {
    id: 'calendar.replyEvent',
    method: 'POST',
    path: '/api/calendar/events/:eventId/reply',
    auth: 'session',
    params: EventParams,
    body: z.object({ status: Partstat, ...MailOptions }),
    responses: {
      /** `unchanged`: it was this answer already, and the organizer knows it. */
      200: z.object({ ok: z.literal(true), unchanged: z.literal(true).optional(), ...MailResult }),
      400: CodedError,
      401: ErrorBody,
      403: CodedError,
      404: NotFound,
      409: CodedError,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: `${SPEC}#calendarreplyevent`,
  },
  {
    id: 'calendar.listInvitations',
    method: 'GET',
    path: '/api/calendar/invitations',
    auth: 'session',
    responses: {
      200: z.object({ invitations: z.array(PendingInvitation), answered: z.array(Invitation) }),
      401: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#calendarlistinvitations`,
  },
  {
    id: 'calendar.getMessageInvitation',
    method: 'GET',
    path: '/api/calendar/invitations/by-message/:id',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ invitation: MessageInvitation.nullable() }),
      401: ErrorBody,
      404: NotFound,
      500: ErrorBody,
    },
    spec: `${SPEC}#calendargetmessageinvitation`,
  },
  {
    id: 'calendar.addInvitation',
    method: 'POST',
    path: '/api/calendar/invitations/add',
    auth: 'session',
    body: z.object({
      uid: z.string().min(1).max(1000),
      recurrenceId: z.string().max(40).nullable().optional(),
      /** The mail whose card the answer is given from (`calendar.getMessageInvitation`), when it is one. */
      messageId: MessageId.optional(),
      calendarId: Uuid.optional(),
    }),
    responses: {
      200: z.object({ ok: z.literal(true), eventId: Uuid, calendarId: Uuid }),
      400: CodedError,
      401: ErrorBody,
      403: CodedError,
      404: CodedError,
      409: CodedError,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: `${SPEC}#calendaraddinvitation`,
  },
  {
    id: 'calendar.replyInvitation',
    method: 'POST',
    path: '/api/calendar/invitations/reply',
    auth: 'session',
    body: z.object({
      uid: z.string().min(1).max(1000),
      recurrenceId: z.string().max(40).nullable().optional(),
      status: Partstat,
      /** The mail whose card the answer is given from (`calendar.getMessageInvitation`), when it is one. */
      messageId: MessageId.optional(),
      calendarId: Uuid.optional(),
      ...MailOptions,
    }),
    responses: {
      200: z.object({
        ok: z.literal(true),
        unchanged: z.literal(true).optional(),
        eventId: Uuid.optional(),
        calendarId: Uuid.optional(),
        noCalendar: z.literal(true).optional(),
        calendarError: z.string().optional(),
        ...MailResult,
      }),
      400: CodedError,
      401: ErrorBody,
      404: CodedError,
      409: CodedError,
      500: ErrorBody,
      502: ErrorBody,
      503: z.union([SmtpDisabledBody, CaldavReadOnlyBody]),
    },
    spec: `${SPEC}#calendarreplyinvitation`,
  },
  // Sharing (specs/api/calendar.md#sharing): stored in Postgres, not on the CalDAV server, which has no
  // sharing standard. A person sees a calendar shared with them from the addresses of their own mail accounts.
  {
    id: 'calendar.listShares',
    method: 'GET',
    path: '/api/calendar/calendars/:id/shares',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ shares: z.array(Share), publicLink: PublicLink.nullable() }),
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#calendarlistshares`,
  },
  {
    id: 'calendar.addShare',
    method: 'POST',
    path: '/api/calendar/calendars/:id/shares',
    auth: 'session',
    params: IdParams,
    body: z.object({ email: z.string(), permission: SharePermission }),
    responses: {
      200: Share,
      400: CodedError,
      401: ErrorBody,
      404: NotFound,
      409: CodedError,
      429: ErrorBody,
    },
    spec: `${SPEC}#calendaraddshare`,
  },
  {
    id: 'calendar.updateShare',
    method: 'PATCH',
    path: '/api/calendar/calendars/:id/shares/:shareId',
    auth: 'session',
    params: z.object({ id: Uuid, shareId: Uuid }),
    /** `toNewHolder`: the calendar is now for the last person who proved the address (`Share.newHolder`), pending. */
    body: z.object({ permission: SharePermission, toNewHolder: z.boolean().optional() }),
    responses: {
      200: Share,
      400: CodedError,
      401: ErrorBody,
      404: NotFound,
    },
    spec: `${SPEC}#calendarupdateshare`,
  },
  {
    id: 'calendar.removeShare',
    method: 'DELETE',
    path: '/api/calendar/calendars/:id/shares/:shareId',
    auth: 'session',
    params: z.object({ id: Uuid, shareId: Uuid }),
    responses: { 200: Ok, 401: ErrorBody, 404: NotFound, 502: ErrorBody },
    spec: `${SPEC}#calendarremoveshare`,
  },
  {
    id: 'calendar.createPublicLink',
    method: 'PUT',
    path: '/api/calendar/calendars/:id/public-link',
    auth: 'session',
    params: IdParams,
    responses: { 200: PublicLink, 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#calendarcreatepubliclink`,
  },
  {
    // No session: the long random token in the path is the credential. Read-only ICS feed of one calendar.
    id: 'calendar.publicFeed',
    method: 'GET',
    path: '/api/calendar/public/:token',
    auth: 'none',
    params: z.object({ token: z.string() }),
    headers: conditionalHeaders,
    responses: { 200: z.union([z.string(), BinaryBody]), 304: NoBody, 404: NotFound, 429: ErrorBody },
    responseHeaders: { 200: etagHeader, 304: etagHeader },
    spec: `${SPEC}#calendarpublicfeed`,
  },
  {
    id: 'calendar.revokePublicLink',
    method: 'DELETE',
    path: '/api/calendar/calendars/:id/public-link',
    auth: 'session',
    params: IdParams,
    responses: { 200: Ok, 401: ErrorBody, 404: NotFound },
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
    responses: { 200: Ok, 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#calendaranswershare`,
  },
  {
    id: 'calendar.leaveShare',
    method: 'DELETE',
    path: '/api/calendar/shared-with-me/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: Ok, 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#calendarleaveshare`,
  },
  {
    id: 'calendar.shareTargets',
    method: 'GET',
    path: '/api/calendar/share-targets',
    auth: 'session',
    query: z.object({ q: z.string() }),
    responses: {
      200: z.object({ users: z.array(ShareTarget) }),
      400: ErrorBody,
      401: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#calendarsharetargets`,
  },
  {
    id: 'calendar.importIcs',
    method: 'POST',
    path: '/api/calendar/calendars/:id/import',
    auth: 'session',
    params: IdParams,
    body: z.object({ ics: z.string().max(5_000_000), dryRun: z.boolean() }),
    responses: {
      200: ImportReport,
      400: CodedError,
      401: ErrorBody,
      403: CodedError,
      404: NotFound,
      413: ErrorBody,
      502: ErrorBody,
      503: CaldavReadOnlyBody,
    },
    spec: `${SPEC}#calendarimportics`,
  },
  {
    /** A read-only calendar fed by a remote .ics address, fetched by the server now and then every hour. */
    id: 'calendar.subscribeIcs',
    method: 'POST',
    path: '/api/calendar/subscriptions',
    auth: 'session',
    body: z.object({
      /** `https://`, or `webcal://` (read as https). */
      url: z.string().max(2048),
      /** Else the feed's own name (`X-WR-CALNAME`), else its host. */
      name: z.string().max(200).optional(),
      color: z.string().optional(),
    }),
    responses: { 200: Calendar, 400: CodedError, 401: ErrorBody, 502: ErrorBody },
    spec: `${SPEC}#calendarsubscribeics`,
  },
  {
    /** The calendar as one `text/calendar` document, served as an attachment: raw bytes. */
    id: 'calendar.exportIcs',
    method: 'GET',
    path: '/api/calendar/calendars/:id/export',
    auth: 'session',
    params: IdParams,
    responses: { 200: z.union([z.string(), BinaryBody]), 401: ErrorBody, 404: NotFound },
    spec: `${SPEC}#calendarexportics`,
  },
]);
