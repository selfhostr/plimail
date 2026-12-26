// Mail reading and search: folders and counts, message lists, threads, one message, its body,
// headers, Bcc, reactions, attachments, raw source, the image proxy, and search.
// Behaviour: specs/api/mail-read.md. Objects are not strict: they hold what the frontend reads.
import { z } from 'zod';
import {
  BinaryBody,
  conditionalHeaders,
  ErrorBody,
  etagHeader,
  NoBody,
  queryInt,
  rangeHeaders,
} from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/mail-read.md';

// ── Primitives ──────────────────────────────────────────────────────────────

/** A Postgres BIGINT as node-postgres serializes it: a decimal string (`"4211"`). */
export const BigintString = z.string().regex(/^\d+$/);

/** A TIMESTAMPTZ serialized to JSON: ISO 8601 in UTC (`"2026-11-30T09:12:00.000Z"`). */
export const IsoDateTime = z.iso.datetime();

export const MailAddress = z.object({ name: z.string(), email: z.string() });

/** `to_addresses`, `cc_addresses`, `reply_to`: an array, `null` on old rows. */
export const MailAddressList = z.array(MailAddress).nullable();

/** `messages.category` as stored: null (not chosen yet, shown as `primary`) or a category name. */
export const StoredCategory = z.string().nullable();

/**
 * A message or account id as the old backend checks it: any 8-4-4-4-12 hex, whatever its version nibble
 * (`z.uuid()` would refuse `11111111-1111-1111-1111-111111111111` with a 400 where the old routes looked it up).
 */
const LooseId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const MessageIdParams = z.object({ id: LooseId });

// ── Message rows ────────────────────────────────────────────────────────────

/** Fields every message row carries, whatever the route. */
export const MessageRowBase = z.object({
  id: z.uuid(),
  uid: BigintString,
  folder: z.string(),
  message_id: z.string().nullable(),
  subject: z.string().nullable(),
  from_name: z.string().nullable(),
  from_email: z.string().nullable(),
  to_addresses: MailAddressList,
  cc_addresses: MailAddressList,
  reply_to: MailAddressList,
  in_reply_to: z.string().nullable(),
  thread_references: z.string().nullable(),
  date: IsoDateTime.nullable(),
  snippet: z.string().nullable(),
  is_read: z.boolean(),
  is_starred: z.boolean(),
  has_attachments: z.boolean(),
  account_id: z.uuid(),
  account_name: z.string(),
  account_email: z.string(),
  account_color: z.string(),
  delivery_addresses: z.array(z.string()).nullable(),
  /**
   * Whether the server that received the mail vouches for the sender (specs/api/mail-sender-verified.md). True: it does.
   * False, null or absent: nothing may be drawn that depends on it. In a conversation row it is the opener's.
   */
  sender_verified: z.boolean().nullable().optional(),
  /**
   * The server that received the mail checked its sender and reports a failure. Null or absent: unknown. Read both
   * through `senderState`: only a failure is said to the user, « not verified » alone is not one.
   */
  sender_failed: z.boolean().nullable().optional(),
  /**
   * New backend only: ids of the user's labels on the message (`labels.list`), the labels whose IMAP keyword
   * the message carries. Absent from the old backend: a client reads absent as none.
   */
  labels: z.array(z.string()).optional(),
});

/**
 * Plimail's own state of a row, sent by the server on the list, thread and message rows. Optional so a row from a
 * server that predates them still parses: absent reads as false. `is_muted` is the user's muted thread
 * (`mutedThreads` of the notification preferences) the row belongs to.
 */
const Flags = {
  is_pinned: z.boolean().optional(),
  is_muted: z.boolean().optional(),
  /** The message carries `\Answered`, `$Forwarded`, `$ReplyAll` (the last with `\Answered`, for a reply to all). */
  is_answered: z.boolean().optional(),
  is_forwarded: z.boolean().optional(),
  is_replied_all: z.boolean().optional(),
};

/**
 * `done`: accepted by the sender's server, or said by the person. `page` / `mail`: only given. `failed`: the one-click
 * request did not work. `unknown`: marked by an earlier version, which did not tell these apart.
 */
