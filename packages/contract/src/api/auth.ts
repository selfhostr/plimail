import { z } from 'zod';
import {
  AvatarColor,
  CodedErrorBody,
  ErrorBody,
  NotificationPlaces,
  OkBody,
  queryInt,
  SmtpDisabledBody,
} from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/auth.md';

const Uuid = z.uuid();
const IdParams = z.object({ id: z.string() });

/** The user every completed sign-in answers with. */
export const AuthUser = z.object({
  id: Uuid,
  username: z.string(),
  displayName: z.string().nullable(),
  avatar: z.string().nullable(),
  /**
   * The colour of the user's round avatar: an index into the palette of `@plimail/tokens` (`avatarColors`), given by
   * the server when the account is made and never changed (specs/api/auth.md#avatar-colour). Absent from a server
   * before 0089; an index past the client's palette is shown as no colour.
   */
  avatarColor: AvatarColor,
  isAdmin: z.boolean(),
  totpEnabled: z.boolean(),
});

export const SignedInBody = z.object({ user: AuthUser });

/** `auth.enrollmentEnable`: the sign-in, plus the recovery codes of the new authenticator (shown this once). */
export const EnrolledBody = SignedInBody.extend({ recoveryCodes: z.array(z.string()) });
/** `totp.enable`: the recovery codes of the new authenticator, shown this once. */
export const TotpEnabledBody = OkBody.extend({ recoveryCodes: z.array(z.string()) });

/** `GET /api/auth/me`: the sign-in user plus what the app start needs. */
export const MeUser = AuthUser.extend({
  hasPassword: z.boolean(),
  hasLockPin: z.boolean(),
  /** Digits of the lock PIN (4 to 6), so the lock screen draws that many boxes; null while not known. */
  lockPinLength: z.number().int().min(4).max(6).nullable(),
  /** Changes with the lock PIN and says nothing else of it; null without a PIN. Absent from an older server. */
  lockPinVersion: z.string().nullable().optional(),
  locked: z.boolean(),
  /**
   * True: a new event or contact takes a key (`CreateHeaders`, specs/api/calendar.md#create-keys), so it can be sent again
   * after a lost answer. Absent from an older server, which ignores the key and would make a second one.
   */
  createKeys: z.boolean().optional(),
});

/** The second step the login page must show after a right password. */
export const LoginChallenge = z.union([
  z
    .object({ requiresTOTP: z.literal(true), deviceTrustAvailable: z.boolean() })
    .meta({ id: 'LoginTotpChallenge' }),
  z
    .object({ requiresEmailOTP: z.literal(true), emailHint: z.string(), deviceTrustAvailable: z.boolean() })
    .meta({ id: 'LoginEmailOtpChallenge' }),
  z.object({ requiresMFAEnrollment: z.literal(true) }).meta({ id: 'LoginMfaEnrollmentChallenge' }),
]);

export const TotpSetupBody = z.object({ secret: z.string(), qrCode: z.string() });

export const LockedBody = ErrorBody.extend({ locked: z.literal(true) });

/**
 * `auth.setLockPin`, `auth.removeLockPin` 403: a wrong `currentPin` (no `code`), or none given in a session
 * that did not sign in within the last 10 minutes (`reauth_required`).
 */
export const PinRefusedBody = ErrorBody.extend({ code: z.literal('reauth_required').optional() });

const SecondFactorBody = z.object({ code: z.string(), rememberDevice: z.boolean().optional() });

const ListSortEntry = z.object({
  sort: z.enum(['date', 'from', 'subject']),
  dir: z.enum(['asc', 'desc']),
  starredFirst: z.boolean(),
});

/** A thread whose new mail never notifies: its key (`thread_id` of the list rows) and a label for Settings. */
export const MutedThread = z.object({ id: z.string().min(1).max(998), subject: z.string().max(200) });

/**
 * When push stays silent: `start` to `end` (`HH:MM`, 24 h) on the wall clock of `timezone` (IANA), across
 * midnight when `start` is later than `end`, on the `days` (0 Sunday) the range starts on.
 */
/**
 * The choices of `eventReminderMinutes` (Réglages › Agenda › Rappel par défaut), in minutes before an event: 0 is
 * off, 1440 a day.
 */
export const EVENT_REMINDER_MINUTES = [0, 5, 10, 15, 30, 60, 120, 1440] as const;
/** What `eventReminderMinutes` reads as when the user never chose: an hour before. */
export const DEFAULT_EVENT_REMINDER_MINUTES = 60;

export const QuietHours = z.object({
  enabled: z.boolean(),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  days: z.array(z.int().min(0).max(6)).max(7),
  timezone: z.string(),
});

/**
 * `users.preferences` as stored. Several numbers are stored as strings (`pageSize`, `syncInterval`,
 * `fontSize`, `sidebarWidth`, `markReadDelay`, `autoLockMinutes`, `folderSyncInterval`), so those
 * accept both. Unknown keys are tolerated.
 */
