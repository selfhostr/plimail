// Messages on the `/ws` WebSocket, as the existing frontend reads them. Behaviour: specs/ws.md.
import { z } from 'zod';
import { ChatMessage, ChatReaction, ChatReplyTo } from './api/chat.ts';
import { ChatPresence } from './api/chat-presence.ts';
import { ChatVoiceTranscript } from './api/chat-voice.ts';

/** Largest client frame the server accepts; a larger one, or a fragmented one, closes the socket. */
export const WS_MAX_CLIENT_FRAME_BYTES = 16 * 1024;

/** Close codes the server uses. The frontend stops reconnecting only on 4001 and 4003, which are never sent. */
export const WsCloseCode = {
  goingAway: 1001,
  policy: 1008,
  internalError: 1011,
  restart: 1012,
} as const;

/** Close reasons sent with WsCloseCode.policy and the others. */
export const WsCloseReason = {
  forbidden: 'Forbidden',
  unauthorized: 'Unauthorized',
  locked: 'Locked',
  sessionUnavailable: 'Session unavailable',
  shuttingDown: 'Shutting down',
  restarting: 'Restarting',
  /** The user already holds the most sockets the server allows (10). */
  tooManyConnections: 'Too many connections',
  tooManyFrames: 'Too many frames',
} as const;

// Client to server (the frames themselves are in wsClient.ts)

/**
 * How recent an activity on a visible page must be to count (specs/ws.md#activity,
 * specs/api/chat.md#push-notifications): it holds back the browser pushes, and the phones too only for the
 * conversation that page shows. A client keeps it fresh by sending `activity` at most every 30 s while
 * the user interacts with a visible page.
 */
export const WS_ACTIVITY_WINDOW_MS = 120_000;

/** A client says that its user types at most this often per conversation (or post). */
export const CHAT_TYPING_SEND_MS = 4_000;

/** The server drops a signal that follows the previous one of the same user and target sooner than this. */
export const CHAT_TYPING_MIN_MS = 3_000;

/** A `chat_typing` not repeated within this is over. */
export const CHAT_TYPING_EXPIRE_MS = 7_000;

// Server to client

const accountId = z.string();
const count = z.number().int().nonnegative();

/** One new message in `new_messages`. The frontend reads id, folder, subject, fromName, fromEmail. */
export const WsNewMessagePreview = z.object({
  id: z.string(),
  accountId: z.string(),
  folder: z.string(),
  subject: z.string().nullable(),
  fromName: z.string().nullable(),
  fromEmail: z.string().nullable(),
});
export type WsNewMessagePreview = z.infer<typeof WsNewMessagePreview>;

export const AccountErrorCode = z.enum([
  'ms_imap_disabled_personal',
  'ms_imap_disabled_work',
  'oauth_reauth',
  'oauth_app_config',
  'auth_failed',
  'connection',
]);
export type AccountErrorCode = z.infer<typeof AccountErrorCode>;

export const ScheduledStatus = z.enum([
  'scheduled',
  'editing',
  'sending',
  'paused',
  'failed',
  'uncertain',
  'sent',
  'cancelled',
  'deleted',
]);
export type ScheduledStatus = z.infer<typeof ScheduledStatus>;

export const WsFlagChange = z.object({
  id: z.string(),
  is_read: z.boolean().optional(),
  is_starred: z.boolean().optional(),
  /** The message's label ids after a labelling (`labels.apply`), the whole list. */
  labels: z.array(z.string()).optional(),
  /**
   * Set (true) once a reply, a reply to all or a forward of the message left and the mail server kept
   * `\Answered`, `$ReplyAll` or `$Forwarded`, as `is_answered`, `is_replied_all` and `is_forwarded` of the rows.
   */
  is_answered: z.boolean().optional(),
  is_replied_all: z.boolean().optional(),
  is_forwarded: z.boolean().optional(),
});

const event = <T extends string, S extends z.ZodRawShape>(type: T, shape: S) =>
  z.object({ type: z.literal(type), ...shape });