const UnsubscribeState = z.enum(['done', 'page', 'mail', 'failed', 'unknown']).nullable().optional();

const Unsubscribe = {
  list_unsubscribe: z.string().nullable(),
  list_unsubscribe_post: z.string().nullable(),
};

/** A row of the flat list (`threaded` not set), including the Snoozed view. No `thread_id`. */
export const MessageListItem = MessageRowBase.extend({
  category: StoredCategory,
  ...Unsubscribe,
  ...Flags,
  is_bulk: z.boolean().nullable(),
  reaction_emoji: z.string().nullable(),
  has_contact_photo: z.boolean(),
  /** `conversations=true` lists only: the conversation this mail is shown in. */
  conversation: z
    .object({
      thread_id: z.string(),
      /** Mails of the conversation in every folder, drafts left out (as `message_count`). */
      count: z.int().min(1),
      /** The opener's subject. */
      subject: z.string().nullable(),
      /** `folder`: a mail of the listed folder. `sent`: the user's own reply, shown as context only. */
      role: z.enum(['folder', 'sent']),
      /** The conversation has more mails of the folder than the page carries. */
      more: z.boolean(),
    })
    .optional(),
  /** Snoozed view only. */
  snooze_until: IsoDateTime.nullable().optional(),
  /** Snoozed view only. */
  snoozed_folder: z.string().nullable().optional(),
});

/** A row of the threaded list: the thread's newest message, with the opener's subject and sender. */
export const ThreadListItem = MessageRowBase.extend({
  /** The thread key: never null. */
  thread_id: z.string(),
  reply_from_name: z.string().nullable(),
  reply_from_email: z.string().nullable(),
  /** `sender_verified` of the newest message (`reply_from_email`); the row's own is the opener's. */
  reply_sender_verified: z.boolean().nullable().optional(),
  reply_sender_failed: z.boolean().nullable().optional(),
  reply_subject: z.string().nullable(),
  category: StoredCategory,
  ...Unsubscribe,
  ...Flags,
  is_bulk: z.boolean().nullable(),
  reaction_emoji: z.string().nullable(),
  has_contact_photo: z.boolean(),
  message_count: z.int().min(1),
  unread_count: z.int().min(0),
  others_starred: z.boolean(),
});

/** A message of `GET /api/mail/thread`. */
export const ThreadMessage = MessageRowBase.extend({
  thread_id: z.string().nullable(),
  category: StoredCategory,
  ...Unsubscribe,
  ...Flags,
  unsubscribed_at: IsoDateTime.nullable(),
  unsubscribe_state: UnsubscribeState,
  is_bulk: z.boolean().nullable(),
  reaction_emoji: z.string().nullable(),
  is_draft: z.boolean(),
  in_trash: z.boolean(),
});

/** `GET /api/mail/messages/:id`. No `thread_id`. */
export const MessageDetail = MessageRowBase.extend({
  /** The key `GET /api/mail/thread` takes: how the pane finds the other mails of a flat list's row. */
  thread_id: z.string().nullable().optional(),
  category: StoredCategory,
  ...Unsubscribe,
  ...Flags,
  unsubscribed_at: IsoDateTime.nullable(),
  unsubscribe_state: UnsubscribeState,
});

/** `GET /api/mail/resolve-message`. */
export const ResolvedMessage = MessageDetail.extend({ thread_id: z.string().nullable() });

/** `GET /api/mail/messages/by-message-id`: where a synced message is, for a link from a task (#49). */
export const MessageLocation = z.object({
  id: z.uuid(),
  accountId: z.uuid(),
  folder: z.string(),
  subject: z.string().nullable(),
});

/** A row of `GET /api/search`. */
export const SearchResult = MessageRowBase.extend({ thread_id: z.string().nullable() });

// ── Folders and counts ──────────────────────────────────────────────────────