export const Preferences = z.object({
  theme: z.string().optional(),
  font: z.string().optional(),
  layout: z.string().optional(),
  /** Old key (the sound of a new message: `tritone`, `marimba`, … or `none`). */
  notificationSound: z.string().optional(),
  /** New key: the volume of that sound, 0 to 100 (stored as text). Absent: 70. */
  notificationVolume: z.union([z.string(), z.number()]).optional(),
  language: z.string().optional(),
  /** How times are written: `auto` (language and system), `24` (13:00) or `12` (1:00 PM). The server already kept it. */
  timeFormat: z.enum(['auto', '12', '24']).optional(),
  pageSize: z.union([z.string(), z.number()]).optional(),
  syncInterval: z.union([z.string(), z.number()]).optional(),
  fontSize: z.union([z.string(), z.number()]).optional(),
  sidebarWidth: z.union([z.string(), z.number()]).optional(),
  markReadDelay: z.union([z.string(), z.number()]).optional(),
  autoLockMinutes: z.union([z.string(), z.number()]).optional(),
  folderSyncInterval: z.union([z.string(), z.number()]).optional(),
  /** Superseded by `groupByConversation`; still stored, no longer read. */
  threadedView: z.boolean().optional(),
  /**
   * « Regrouper les mails par conversation »: the list has one row per conversation when `true`, one row per
   * mail otherwise. The API always returns it, `false` when never set. Web, iOS and Android read this key.
   */
  groupByConversation: z.boolean().optional(),
  /**
   * Kept in step with `remoteImages`: `false` exactly when it is `always`. The new backend always
   * returns both (default `true` / `ask`); the old one returns what is stored.
   */
  blockRemoteImages: z.boolean().optional(),
  /** New key. `ask` (default) and `never` block (`blockRemoteImages: true`), `always` loads. */
  remoteImages: z.enum(['ask', 'always', 'never']).optional(),
  /**
   * New key, default `true`: with `ask`, the remote images of a sender the user knows (a contact, someone they
   * wrote to, one of their own addresses) show as a trusted sender's do. `false`: `ask` blocks every sender.
   */
  remoteImagesKnown: z.boolean().optional(),
  /** Old key, default `reply`. */
  replyDefault: z.enum(['reply', 'replyAll']).optional(),
  /** Old key, default `immediate`; `markReadDelay` (seconds 1-10, stored as a string, default `"1"`) applies to `delay`. */
  markReadBehavior: z.enum(['immediate', 'delay', 'manual']).optional(),
  /** Old key, the old frontend's on/off for the undo window (default `true`); `false` exactly when `undoSendDelay` is 0. */
  undoSend: z.boolean().optional(),
  /** New key, seconds; default 10 (the old frontend's fixed window) or 0 when `undoSend` is `false`. */
  undoSendDelay: z.union([z.literal(0), z.literal(5), z.literal(10), z.literal(30)]).optional(),
  /** New key, default `true`. The old key `shortcuts` (the user's key overrides) is left as it is. */
  shortcutsEnabled: z.boolean().optional(),
  /** New key, default `ask`: what to do with a read receipt a message asks for. `always` answers by itself when nothing is doubtful. */
  readReceiptReply: z.enum(['ask', 'always', 'never']).optional(),
  /** New key, default `true`: the "Annuler" bar after a move, an archive or a delete. `false`: the action is applied at once. */
  undoNotices: z.boolean().optional(),
  /** Old key, default `next`: what opens after the open message is deleted or archived. */
  afterRemove: z.enum(['next', 'previous', 'list']).optional(),
  /** Old key: the user's key overrides, `{ action: key }` (`reply: 'r'`). Absent: the defaults. */
  shortcuts: z.record(z.string(), z.string()).optional(),
  /** New key, absent until chosen: the theme (`light` or `dark`) the reader last gave a message, kept for the next ones on every device. */
  readingTheme: z.enum(['light', 'dark']).optional(),
  imageWhitelist: z
    .object({ addresses: z.array(z.string()).optional(), domains: z.array(z.string()).optional() })
    .optional(),
  favoriteFolders: z.array(z.unknown()).optional(),
  /** Folders hidden from the left column, as `accountId:path`. Absent: none. */
  hiddenFolders: z.array(z.unknown()).optional(),
  /**
   * The order the user gave the folders of the left column, `{ [accountId]: path[] }` (the older shape). Among
   * siblings, the listed paths come first in this order. Display only: no folder moves on the server. Absent: none.
   */
  folderOrder: z.record(z.string(), z.array(z.unknown())).optional(),
  /**
   * The order the user gave the text teams and the voice rooms of the Messagerie column, as lists of ids, one
   * per section. Personal, display only. Ids not listed (a new one) come after the listed ones; ids that no
   * longer exist are ignored. Absent: the column's own order.
   */
  chatOrder: z
    .object({ teams: z.array(z.string()).optional(), rooms: z.array(z.string()).optional() })
    .optional(),
  /**
   * What the Messagerie column of the web shows first: the people (`people`, also when absent) or the text teams and the
   * voice rooms (`channels`).
   */
  chatFirst: z.enum(['people', 'channels']).optional(),
  listSort: z.record(z.string(), ListSortEntry).optional(),
  defaultSender: z.string().optional(),
  /** New default of every message written (Réglages › Courrier › Rédaction): a CSS font stack. Absent or empty: the client's font. */
  composeFontFamily: z.string().optional(),
  /** `8px` to `72px`. Absent or empty: the client's size. */
  composeFontSize: z.string().optional(),
  /** `#rrggbb`. Absent or empty: the client's colour. */
  composeFontColor: z.string().optional(),
  /** Send as plain text, with no HTML part. Absent: `false`. */
  plaintextEmail: z.boolean().optional(),
  customCss: z.string().optional(),
  /** New key: the calendar's time zone, an IANA name (`Europe/Zurich`). Absent: the browser's zone. */
  calendarTimezone: z.string().optional(),
  /** New key: the first day of the calendar week. Absent: `monday`. */
  weekStart: z.enum(['monday', 'sunday', 'saturday']).optional(),
  /**
   * New key: the working hours of the calendar, whole hours of the day in the calendar's time zone
   * (`start` 0 to 23, `end` 1 to 24, `start` < `end`). Weekend days (Saturday, Sunday) are never worked. The
   * server answers `{ start: 8, end: 18 }` when the user never set it.
   */
  workingHours: z
    .object({ start: z.number().int().min(0).max(23), end: z.number().int().min(1).max(24) })
    .optional(),
  /** New key: the calendar a new event goes to (an id from `calendar.listCalendars`). Absent or empty: the last one used. */
  defaultCalendarId: z.string().optional(),
  /** New key: the one calendar the « À venir » tile of the mail screen lists. Absent or empty: all the visible calendars. */
  upcomingCalendarId: z.string().optional(),
  /** New key: whether the « À venir » tile of the mail sidebar is shown. Absent: on. */
  upcomingEnabled: z.boolean().optional(),
  /** New key: whether the Tâches screen is on (nav, palette, shortcuts, `/tasks`). Absent: off. */
  tasksEnabled: z.boolean().optional(),
  /** The unread count on the icon of the installed web app (taskbar, dock). Absent: on. */
  showAppBadge: z.boolean().optional(),
  /** The unread count in the title of the browser's tab. Absent: on. */
  showFaviconBadge: z.boolean().optional(),
  /** New key: the sounds of the app (a new mail, a sent message) are on. Absent: on. */
  soundsEnabled: z.boolean().optional(),
  /** New key: the user's saved searches ("smart folders"), replaced as a whole. Absent: none. */
  savedSearches: z.array(z.object({ id: z.string(), name: z.string(), q: z.string() })).optional(),
  /** New key: the user's reply templates, replaced as a whole (at most 50, html as the signatures). Absent: none. */
  replyTemplates: z.array(z.object({ id: z.string(), name: z.string(), html: z.string() })).optional(),
  /**
   * New key: important senders (addresses, trimmed, lower case, at most 500). Their new mail pushes even in
   * quiet hours and from a folder that is not notified. Absent: none.
   */
  notifyVips: z.array(z.string()).max(500).optional(),
  /**
   * New key: where the chat conversations notify that have no choice of their own (specs/api/chat.md#mute-and-hide).
   * Absent: `all`.
   */
  chatNotifications: NotificationPlaces.optional(),
  /** New key: threads whose new mail never notifies, not even from an important sender. At most 1000. Absent: none. */
  mutedThreads: z.array(MutedThread).max(1000).optional(),
  /** New key: when push stays silent (the unread counts and the open app still update). Absent: never. */
  quietHours: QuietHours.optional(),
  /** New key, default `true`: the colour of each account in the message lists that gather several mailboxes. `false`: the name alone. */
  showAccountColors: z.boolean().optional(),
  /** New key, default `true`: the colour dot of each account in the left column. `false`: the names alone there; the lists keep `showAccountColors`. */
  sidebarAccountColors: z.boolean().optional(),
  /** New key, default `true`: the « Toutes les boîtes » entry (unified inbox) under « Écrire ». `false`: hidden; the first account's inbox opens instead. */
  showAllInboxes: z.boolean().optional(),
  /** New key, default `true`: the sender's address beside the display name, in the lists and when reading. `false`: the name alone, the address on hover. */
  showSenderAddress: z.boolean().optional(),
  /**
   * New key, default `true` (absent reads as on), web only: « Garder les conversations ensemble ». The mail list shows the
   * mails of a conversation together in one frame, one row each; `false`: one row per mail by date. Independent of
   * `groupByConversation`, which the iOS and Android apps read.
   */
  keepConversationsTogether: z.boolean().optional(),
  /** New key, web only: the person answered the one offer to file promotions apart (« Activer » or « Non merci »). */
  promotionsOffered: z.boolean().optional(),
  /**
   * New key: the reminder every event gets, in minutes before its start, on top of its own (specs/api/calendar.md#reminder-push):
   * one of EVENT_REMINDER_MINUTES, 0 off. The server answers 60 when the user never set it. An all-day event rings at
   * 9:00 on its day (1440: 9:00 the day before).
   */
  eventReminderMinutes: z.number().int().min(0).max(1440).optional(),
});