export const WsConnected = event('connected', {});
export const WsPong = event('pong', {});
export const WsNewMessages = event('new_messages', {
  accountId,
  folder: z.string(),
  messages: z.array(WsNewMessagePreview).max(5),
  count,
  alertMessages: z.array(WsNewMessagePreview).max(5),
  alertCount: count,
});
export const WsExistsHint = event('exists_hint', { accountId, delta: z.number().int().positive() });
export const WsFolderCounts = event('folder_counts', { accountId });
export const WsAccountConnected = event('account_connected', { accountId });
export const WsAccountError = event('account_error', {
  accountId,
  error: z.string(),
  code: AccountErrorCode,
});
/**
 * An account of the user was added, changed or removed outside this client: by an administrator
 * (specs/api/admin.md#admin-user-accounts), the verification of its
 * address moved on (`mail`), or its first sync ended (`calendar`, `contacts`). Read the accounts again.
 */
export const WsAccountsChanged = event('accounts_changed', {
  kind: z.enum(['mail', 'calendar', 'contacts']),
});
export const WsFoldersSynced = event('folders_synced', { accountId });
/** accountId is null after a manual sync of every account. */
export const WsSyncComplete = event('sync_complete', { accountId: accountId.nullable() });
export const WsFlagsSynced = event('flags_synced', { accountId });
/** accountId is absent for the bulk routes. */
export const WsMessageFlags = event('message_flags', {
  accountId: accountId.optional(),
  changes: z.array(WsFlagChange),
});
export const WsFolderUpdated = event('folder_updated', { accountId, folder: z.string() });
export const WsFolderEmptied = event('folder_emptied', { accountId, folder: z.string(), ok: z.boolean() });
export const WsDraftsChanged = event('drafts_changed', { accountId });
export const WsSnoozeWakeup = event('snooze_wakeup', { accountId });
export const WsScheduledChanged = event('scheduled_changed', { id: z.string(), status: ScheduledStatus });
export const WsBackfillAllStart = event('backfill_all_start', { accountId });
export const WsBackfillProgress = event('backfill_progress', { accountId, synced: count, total: count });
export const WsBackfillComplete = event('backfill_complete', { accountId });
export const WsBackfillAllComplete = event('backfill_all_complete', { accountId });
export const WsMailImportProgress = event('mail_import_progress', {
  importId: z.string().nullable(),
  accountId,
  folder: z.string(),
  imported: count,
  duplicates: count,
  failed: count,
  processed: count,
  bytesRead: count,
  totalBytes: count.nullable(),
  done: z.boolean(),
});
/** processed and matched are sent only when ok is true. */
export const WsRulesRunComplete = event('rules_run_complete', {
  ok: z.boolean(),
  processed: count.optional(),
  matched: count.optional(),
});
export const WsSecureMessageReply = event('secure_message_reply', { id: z.string() });
/** A server notification was added for the user (specs/api/notifications.md): read `notifications.list` again. */
export const WsNotification = event('notification', {
  id: z.string(),
  kind: z.enum(['rule_failed', 'ai_quota', 'new_sign_in', 'security', 'calendar_share']),
});
/** A QR pairing of the user changed (specs/api/auth.md#qr-sign-in): the browser showing the QR updates. */
export const WsQrPairing = event('qr_pairing', {
  id: z.string(),
  status: z.enum(['waiting', 'claimed', 'approved', 'completed', 'denied', 'expired']),
});

/**
 * The team chat (specs/api/chat.md#websocket): a new message of a conversation of the user, the user's read mark
 * moved on another tab, the reactions of a message changed (`reactions` as the recipient sees them, `me`
 * included), the user's conversations or organisation changed (read them again), the name or chat photo of a
 * member of the organisation changed (`profile`, `userId` that member), the presence a member of the
 * organisation shows changed (`presence`), a message was edited (`edit`: `message` the edited message, its
 * `reactions` as the recipient sees them) or deleted by its author (`delete`: `message` the deleted message,
 * `messageId` and `seq` its own), the transcription or summary of a voice note changed (`voice`: `messageId`,
 * `attachmentId`, `transcript`; specs/api/chat-voice.md), the voice rooms or who is in them changed (`rooms`: read
 * chat.rooms again; specs/api/chat-rooms.md), the bots or their commands changed (`bots`: read chat.bots again;
 * specs/api/chat-bots.md).
 */