export const MailFolder = z.object({
  id: z.uuid(),
  account_id: z.uuid(),
  path: z.string(),
  name: z.string(),
  delimiter: z.string().nullable(),
  special_use: z.string().nullable(),
  no_select: z.boolean(),
  /** Observed on the server; null when not known. */
  total_count: z.int().nullable(),
  unread_count: z.int().nullable(),
  cached_total_count: z.int().nullable(),
  cached_unread_count: z.int().nullable(),
  counts_known: z.boolean(),
  counts_stale: z.boolean(),
  server_counts_at: IsoDateTime.nullable().optional(),
  status_attempt_revision: BigintString.nullable().optional(),
  /**
   * False when the user left the folder out of the sync (`accounts.setSyncedFolders`): its rows stay but are
   * no longer refreshed. Always true for INBOX. The new backend always sends it; the old one never did.
   */
  synced: z.boolean().optional(),
});

export const InboxCountSnapshot = z.object({
  totalCount: z.int().nullable(),
  revision: BigintString,
  attemptRevision: BigintString,
  observedAt: IsoDateTime.nullable(),
  stale: z.boolean(),
  known: z.boolean(),
});

export const UnreadCounts = z.object({
  total: z.int().min(0),
  byAccount: z.record(z.uuid(), z.int().nullable()),
  snapshots: z.record(z.uuid(), InboxCountSnapshot),
  complete: z.boolean(),
  snoozed: z.int().min(0),
  scheduled: z.object({ pending: z.int().min(0), attention: z.int().min(0) }),
});

/**
 * Per category of the INBOX (`primary` for NULL): unread rows in `counts`, all rows in `totals`. A user
 * with no account in scope gets `{ counts: {} }`, without `totals`, as from the old backend.
 */
export const CategoryCounts = z.object({
  counts: z.record(z.string(), z.int()),
  totals: z.record(z.string(), z.int()).optional(),
});

// ── Lists ───────────────────────────────────────────────────────────────────

const QueryFlag = z.string();

export const ListMessagesQuery = z.object({
  accountId: z.string().optional(),
  folder: z.string().min(1).max(255).optional(),
  limit: queryInt(z.string()).optional(),
  offset: queryInt(z.string()).optional(),
  unreadOnly: QueryFlag.optional(),
  /** New backend only: `"true"` keeps starred (flagged) messages only, like `unreadOnly` keeps unread ones. */
  starredOnly: QueryFlag.optional(),
  threaded: QueryFlag.optional(),
  /**
   * `"true"`: whole conversations as consecutive rows, each carrying `conversation` (a folder's list, not the
   * Snoozed, label and starred lists, which stay flat). Pages and `total` count conversations.
   */
  conversations: QueryFlag.optional(),
  sort: z.enum(['date', 'from', 'subject']).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
  starredFirst: QueryFlag.optional(),
  /** One of the five categories (`primary` = NULL or `primary`); any other value is ignored. */
  category: z.string().optional(),
  /**
   * New backend only: a label id (`labels.list`): that label's messages only, in every folder but Trash and
   * Junk when no `folder` is named. An id that is not the user's gives an empty list.
   */
  label: z.string().optional(),
  /** New backend only: `nextCursor` of the previous page, for `sort=date` outside Snoozed. Replaces `offset`. */
  cursor: z.string().min(1).max(4096).optional(),
});

/**
 * New backend only: where the next page starts (pass it back as `cursor`), null at the end of the list.
 * Present on every `sort=date` list outside the Snoozed view, absent on the others (page with `offset`).
 */
export const NextCursor = z.string().nullable().optional();

export const FlatMessageList = z.object({
  messages: z.array(MessageListItem),
  total: z.int().min(0),
  /** `conversations=true` lists only: how many conversations (threads) this page holds; `total` counts them too. */
  groups: z.int().min(0).optional(),
  threaded: z.undefined().optional(),
  nextCursor: NextCursor,
});

export const ThreadedMessageList = z.object({
  messages: z.array(ThreadListItem),
  total: z.int().min(0),
  threaded: z.literal(true),
  nextCursor: NextCursor,
});

export const MessageListResponse = z.union([ThreadedMessageList, FlatMessageList]);

export const ThreadQuery = z.object({
  id: z.string().min(1),
  unified: z.string().optional(),
  folder: z.string().optional(),
});

export const ThreadResponse = z.object({
  messages: z.array(ThreadMessage),
  /** Present (true) only when the thread had more than 500 messages: the newest 500 are given. */
  truncated: z.literal(true).optional(),
});