/** `PATCH /api/auth/preferences`: any subset; the server checks and normalizes each key. */
export const PreferencesPatch = z.record(z.string(), z.unknown());

/**
 * The notification keys of a `PreferencesPatch`, typed for clients. Each key replaces the stored value as a
 * whole; `null` or absent leaves it unchanged.
 */
export const NotifyRulesPatch = z.object({
  notifyVips: z.array(z.string()).max(500).nullable().optional(),
  mutedThreads: z.array(MutedThread).max(1000).nullable().optional(),
  quietHours: QuietHours.nullable().optional(),
});

/** A passkey as Settings lists it. */
export const Passkey = z.object({
  id: Uuid,
  name: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  backedUp: z.boolean(),
});

export const PasskeyStatus = z.union([
  z.object({ available: z.literal(true), rpId: z.string() }).meta({ id: 'PasskeyAvailable' }),
  z
    .object({ available: z.literal(false), reason: z.enum(['noAppUrl', 'ip', 'insecure']) })
    .meta({ id: 'PasskeyUnavailable' }),
]);

/** `totp.recoveryCodes`: the new codes, `abcde-fghjk`, shown this once. */
export const RecoveryCodesBody = z.object({ codes: z.array(z.string()) });

/** `totp.recoveryCodesStatus`: how many codes of the current TOTP secret are left. */
export const RecoveryCodesStatusBody = z.object({
  remaining: z.number().int(),
  used: z.number().int(),
  generatedAt: z.string().nullable(),
});

/** A refused password or code confirmation: says what to confirm with. */
export const ReauthErrorBody = ErrorBody.extend({ reauth: z.string() });

const PasskeyUnavailable = CodedErrorBody.extend({ reason: z.string() });
const PasswordConfirm = z.object({ password: z.string() });
/** A WebAuthn JSON object from `@simplewebauthn/browser`; checked by the WebAuthn library, not here. */
/**
 * Loose objects: a client that parses with these schemas must keep every key (`rawId`, `response`, `rp`,
 * `user`, `pubKeyCredParams`...), which the browser and the server need; a plain `z.object` would strip them.
 */