export const WsChat = event('chat', {
  kind: z.enum([
    'message',
    'read',
    'conversations',
    'reaction',
    'profile',
    'presence',
    'edit',
    'delete',
    'voice',
    'rooms',
    'bots',
  ]),
  conversationId: z.string().optional(),
  message: ChatMessage.optional(),
  /** With `edit` and `delete`: what the replies to that message show of it now (their `replyTo`, by its `id`). */
  quote: ChatReplyTo.optional(),
  seq: z.string().optional(),
  messageId: z.string().optional(),
  reactions: z.array(ChatReaction).optional(),
  userId: z.string().optional(),
  presence: ChatPresence.optional(),
  attachmentId: z.string().optional(),
  transcript: ChatVoiceTranscript.optional(),
  /** With `conversations`: the user lost what they saw; the client empties what it keeps of the chat first. */
  reset: z.boolean().optional(),
});

/**
 * Another member of the conversation is typing (specs/api/chat.md#typing), in it or in the replies of the post
 * `parentId`. An event of its own rather than a kind of `chat`: an older client reads every chat query again on a kind
 * it does not know, and drops a type it does not know. Over CHAT_TYPING_EXPIRE_MS after the last one, or as soon as a
 * message of `userId` arrives there.
 */
export const WsChatTyping = event('chat_typing', {
  conversationId: z.string(),
  parentId: z.string().nullable(),
  userId: z.string(),
  /** The display name, or the username, as `ChatMessage.authorName`. */
  name: z.string(),
});
export type WsChatTyping = z.infer<typeof WsChatTyping>;

/**
 * A reminder of an event came due (specs/api/calendar.md#reminder-push): a VALARM of the event or the user's default
 * (`eventReminderMinutes`). Sent once per reminder, to the sockets open at that moment; the web shows it as a desktop
 * notification and reads `calendar.dueReminders` again for its toasts. Same fields as a `calendar.dueReminders` entry.
 */
export const WsCalendarReminder = event('calendar_reminder', {
  /** `<eventId>|<recurrenceId or empty>|<minute>`: the key the web closes and snoozes a reminder on. */
  key: z.string(),
  eventId: z.string(),
  recurrenceId: z.string().nullable(),
  summary: z.string(),
  location: z.string().nullable(),
  allDay: z.boolean(),
  /** UTC ISO, or a plain date (`2026-12-24`) for an all-day event; `end` is exclusive. */
  start: z.string(),
  end: z.string(),
  /** UTC ISO instant the reminder was due. */
  at: z.string(),
  /** The agenda on the day of the event, its details open. */
  url: z.string(),
});

/**
 * What Web Push would have brought this browser, for a page that said it shows the notifications itself (`activity`
 * with `notify: true`): the same payload, decided by the same rules (specs/api/push.md#without-web-push). Never sent to
 * any other socket.
 */
export const WsPush = event('push', {
  /** One per push: the tabs of a browser all get it, and show it once. */
  id: z.string(),
  /** The JSON of the Web Push, as the service worker reads it (`kind`, `title`, `body`, `url`...). */
  payload: z.record(z.string(), z.unknown()),
});

/** Every event the server pushes, discriminated on `type`. */
export const WsServerEvent = z.discriminatedUnion('type', [
  WsConnected,
  WsPong,
  WsNewMessages,
  WsExistsHint,
  WsFolderCounts,
  WsAccountConnected,
  WsAccountError,
  WsAccountsChanged,
  WsFoldersSynced,
  WsSyncComplete,
  WsFlagsSynced,
  WsMessageFlags,
  WsFolderUpdated,
  WsFolderEmptied,
  WsDraftsChanged,
  WsSnoozeWakeup,
  WsScheduledChanged,
  WsBackfillAllStart,
  WsBackfillProgress,
  WsBackfillComplete,
  WsBackfillAllComplete,
  WsMailImportProgress,
  WsRulesRunComplete,
  WsSecureMessageReply,
  WsNotification,
  WsQrPairing,
  WsChat,
  WsChatTyping,
  WsCalendarReminder,
  WsPush,
]);
export type WsServerEvent = z.infer<typeof WsServerEvent>;
export type WsServerEventType = WsServerEvent['type'];

/**
 * Events the frontend handles but the backend never sends (not wired yet or removed features).
 * `rules_run_complete` is sent by `apps/api/src/routes/rules.ts`, so it is not listed.
 */
export const WsEventsNotSentInV1 = [
  'mail_import_progress',
  'secure_message_reply',
] as const satisfies readonly WsServerEventType[];