// ── Body and parts ──────────────────────────────────────────────────────────

export const AttachmentInfo = z.object({
  /** IMAP part id: the key of `GET /api/mail/messages/:id/attachments/:part`. */
  part: z.string(),
  filename: z.string(),
  type: z.string(),
  /** Bytes; 0 when unknown. */
  size: z.number().min(0),
  encoding: z.string().optional(),
  disposition: z.string().optional(),
});

/**
 * Why the attachment scan (`mail.getAttachmentScan`) flags a file. The name checks always run; the others
 * need the bytes (`scanned: true`).
 */
export const AttachmentScanReason = z.enum([
  /** The last extension is a program or script (the BLOCK tier: exe, js, scr...). */
  'dangerousExtension',
  /** The last extension is a document that can carry macros or script (the WARN tier: html, svg, docm...). */
  'riskyExtension',
  /** A document or image extension right before a risky one (`facture.pdf.exe`), padding tolerated. */
  'doubleExtension',
  /** Direction controls (U+202E...) in the name: it is written to look like something else. */
  'hiddenName',
  /** The bytes are not what the extension says (a `.pdf` that is not `%PDF`, a `.docx` that is not a ZIP). */
  'typeMismatch',
  /** A Windows, Linux or macOS program under a name that is not one. */
  'executableContent',
  /** Office macros: a macro-enabled extension, a `vbaProject.bin` in the ZIP, a `_VBA_PROJECT` stream. */
  'macros',
  /** An encrypted ZIP entry, RAR or 7z: its content could not be checked. */
  'encryptedArchive',
  /** A password-protected Office file (an OOXML name over an encrypted OLE container). */
  'encryptedDocument',
  /** A ZIP holding a program or script (an entry with a BLOCK extension). */
  'archiveExecutable',
  /** A PDF with JavaScript or an automatic action (`/JavaScript`, `/JS`, `/OpenAction`, `/AA`, `/Launch`). */
  'pdfScript',
]);
export type AttachmentScanReason = z.infer<typeof AttachmentScanReason>;

/** `danger` for a program (by name, content or archive entry) or a disguised one; `warn` for any other reason. */
export const AttachmentScanVerdict = z.enum(['ok', 'warn', 'danger']);
export type AttachmentScanVerdict = z.infer<typeof AttachmentScanVerdict>;

export const AttachmentScan = z.object({
  /** The `part` of the attachment in the body's list. */
  part: z.string(),
  verdict: AttachmentScanVerdict,
  reasons: z.array(AttachmentScanReason),
  /** false when the bytes were not read (too large, fetch failed): only the name was checked. */
  scanned: z.boolean(),
});
export type AttachmentScan = z.infer<typeof AttachmentScan>;

/** One entry per attachment of the body's list, in its order. */
export const AttachmentScanResponse = z.object({ attachments: z.array(AttachmentScan) });

/**
 * `inlineImages=url`: the images the body holds are same-origin URLs of `mail.getInlineImage` instead of
 * `data:` URIs, so an image many mails share is downloaded and kept once.
 */
const InlineImagesMode = z.literal('url').optional();

export const BodyQuery = z.object({
  remoteImages: z.literal('1').optional(),
  original: z.literal('1').optional(),
  prefetch: z.literal('1').optional(),
  inlineImages: InlineImagesMode,
});