const WebAuthnJson = z.looseObject({ id: z.string() });
const WebAuthnOptions = z.object({ options: z.looseObject({ challenge: z.string() }) });

/** One signed-in session of the user (`auth.sessions`). */
export const AuthSession = z.object({
  /** An opaque handle (a hash of the session id), never the session id itself. */
  id: z.string(),
  current: z.boolean(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
});

/** One row of the user's own security log (`auth.events`). */
export const UserAuthEvent = z.object({
  id: z.string(),
  type: z.string(),
  at: z.string(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  success: z.boolean(),
});

/** One native app signed in with a device token (`auth.listDevices`, `auth.deviceLogin`). */
export const AuthDevice = z.object({
  id: Uuid,
  name: z.string(),
  /** `android`, `ios` or `other`. */
  platform: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  lastIp: z.string().nullable(),
  /** The device whose token authenticated this request (always false from a browser session). */
  current: z.boolean(),
});

/**
 * `auth.deviceLogin`: step one sends the password and the device, step two the code with the `challenge` of
 * step one, a resend sends only the `challenge` and `resend: true`.
 */
export const DeviceLoginBody = z.object({
  username: z.string().optional(),
  password: z.string().optional(),
  deviceName: z.string().optional(),
  platform: z.enum(['android', 'ios', 'other']).optional(),
  challenge: z.string().optional(),
  code: z.string().optional(),
  resend: z.boolean().optional(),
});

/**
 * A device signed in: its bearer token, shown once and never again, and when that token stops being accepted
 * unless [auth.deviceRefresh] swaps it before (ISO 8601).
 */
export const DeviceSignedInBody = z.object({
  token: z.string(),
  /** Always sent by this server; optional so that an app still decodes the answer of a server before #436. */
  expiresAt: z.string().optional(),
  device: AuthDevice,
  user: AuthUser,
  recoveryCodesRemaining: z.number().int().optional(),
});

/** `auth.deviceRefresh`: the device's new token, shown once; the one sent stays accepted for 5 minutes. */
export const DeviceRefreshedBody = z.object({
  token: z.string(),
  expiresAt: z.string(),
  /** The device, `current: true`. */
  device: AuthDevice,
});

/** The second step of a device sign-in; `challenge` goes back with the code. */
export const DeviceLoginChallenge = z.union([
  z
    .object({ requiresTOTP: z.literal(true), challenge: z.string(), expiresIn: z.number().int() })
    .meta({ id: 'DeviceLoginTotp' }),
  z
    .object({
      requiresEmailOTP: z.literal(true),
      emailHint: z.string(),
      challenge: z.string(),
      expiresIn: z.number().int(),
    })
    .meta({ id: 'DeviceLoginEmailCode' }),
  z
    .object({
      requiresMFAEnrollment: z.literal(true),
      /**
       * Always sent by this server (absent from older ones, whose apps sent the user to the web app): the
       * short single-use token of [auth.deviceEnrollmentSetup] and [auth.deviceEnrollmentEnable], good for
       * nothing else.
       */
      enrollmentToken: z.string().optional(),
      expiresIn: z.number().int().optional(),
    })
    .meta({ id: 'DeviceLoginEnrol' }),
]);

/** `auth.deviceEnrollmentSetup`: the enrollment token of `auth.deviceLogin`. */
export const DeviceEnrollmentSetupBody = z.object({ enrollmentToken: z.string() });

/** `auth.deviceEnrollmentEnable`: the enrollment token and the first code of the new authenticator. */
export const DeviceEnrollmentEnableBody = z.object({ enrollmentToken: z.string(), code: z.string() });

/** The device signed in by its first TOTP code, with the recovery codes of the new authenticator (shown once). */
export const DeviceEnrolledBody = DeviceSignedInBody.extend({ recoveryCodes: z.array(z.string()) }).meta({
  id: 'DeviceEnrolled',
});

/** `auth.deviceLogin` 200: signed in, a second step to answer, or a new email code sent (`resend`). */
export const DeviceLoginResponse = z
  .union([
    DeviceSignedInBody,
    DeviceLoginChallenge,
    z.object({ ok: z.literal(true), emailHint: z.string() }).meta({ id: 'DeviceLoginCodeResent' }),
  ])
  .meta({ id: 'DeviceLoginResponse' });

export const OidcProvider = z.object({ id: Uuid, name: z.string(), slug: z.string() });

/**
 * `auth.deletionStatus`, `auth.scheduleDeletion`: when the account will be deleted, ISO 8601, or `null` when no
 * deletion is scheduled. The account works and the deletion can be cancelled until then.
 */
export const AccountDeletion = z.object({ scheduledFor: z.string().nullable() });

/**
 * `auth.scheduleDeletion` body. `confirmation` is the word the user typed (the web asks for « supprimer »);
 * `code` is a current authenticator code or an unused recovery code, required when two-factor is on.
 */
export const ScheduleDeletionBody = z.object({
  password: z.string().min(1).max(1024),
  confirmation: z.literal('supprimer'),
  code: z.string().optional(),
});

export const authRoutes = defineRoutes([
  {
    id: 'auth.register',
    method: 'POST',
    path: '/api/auth/register',
    auth: 'none',
    body: z.object({
      username: z.string(),
      password: z.string(),
      inviteToken: z.string().optional(),
      /** For the first account of a server only (`setup` of `auth.registrationStatus`). */
      setupCode: z.string().optional(),
    }),
    responses: {
      200: SignedInBody,
      400: ErrorBody,
      /** `code`: `setup_code_required` or `setup_code_wrong`, for the first account only. */
      403: ErrorBody.extend({ code: z.string().optional() }),
      409: ErrorBody,
      429: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#authregister`,
  },
  {
    id: 'auth.login',
    method: 'POST',
    path: '/api/auth/login',
    auth: 'none',
    body: z.object({ username: z.string(), password: z.string() }),
    responses: {
      // Named so generated clients get `LoginResponse`; told apart by keys: `user`, or one `requires*`.
      200: z.union([SignedInBody, LoginChallenge]).meta({ id: 'LoginResponse' }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      429: ErrorBody,
      500: ErrorBody,
      /** 2FA is required and the code to the recovery email could not be sent. */
      503: ErrorBody,
    },
    spec: `${SPEC}#authlogin`,
  },
  {
    id: 'auth.totpChallenge',
    method: 'POST',
    path: '/api/auth/2fa/challenge',
    auth: 'none',
    body: SecondFactorBody,
    responses: {
      200: SignedInBody.extend({ recoveryCodesRemaining: z.number().int().optional() }),
      400: ErrorBody,
      401: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#authtotpchallenge`,
  },
  {
    id: 'auth.sendEmailOtp',
    method: 'POST',
    path: '/api/auth/2fa/send-email-otp',
    auth: 'none',
    responses: {
      200: z.object({ ok: z.literal(true), emailHint: z.string() }),
      400: ErrorBody,
      429: ErrorBody,
      500: ErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#authsendemailotp`,
  },
  {
    id: 'auth.verifyEmailOtp',
    method: 'POST',
    path: '/api/auth/2fa/verify-email-otp',
    auth: 'none',
    body: SecondFactorBody,
    responses: { 200: SignedInBody, 400: ErrorBody, 401: ErrorBody, 429: ErrorBody },
    spec: `${SPEC}#authverifyemailotp`,
  },
  {
    id: 'auth.enrollmentSetup',
    method: 'GET',
    path: '/api/auth/2fa/enrollment/setup',
    auth: 'none',
    responses: { 200: TotpSetupBody, 400: ErrorBody },
    spec: `${SPEC}#authenrollmentsetup`,
  },
  {
    id: 'auth.enrollmentEnable',
    method: 'POST',
    path: '/api/auth/2fa/enrollment/enable',
    auth: 'none',
    body: z.object({ code: z.string() }),
    responses: { 200: EnrolledBody, 400: ErrorBody, 401: ErrorBody, 429: ErrorBody },
    spec: `${SPEC}#authenrollmentenable`,
  },
  {
    id: 'auth.logout',
    method: 'POST',
    path: '/api/auth/logout',
    auth: 'none',
    body: z.object({ pushEndpoint: z.string().optional() }).optional(),
    responses: { 200: z.object({ ok: z.literal(true), endSessionUrl: z.string().nullable() }) },
    spec: `${SPEC}#authlogout`,
  },
  {
    id: 'auth.me',
    method: 'GET',
    path: '/api/auth/me',
    auth: 'session',
    responses: { 200: z.object({ user: MeUser }), 401: ErrorBody },
    spec: `${SPEC}#authme`,
  },
  {
    id: 'auth.sessions',
    method: 'GET',
    path: '/api/auth/sessions',
    auth: 'session',
    responses: { 200: z.object({ sessions: z.array(AuthSession) }), 401: ErrorBody },
    spec: `${SPEC}#authsessions`,
  },
  {
    id: 'auth.revokeOtherSessions',
    method: 'POST',
    path: '/api/auth/sessions/revoke-others',
    auth: 'session',
    responses: { 200: z.object({ ok: z.literal(true), revoked: z.number() }), 401: ErrorBody },
    spec: `${SPEC}#authrevokeothersessions`,
  },
  {
    id: 'auth.revokeSession',
    method: 'DELETE',
    path: '/api/auth/sessions/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#authrevokesession`,
  },
  {
    id: 'auth.stillActing',
    method: 'GET',
    path: '/api/auth/still-acting',
    auth: 'session',
    responses: {
      200: z.object({
        items: z.array(
          z.object({
            kind: z.enum(['forward', 'public_link', 'reply_to', 'assistant']),
            name: z.string(),
            target: z.string().nullable(),
          }),
        ),
      }),
      401: ErrorBody,
    },
    spec: `${SPEC}#authstillacting`,
  },
  {
    id: 'auth.events',
    method: 'GET',
    path: '/api/auth/events',
    auth: 'session',
    query: z.object({ limit: queryInt(z.string()).optional(), before: z.string().optional() }),
    responses: { 200: z.object({ events: z.array(UserAuthEvent) }), 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#authevents`,
  },
  {
    id: 'auth.deviceLogin',
    method: 'POST',
    path: '/api/auth/device-login',
    auth: 'none',
    body: DeviceLoginBody,
    responses: {
      200: DeviceLoginResponse,
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      409: CodedErrorBody,
      429: ErrorBody,
      500: ErrorBody,
      /**
       * `smtp_disabled` (a resend), or `code_not_sent`: 2FA is required and the code to the recovery email
       * could not be sent.
       */
      503: CodedErrorBody,
    },
    spec: `${SPEC}#authdevicelogin`,
  },
  {
    id: 'auth.deviceEnrollmentSetup',
    method: 'POST',
    path: '/api/auth/device-login/enrollment/setup',
    auth: 'none',
    body: DeviceEnrollmentSetupBody,
    responses: { 200: TotpSetupBody, 400: ErrorBody, 429: ErrorBody },
    spec: `${SPEC}#authdeviceenrollmentsetup`,
  },
  {
    id: 'auth.deviceEnrollmentEnable',
    method: 'POST',
    path: '/api/auth/device-login/enrollment/enable',
    auth: 'none',
    body: DeviceEnrollmentEnableBody,
    responses: {
      200: DeviceEnrolledBody,
      400: ErrorBody,
      409: CodedErrorBody,
      429: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#authdeviceenrollmentenable`,
  },
  {
    id: 'auth.deviceRefresh',
    method: 'POST',
    path: '/api/auth/device-refresh',
    auth: 'session',
    responses: {
      200: DeviceRefreshedBody,
      400: CodedErrorBody,
      401: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#authdevicerefresh`,
  },
  {
    id: 'auth.listDevices',
    method: 'GET',
    path: '/api/auth/devices',
    auth: 'session',
    responses: { 200: z.object({ devices: z.array(AuthDevice) }), 401: ErrorBody },
    spec: `${SPEC}#authlistdevices`,
  },
  {
    id: 'auth.revokeDevice',
    method: 'DELETE',
    path: '/api/auth/devices/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#authrevokedevice`,
  },
  {
    id: 'auth.lock',
    method: 'POST',
    path: '/api/auth/lock',
    auth: 'session',
    responses: { 200: OkBody, 401: ErrorBody, 403: CodedErrorBody },
    spec: `${SPEC}#authlock`,
  },
  {
    id: 'auth.unlock',
    method: 'POST',
    path: '/api/auth/unlock',
    auth: 'session',
    body: z.object({ pin: z.string() }),
    responses: {
      200: OkBody,
      400: ErrorBody,
      401: z.union([
        ErrorBody.extend({ signedOut: z.literal(true) }),
        // Wrong PIN: the tries left before the session is closed.
        ErrorBody.extend({ attemptsLeft: z.number().int().min(0).optional() }),
      ]),
    },
    spec: `${SPEC}#authunlock`,
  },
  {
    id: 'auth.setLockPin',
    method: 'POST',
    path: '/api/auth/lock-pin',
    auth: 'session',
    body: z.object({ pin: z.string(), currentPin: z.string().optional() }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: PinRefusedBody, 429: CodedErrorBody },
    spec: `${SPEC}#authsetlockpin`,
  },
  {
    id: 'auth.removeLockPin',
    method: 'DELETE',
    path: '/api/auth/lock-pin',
    auth: 'session',
    body: z.object({ currentPin: z.string().optional() }),
    responses: { 200: OkBody, 401: ErrorBody, 403: PinRefusedBody, 429: CodedErrorBody },
    spec: `${SPEC}#authremovelockpin`,
  },
  {
    id: 'auth.updateProfile',
    method: 'PATCH',
    path: '/api/auth/profile',
    auth: 'session',
    body: z.object({ displayName: z.string().nullable() }),
    responses: {
      200: z.object({ ok: z.literal(true), displayName: z.string().nullable() }),
      400: ErrorBody,
      401: ErrorBody,
    },
    spec: `${SPEC}#authupdateprofile`,
  },
  {
    id: 'auth.uploadAvatar',
    method: 'POST',
    path: '/api/auth/avatar',
    auth: 'session',
    body: z.object({ avatar: z.string().max(512 * 1024) }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#authuploadavatar`,
  },
  {
    id: 'auth.deleteAvatar',
    method: 'DELETE',
    path: '/api/auth/avatar',
    auth: 'session',
    responses: { 200: OkBody, 401: ErrorBody },
    spec: `${SPEC}#authdeleteavatar`,
  },
  {
    id: 'auth.registrationStatus',
    method: 'GET',
    path: '/api/auth/registration-status',
    auth: 'none',
    responses: {
      200: z.object({
        open: z.boolean(),
        internalAuthDisabled: z.boolean(),
        /** The server has no user yet: the first account asks for the setup code. Absent otherwise. */
        setup: z.literal(true).optional(),
      }),
    },
    spec: `${SPEC}#authregistrationstatus`,
  },
  {
    id: 'auth.validateInvite',
    method: 'GET',
    path: '/api/auth/invite/:token',
    auth: 'none',
    params: z.object({ token: z.string() }),
    responses: { 200: z.object({ valid: z.literal(true), email: z.string() }), 404: ErrorBody },
    spec: `${SPEC}#authvalidateinvite`,
  },
  {
    id: 'auth.getPreferences',
    method: 'GET',
    path: '/api/auth/preferences',
    auth: 'session',
    responses: { 200: Preferences, 401: ErrorBody },
    spec: `${SPEC}#authgetpreferences`,
  },
  {
    id: 'auth.patchPreferences',
    method: 'PATCH',
    path: '/api/auth/preferences',
    auth: 'session',
    body: PreferencesPatch,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#authpatchpreferences`,
  },
  {
    id: 'auth.whitelistAdd',
    method: 'POST',
    path: '/api/auth/preferences/whitelist-add',
    auth: 'session',
    body: z.object({ type: z.enum(['address', 'domain']), value: z.string().min(1) }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#authwhitelistadd`,
  },
  {
    id: 'auth.getRecoveryEmail',
    method: 'GET',
    path: '/api/auth/profile/recovery-email',
    auth: 'session',
    responses: {
      // `email` is the active address; `pendingEmail` (new, the frontend ignores it) waits for its link.
      200: z.object({
        email: z.string().nullable(),
        pendingEmail: z.string().nullable().optional(),
        /** False: this server has no system email, so nothing would ever go to that address. */
        canSend: z.boolean().optional(),
      }),
      401: ErrorBody,
    },
    spec: `${SPEC}#authgetrecoveryemail`,
  },
  {
    id: 'auth.updateRecoveryEmail',
    method: 'PATCH',
    path: '/api/auth/profile/recovery-email',
    auth: 'session',
    body: z.object({ email: z.string().nullable(), currentPassword: z.string().optional() }),
    responses: {
      200: OkBody,
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      409: ErrorBody,
      429: ErrorBody,
      500: ErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#authupdaterecoveryemail`,
  },
  {
    // New: the page the confirmation link opens (HTML, outside /api, no session needed).
    id: 'auth.recoveryEmailConfirmPage',
    method: 'GET',
    path: '/recovery-email/confirm',
    auth: 'none',
    query: z.object({ token: z.string().optional() }),
    responses: { 200: z.string(), 400: z.string() },
    spec: `${SPEC}#authrecoveryemailconfirmpage`,
  },
  {
    // New: the button of that page; activates the address (HTML).
    id: 'auth.confirmRecoveryEmail',
    method: 'POST',
    path: '/recovery-email/confirm',
    auth: 'none',
    query: z.object({ token: z.string().optional() }),
    responses: { 200: z.string(), 400: z.string(), 409: z.string() },
    spec: `${SPEC}#authconfirmrecoveryemail`,
  },
  {
    id: 'auth.changePassword',
    method: 'POST',
    path: '/api/auth/password',
    auth: 'session',
    body: z.object({
      currentPassword: z.string().min(1).max(1024),
      newPassword: z.string(),
      pgpKeys: z.array(z.unknown()).optional(),
    }),
    responses: {
      200: OkBody,
      400: z.union([CodedErrorBody, ErrorBody]),
      401: ErrorBody,
      403: CodedErrorBody,
      409: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#authchangepassword`,
  },
  {
    id: 'auth.forgotPassword',
    method: 'POST',
    path: '/api/auth/forgot-password',
    auth: 'none',
    body: z.object({ email: z.string() }),
    responses: { 200: OkBody, 400: ErrorBody, 403: ErrorBody, 429: ErrorBody, 503: SmtpDisabledBody },
    spec: `${SPEC}#authforgotpassword`,
  },
  {
    id: 'auth.resetPassword',
    method: 'POST',
    path: '/api/auth/reset-password',
    auth: 'none',
    body: z.object({ token: z.string(), password: z.string() }),
    responses: { 200: OkBody, 400: ErrorBody, 429: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#authresetpassword`,
  },
  {
    id: 'auth.deletionStatus',
    method: 'GET',
    path: '/api/auth/account/deletion',
    auth: 'session',
    responses: { 200: AccountDeletion, 401: ErrorBody },
    spec: `${SPEC}#authdeletionstatus`,
  },
  {
    id: 'auth.scheduleDeletion',
    method: 'POST',
    path: '/api/auth/account/deletion',
    auth: 'session',
    body: ScheduleDeletionBody,
    responses: {
      200: AccountDeletion.extend({ scheduledFor: z.string() }),
      400: CodedErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      409: CodedErrorBody,
      429: CodedErrorBody,
    },
    spec: `${SPEC}#authscheduledeletion`,
  },
  {
    id: 'auth.cancelDeletion',
    method: 'DELETE',
    path: '/api/auth/account/deletion',
    auth: 'session',
    responses: { 200: OkBody, 401: ErrorBody },
    spec: `${SPEC}#authcanceldeletion`,
  },
  {
    id: 'auth.pushVapidKey',
    method: 'GET',
    path: '/api/auth/push/vapid-key',
    auth: 'session',
    responses: { 200: z.object({ publicKey: z.string() }), 401: ErrorBody, 503: ErrorBody },
    spec: `${SPEC}#authpushvapidkey`,
  },
  {
    id: 'auth.pushSubscribe',
    method: 'POST',
    path: '/api/auth/push/subscribe',
    auth: 'session',
    body: z.object({
      endpoint: z.string(),
      keys: z.object({ p256dh: z.string(), auth: z.string() }),
      renew: z.boolean().optional(),
    }),
    responses: {
      200: OkBody.extend({ renewed: z.boolean().optional() }),
      400: ErrorBody,
      401: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#authpushsubscribe`,
  },
  {
    id: 'auth.pushUnsubscribe',
    method: 'POST',
    path: '/api/auth/push/unsubscribe',
    auth: 'session',
    body: z.object({ endpoint: z.string() }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#authpushunsubscribe`,
  },
  {
    id: 'totp.setup',
    method: 'GET',
    path: '/api/totp/setup',
    auth: 'session',
    responses: {
      200: TotpSetupBody,
      400: CodedErrorBody,
      401: ErrorBody,
      409: CodedErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#totpsetup`,
  },
  {
    id: 'totp.enable',
    method: 'POST',
    path: '/api/totp/enable',
    auth: 'session',
    /** `password` may be left out after a confirmation of the last minutes (`passkeys.confirmVerify`). */
    body: z.object({ code: z.string(), password: z.string().optional() }),
    responses: {
      200: TotpEnabledBody,
      400: z.union([CodedErrorBody, ErrorBody]),
      401: ErrorBody,
      403: CodedErrorBody,
      409: CodedErrorBody,
      429: z.union([CodedErrorBody, ErrorBody]),
    },
    spec: `${SPEC}#totpenable`,
  },
  {
    id: 'totp.cancel',
    method: 'POST',
    path: '/api/totp/cancel',
    auth: 'session',
    responses: { 200: OkBody, 401: ErrorBody },
    spec: `${SPEC}#totpcancel`,
  },
  {
    id: 'totp.disable',
    method: 'POST',
    path: '/api/totp/disable',
    auth: 'session',
    body: PasswordConfirm.extend({ code: z.string() }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 403: ErrorBody, 429: ErrorBody },
    spec: `${SPEC}#totpdisable`,
  },
  {
    id: 'totp.recoveryCodesStatus',
    method: 'GET',
    path: '/api/totp/recovery-codes',
    auth: 'session',
    responses: { 200: RecoveryCodesStatusBody, 401: ErrorBody },
    spec: `${SPEC}#totprecoverycodesstatus`,
  },
  {
    id: 'totp.recoveryCodes',
    method: 'POST',
    path: '/api/totp/recovery-codes',
    auth: 'session',
    body: z.object({ password: z.string().optional() }),
    responses: {
      200: RecoveryCodesBody,
      400: z.union([CodedErrorBody, ErrorBody]),
      401: ErrorBody,
      403: CodedErrorBody,
      429: z.union([CodedErrorBody, ErrorBody]),
    },
    spec: `${SPEC}#totprecoverycodes`,
  },
  {
    id: 'passkeys.status',
    method: 'GET',
    path: '/api/passkeys/status',
    auth: 'none',
    responses: { 200: PasskeyStatus },
    spec: `${SPEC}#passkeysstatus`,
  },
  {
    id: 'passkeys.loginOptions',
    method: 'POST',
    path: '/api/passkeys/login/options',
    auth: 'none',
    responses: { 200: WebAuthnOptions, 403: CodedErrorBody, 409: PasskeyUnavailable, 429: ErrorBody },
    spec: `${SPEC}#passkeysloginoptions`,
  },
  {
    id: 'passkeys.loginVerify',
    method: 'POST',
    path: '/api/passkeys/login/verify',
    auth: 'none',
    body: z.object({ response: WebAuthnJson }),
    responses: {
      200: SignedInBody,
      400: z.union([CodedErrorBody, ErrorBody]),
      401: ErrorBody,
      403: CodedErrorBody,
      409: PasskeyUnavailable,
      429: ErrorBody,
    },
    spec: `${SPEC}#passkeysloginverify`,
  },
  {
    id: 'passkeys.confirmOptions',
    method: 'POST',
    path: '/api/passkeys/confirm/options',
    auth: 'session',
    responses: {
      200: WebAuthnOptions,
      400: CodedErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      409: z.union([PasskeyUnavailable, CodedErrorBody]),
      429: ErrorBody,
    },
    spec: `${SPEC}#passkeysconfirmoptions`,
  },
  {
    id: 'passkeys.confirmVerify',
    method: 'POST',
    path: '/api/passkeys/confirm/verify',
    auth: 'session',
    body: z.object({ response: WebAuthnJson }),
    responses: {
      200: z.object({ confirmedUntil: z.string() }),
      400: z.union([CodedErrorBody, ErrorBody]),
      401: ErrorBody,
      403: CodedErrorBody,
      409: PasskeyUnavailable,
      429: ErrorBody,
    },
    spec: `${SPEC}#passkeysconfirmverify`,
  },
  {
    id: 'passkeys.list',
    method: 'GET',
    path: '/api/passkeys',
    auth: 'session',
    responses: { 200: z.object({ passkeys: z.array(Passkey) }), 401: ErrorBody },
    spec: `${SPEC}#passkeyslist`,
  },
  {
    id: 'passkeys.registrationOptions',
    method: 'POST',
    path: '/api/passkeys/registration/options',
    auth: 'session',
    body: PasswordConfirm,
    responses: {
      200: WebAuthnOptions,
      400: z.union([CodedErrorBody, ReauthErrorBody]),
      401: ErrorBody,
      403: CodedErrorBody,
      404: ErrorBody,
      409: CodedErrorBody,
      429: ReauthErrorBody,
    },
    spec: `${SPEC}#passkeysregistrationoptions`,
  },
  {
    id: 'passkeys.registrationVerify',
    method: 'POST',
    path: '/api/passkeys/registration/verify',
    auth: 'session',
    body: z.object({ response: z.object({}), name: z.string().optional() }),
    responses: {
      201: z.object({ passkey: Passkey }),
      400: z.union([CodedErrorBody, ErrorBody]),
      401: ErrorBody,
      409: CodedErrorBody,
    },
    spec: `${SPEC}#passkeysregistrationverify`,
  },
  {
    id: 'passkeys.rename',
    method: 'PATCH',
    path: '/api/passkeys/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({ name: z.string() }),
    responses: { 200: z.object({ passkey: Passkey }), 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#passkeysrename`,
  },
  {
    id: 'passkeys.remove',
    method: 'DELETE',
    path: '/api/passkeys/:id',
    auth: 'session',
    params: IdParams,
    body: PasswordConfirm,
    responses: {
      200: OkBody,
      400: ReauthErrorBody,
      401: ErrorBody,
      403: CodedErrorBody,
      404: ErrorBody,
      429: ReauthErrorBody,
    },
    spec: `${SPEC}#passkeysremove`,
  },
  {
    id: 'oidc.providers',
    method: 'GET',
    path: '/api/auth/oidc/providers',
    auth: 'none',
    responses: { 200: z.object({ providers: z.array(OidcProvider) }) },
    spec: `${SPEC}#oidcproviders`,
  },
  {
    id: 'oidc.identities',
    method: 'GET',
    path: '/api/auth/oidc/identities',
    auth: 'session',
    responses: {
      200: z.object({ identities: z.array(z.object({ id: Uuid })), reauth: z.string().optional() }),
      401: ErrorBody,
    },
    spec: `${SPEC}#oidcidentities`,
  },
  {
    id: 'oidc.linkConfirm',
    method: 'POST',
    path: '/api/auth/oidc/link-confirm',
    auth: 'session',
    body: z.object({ password: z.string().optional(), totpCode: z.string().optional() }),
    responses: { 200: z.object({ ok: z.literal(true), until: z.string() }), 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#oidclinkconfirm`,
  },
  {
    id: 'oidc.unlinkIdentity',
    method: 'DELETE',
    path: '/api/auth/oidc/identities/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#oidcunlinkidentity`,
  },
]);