export const MessageBody = z.object({
  html: z.string().nullable(),
  darkCss: z.string().nullable(),
  lightOnly: z.boolean(),
  inlineImagesFitted: z.boolean(),
  text: z.string().nullable(),
  attachments: z.array(AttachmentInfo),
  /** OpenPGP mail recognized without a key (decrypt and verify happen in the browser). */
  pgp: z.enum(['encrypted', 'signed']).nullable(),
  hasBlockedRemoteImages: z.boolean(),
  remoteImagesBlocked: z.boolean(),
  remoteImagesProxied: z.boolean(),
  /** Trackers kept from the reader: `trackersBlockedByKind.pixels` + `.links`. */
  trackersBlocked: z.int().min(0),
  /**
   * The split of `trackersBlocked`: distinct open-tracking images (never loaded, whether remote images
   * are blocked or proxied) and links stripped of click-tracking parameters (utm_*, gclid, ...).
   * Optional for older servers.
   */
  trackersBlockedByKind: z.object({ pixels: z.int().min(0), links: z.int().min(0) }).optional(),
  /** As `sender_verified` of the rows, for the message read. Absent: unknown. */
  senderVerified: z.boolean().nullable().optional(),
  /** As `sender_failed` of the rows. Absent or null: unknown. */
  senderFailed: z.boolean().nullable().optional(),
  /** True: a client says in one plain line that the server could not confirm the sender. Anything else: nothing. */
  senderWarning: z.boolean().optional(),
  senderEmail: z.string().nullable(),
  senderName: z.string().nullable(),
  forwardedFromEmail: z.string().nullable(),
  forwardedFromName: z.string().nullable(),
  forwardedVia: z.string().nullable(),
  bccAddresses: z.array(MailAddress),
});

/** The body route's 503 and 504 carry one flag saying why. */
/** Query of `mail.renderBody`: the page theme, and `remoteImages=1` and `inlineImages=url` as in `mail.getBody`. */
export const RenderBodyQuery = z.object({
  theme: z.enum(['dark', 'light']).optional(),
  remoteImages: z.literal('1').optional(),
  inlineImages: InlineImagesMode,
});

/** The Content-Security-Policy of `mail.renderBody`, word for word. */
export const RENDER_BODY_CSP =
  "sandbox allow-same-origin allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

/**
 * Same-origin URL of the body font that `mail.renderBody` declares (`Inter Variable`, latin, woff2). The
 * web app serves the file there; without it the page falls back to the system sans-serif stack.
 */
export const RENDER_BODY_FONT_PATH = '/fonts/inter-latin-wght-normal.woff2';

/** A whole HTML document (`text/html; charset=utf-8`). */
export const HtmlDocument = z.string();

export const BodyFetchError = ErrorBody.extend({
  throttled: z.literal(true).optional(),
  providerLimited: z.literal(true).optional(),
  busy: z.literal(true).optional(),
  unreachable: z.literal(true).optional(),
  timeout: z.literal(true).optional(),
});

export const HeadersResponse = z.object({ headers: z.string(), subject: z.string().nullable() });

export const BccResponse = z.object({ bcc: z.array(MailAddress) });

export const Reaction = z.object({
  id: z.uuid(),
  uid: BigintString,
  folder: z.string(),
  account_id: z.uuid(),
  message_id: z.string().nullable(),
  in_reply_to: z.string().nullable(),
  from_name: z.string().nullable(),
  from_email: z.string().nullable(),
  date: IsoDateTime.nullable(),
  is_read: z.boolean(),
  reaction_emoji: z.string(),
});

export const ReactionsResponse = z.object({ reactions: z.array(Reaction) });

export const ImageQuery = z.object({
  u: z.string().min(1).max(8192),
  w: z.string().optional(),
  /**
   * The signature the body route wrote with the URL. Optional in the schema so that a missing one answers
   * the proxy's own `404` rather than a `400`; declared so that a client generated from openapi.json (the
   * iOS and Android apps) can send it back.
   */
  s: z.string().max(64).optional(),
});

/** Loose on purpose: a hash that is not one, or a missing or wrong signature, is the route's own `404`. */
export const InlineImageParams = z.object({ hash: z.string() });
export const InlineImageQuery = z.object({
  /** The signature the body route wrote with the URL, for this user and this image. */
  s: z.string().optional(),
});

// ── Search ──────────────────────────────────────────────────────────────────

export const SearchQuery = z.object({
  q: z.string().optional(),
  accountId: z.string().optional(),
  folder: z.string().optional(),
  limit: queryInt(z.string()).optional(),
  offset: queryInt(z.string()).optional(),
  window: z.string().max(80).optional().meta({
    description:
      'A random id of the window and of the place it searches from. A newer search with the same one ends this one.',
  }),
});

/** `409`: a newer search of the same window took the place of this one, which was stopped. */
export const SearchReplacedBody = ErrorBody.extend({ code: z.literal('search_replaced') });

/** `query` is the `q` sent, untrimmed; absent when `q` was blank or the user has no account. */
export const SearchResponse = z.object({
  messages: z.array(SearchResult),
  query: z.string().optional(),
});

export const ContactSuggestion = z.object({ email: z.string(), name: z.string().nullable() });

export const ContactSuggestionsResponse = z.object({ contacts: z.array(ContactSuggestion).max(10) });

// ── Routes ──────────────────────────────────────────────────────────────────

const binary = { 200: BinaryBody };

/** `inline=1`: shown in the reading pane, for a PDF or a raster image only (spec: mail.getAttachment). */
export const AttachmentQuery = z.object({ inline: z.literal('1').optional() });

/** Longest side of a thumbnail, in pixels (default 256). */
export const ThumbnailQuery = z.object({ size: z.enum(['128', '256', '512']).optional() });

/** How one leaves a sender: asked for them in one click, on their page, by a mail the person sends, or not at all. */
export const NewsletterMethod = z.enum(['one-click', 'page', 'mail', 'none']);

export const NewsletterSender = z.object({
  accountId: z.string(),
  /** In lower case. */
  address: z.string(),
  name: z.string(),
  /** Mails of the last 90 days outside Trash and Junk, and how many of them were read. */
  count: z.number().int(),
  read: z.number().int(),
  lastAt: IsoDateTime.nullable(),
  /** The mail `mail.unsubscribe` and `mail.unsubscribeDone` are asked about; null when none is left. */
  lastMessageId: z.string().nullable(),
  method: NewsletterMethod,
  /** The host of the sender's page. */
  site: z.string().nullable(),
  /** The server reported that the sender of the last mail is forged. */
  doubtful: z.boolean(),
  /** Nothing says who sent it: neither vouched for nor forged. */
  unchecked: z.boolean(),
  /** To, Cc and delivery addresses of the last mail: a prepared mail leaves from the one that received it. */
  recipients: z.array(z.string()),
  state: z.enum(['done', 'page', 'mail', 'failed']).nullable(),
  stateAt: IsoDateTime.nullable(),
  /** Days between an unsubscription that is done and a mail received more than 10 days after it. */
  writesAgain: z.number().int().nullable(),
  blocked: z.boolean(),
});

export const NewsletterList = z.object({ senders: z.array(NewsletterSender), truncated: z.boolean() });

export const mailReadRoutes = defineRoutes([
  {
    id: 'mail.newsletters',
    method: 'GET',
    path: '/api/mail/newsletters',
    auth: 'session',
    responses: { 200: NewsletterList, 401: ErrorBody, 429: ErrorBody },
    spec: `${SPEC}#mailnewsletters`,
  },
  {
    id: 'mail.newsletterMessages',
    method: 'GET',
    path: '/api/mail/newsletters/messages',
    auth: 'session',
    query: z.object({
      accountId: LooseId,
      address: z.string().min(1).max(500),
      /** `archive` leaves out what is already in the archive. */
      to: z.enum(['archive', 'trash']),
    }),
    responses: {
      200: z.object({ ids: z.array(z.string()) }),
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#mailnewslettermessages`,
  },
  {
    id: 'mail.listFolders',
    method: 'GET',
    path: '/api/accounts/:id/folders',
    auth: 'session',
    params: z.object({ id: z.string() }),
    responses: { 200: z.array(MailFolder), 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#maillistfolders`,
  },
  {
    id: 'mail.unreadCounts',
    method: 'GET',
    path: '/api/mail/unread-counts',
    auth: 'session',
    responses: { 200: UnreadCounts, 401: ErrorBody },
    spec: `${SPEC}#mailunreadcounts`,
  },
  {
    id: 'mail.categoryCounts',
    method: 'GET',
    path: '/api/mail/category-counts',
    auth: 'session',
    query: z.object({ accountId: LooseId.optional() }),
    responses: { 200: CategoryCounts, 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#mailcategorycounts`,
  },
  {
    id: 'mail.listMessages',
    method: 'GET',
    path: '/api/mail/messages',
    auth: 'session',
    query: ListMessagesQuery,
    responses: { 200: MessageListResponse, 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#maillistmessages`,
  },
  {
    id: 'mail.getThread',
    method: 'GET',
    path: '/api/mail/thread',
    auth: 'session',
    query: ThreadQuery,
    responses: { 200: ThreadResponse, 400: ErrorBody, 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#mailgetthread`,
  },
  {
    id: 'mail.getThreadByPath',
    method: 'GET',
    path: '/api/mail/thread/:threadId',
    auth: 'session',
    params: z.object({ threadId: z.string().min(1) }),
    query: z.object({ unified: z.string().optional() }),
    responses: { 200: ThreadResponse, 401: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#mailgetthreadbypath`,
  },
  {
    // Before `mail.getMessage`: the static segment must win over `:id`.
    id: 'mail.messageByMessageId',
    method: 'GET',
    path: '/api/mail/messages/by-message-id',
    auth: 'session',
    query: z.object({ messageId: z.string().min(1).max(1000) }),
    responses: { 200: MessageLocation, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#mailmessagebymessageid`,
  },
  {
    id: 'mail.getMessage',
    method: 'GET',
    path: '/api/mail/messages/:id',
    auth: 'session',
    params: MessageIdParams,
    responses: { 200: MessageDetail, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#mailgetmessage`,
  },
  {
    id: 'mail.resolveMessage',
    method: 'GET',
    path: '/api/mail/resolve-message',
    auth: 'session',
    query: z.object({ ref: z.string().min(1), accountId: LooseId.optional() }),
    responses: { 200: ResolvedMessage, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#mailresolvemessage`,
  },
  {
    id: 'mail.getBody',
    method: 'GET',
    path: '/api/mail/messages/:id/body',
    auth: 'session',
    params: MessageIdParams,
    query: BodyQuery,
    responses: {
      200: MessageBody,
      204: NoBody,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      500: ErrorBody,
      503: BodyFetchError,
      504: BodyFetchError,
    },
    spec: `${SPEC}#mailgetbody`,
  },
  {
    // New (no old-backend route): the body as a sandboxed page of its own, for the reading pane iframe.
    id: 'mail.renderBody',
    method: 'GET',
    path: '/api/mail/messages/:id/render',
    auth: 'session',
    params: MessageIdParams,
    query: RenderBodyQuery,
    responses: {
      200: HtmlDocument,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      500: ErrorBody,
      503: BodyFetchError,
      504: BodyFetchError,
    },
    spec: `${SPEC}#mailrenderbody`,
  },
  {
    id: 'mail.getHeaders',
    method: 'GET',
    path: '/api/mail/messages/:id/headers',
    auth: 'session',
    params: MessageIdParams,
    responses: { 200: HeadersResponse, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#mailgetheaders`,
  },
  {
    id: 'mail.getBcc',
    method: 'GET',
    path: '/api/mail/messages/:id/bcc',
    auth: 'session',
    params: MessageIdParams,
    responses: {
      200: BccResponse,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      409: ErrorBody,
      502: ErrorBody,
    },
    spec: `${SPEC}#mailgetbcc`,
  },
  {
    id: 'mail.getReactions',
    method: 'GET',
    path: '/api/mail/messages/:id/reactions',
    auth: 'session',
    params: MessageIdParams,
    responses: { 200: ReactionsResponse, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#mailgetreactions`,
  },
  {
    id: 'mail.getAttachment',
    method: 'GET',
    path: '/api/mail/messages/:id/attachments/:part',
    auth: 'session',
    params: z.object({ id: LooseId, part: z.string().min(1) }),
    query: AttachmentQuery,
    headers: rangeHeaders,
    responses: {
      ...binary,
      /** A `Range` request (one `bytes=` range). */
      206: BinaryBody,
      /** `If-None-Match` names the ETag. */
      304: NoBody,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      413: ErrorBody,
      415: ErrorBody,
      416: ErrorBody,
      500: ErrorBody,
      /** The mail server could not be reached or was too slow; the same answers as the body. */
      503: ErrorBody,
      504: ErrorBody,
    },
    responseHeaders: {
      200: etagHeader.extend({
        'Accept-Ranges': z.string().meta({ description: 'Always `bytes`.' }),
        'Content-Disposition': z.string(),
      }),
      206: etagHeader.extend({
        'Content-Range': z.string().meta({ description: '`bytes first-last/total`.' }),
        'Content-Disposition': z.string(),
      }),
      304: etagHeader,
      416: z.object({ 'Content-Range': z.string().meta({ description: '`bytes */total`.' }) }),
    },
    spec: `${SPEC}#mailgetattachment`,
  },
  {
    id: 'mail.getAttachmentThumbnail',
    method: 'GET',
    path: '/api/mail/messages/:id/attachments/:part/thumbnail',
    auth: 'session',
    params: z.object({ id: LooseId, part: z.string().min(1) }),
    query: ThumbnailQuery,
    headers: conditionalHeaders,
    responses: {
      /** `image/jpeg`. */
      ...binary,
      304: NoBody,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      413: ErrorBody,
      415: ErrorBody,
      500: ErrorBody,
      503: ErrorBody,
    },
    responseHeaders: {
      200: etagHeader,
      304: etagHeader,
      /** The thumbnail workers are busy. */
      503: z.object({ 'Retry-After': z.int().meta({ description: 'Seconds to wait (5).' }) }),
    },
    spec: `${SPEC}#mailgetattachmentthumbnail`,
  },
  {
    id: 'mail.getAttachmentScan',
    method: 'GET',
    path: '/api/mail/messages/:id/attachment-scan',
    auth: 'session',
    params: MessageIdParams,
    responses: {
      200: AttachmentScanResponse,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#mailgetattachmentscan`,
  },
  {
    id: 'mail.getAttachmentsZip',
    method: 'GET',
    path: '/api/mail/messages/:id/attachments.zip',
    auth: 'session',
    params: MessageIdParams,
    responses: {
      ...binary,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      413: ErrorBody,
      429: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#mailgetattachmentszip`,
  },
  {
    id: 'mail.getImage',
    method: 'GET',
    path: '/api/mail/messages/:id/image',
    auth: 'session',
    params: MessageIdParams,
    query: ImageQuery,
    headers: conditionalHeaders,
    responses: {
      ...binary,
      304: NoBody,
      400: NoBody,
      401: ErrorBody,
      404: NoBody,
      413: NoBody,
      415: NoBody,
      502: NoBody,
    },
    responseHeaders: { 200: etagHeader, 304: etagHeader },
    spec: `${SPEC}#mailgetimage`,
  },
  {
    // New (no old-backend route): one image of a stored body, the same URL for all the mails that hold it.
    id: 'mail.getInlineImage',
    method: 'GET',
    path: '/api/mail/inline/:hash',
    auth: 'session',
    params: InlineImageParams,
    query: InlineImageQuery,
    headers: conditionalHeaders,
    responses: {
      ...binary,
      304: NoBody,
      401: ErrorBody,
      404: NoBody,
    },
    responseHeaders: { 200: etagHeader, 304: etagHeader },
    spec: `${SPEC}#mailgetinlineimage`,
  },
  {
    id: 'mail.getRawMessage',
    method: 'GET',
    path: '/api/mail/messages/:id/raw.eml',
    auth: 'session',
    params: MessageIdParams,
    responses: {
      ...binary,
      400: ErrorBody,
      401: ErrorBody,
      404: ErrorBody,
      413: ErrorBody,
      429: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#mailgetrawmessage`,
  },
  {
    id: 'search.messages',
    method: 'GET',
    path: '/api/search',
    auth: 'session',
    query: SearchQuery,
    responses: {
      200: SearchResponse,
      400: ErrorBody,
      401: ErrorBody,
      409: SearchReplacedBody,
      429: ErrorBody,
      500: ErrorBody,
      503: ErrorBody,
    },
    spec: `${SPEC}#searchmessages`,
  },
  {
    id: 'search.contacts',
    method: 'GET',
    path: '/api/search/contacts',
    auth: 'session',
    query: z.object({ q: z.string().optional() }),
    responses: {
      200: ContactSuggestionsResponse,
      400: ErrorBody,
      401: ErrorBody,
      409: SearchReplacedBody,
      429: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#searchcontacts`,
  },
]);
