import { z } from 'zod';
import { BinaryBody, CodedErrorBody, ErrorBody, NoBody, SmtpDisabledBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

// Compose and send: immediate and held sends, reactions, read receipts, drafts, scheduled send and
// signature images. Behaviour in specs/api/mail-send.md.

const SPEC = 'specs/api/mail-send.md';
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const isoDate = z.string();
const IdParams = z.object({ id: z.string() });

/** An error that may name a refusal (`code`), a state (`status`) and the server clock (`serverNow`). */
export const SendErrorBody = ErrorBody.extend({
  code: z.string().optional(),
  status: z.string().optional(),
  serverNow: z.string().optional(),
  reason: z.string().optional(),
});

export const UploadedAttachment = z.object({
  filename: z.string(),
  /** Base64. */
  content: z.string(),
  contentType: z.string().optional(),
  /** Sent by the frontend as `'base64'`, ignored. */
  encoding: z.string().optional(),
});

/**
 * A part of another message of the user, fetched by the server. `part: 'rfc822'` is the whole message, attached
 * as message/rfc822 (`<subject>.eml`), as `forwardedMessages` does; at most 20 whole messages in all.
 */
export const ForwardedAttachment = z.object({
  messageId: uuid,
  part: z.string(),
  /**
   * An inline image of the quoted original (`mailSend.getQuote`): sent in `multipart/related` with this
   * Content-ID (no angle brackets), so the quote's `cid:` reference shows it. Not with `part: 'rfc822'`.
   */
  contentId: z.string().optional(),
});

/** `mailSend.getQuote`: the original's HTML with its `cid:` references, and the inline images they name. */
export const Quote = z.object({
  html: z.string().nullable(),
  inline: z.array(z.object({ part: z.string(), contentId: z.string(), type: z.string(), size: z.number() })),
});

export const ComposeFont = z.object({
  family: z.string().optional(),
  size: z.string().optional(),
  /** `#rrggbb`: the default colour of the text. */
  color: z.string().optional(),
});

/**
 * An OpenPGP message the browser made (RFC 3156), on an immediate send only (a scheduled message and a draft still
 * answer 400, since their content would be stored). `encrypted`: the armored ciphertext of the whole MIME entity.
 * `signed`: the MIME entity (base64, exactly the bytes that were signed) and its armored detached signature, sent
 * as multipart/signed. Body, quote, signature and files are inside it: none goes in the clear next to it.
 */
export const PgpField = z
  .union([
    z.object({ encrypted: z.string() }),
    z.object({ signed: z.object({ content: z.string(), signature: z.string() }) }),
  ])
  .nullable()
  .optional();

export const DraftPointer = z.object({
  uid: z.union([z.number(), z.string()]).nullable().optional(),
  folder: z.string().nullable().optional(),
  accountId: z.string().nullable().optional(),
  /** The saved copy is encrypted and this client has read it: without it such a draft is never deleted. */
  encrypted: z.boolean().optional(),
});

/** What the composer sends for a message (send, scheduled create, scheduled update). */
export const SendInput = z.object({
  accountId: z.string(),
  aliasId: z.string().optional(),
  /** At most 100 addresses in to, cc and bcc together (400 `Too many recipients (max 100)`). */
  to: z.array(z.string()).min(1).max(100),
  cc: z.array(z.string()).max(100).optional(),
  bcc: z.array(z.string()).max(100).optional(),
  subject: z.string().optional(),
  body: z.string().optional(),
  bodyIsHtml: z.boolean().optional(),
  quotedBody: z.string().optional(),
  quotedBodyHtml: z.string().optional(),
  composeFont: ComposeFont.nullable().optional(),
  editedSignature: z.string().nullable().optional(),
  inReplyTo: z.string().optional(),
  references: z.string().optional(),
  priority: z.enum(['high', 'normal', 'low']).optional(),
  readReceipt: z.boolean().optional(),
  attachments: z.array(UploadedAttachment).max(100).optional(),
  forwardedAttachments: z.array(ForwardedAttachment).max(100).optional(),
  /** Ids from `mailSend.uploadAttachment`: counted in the 25 MB with the other files; 404 `Attachment not found`. */
  uploadedAttachments: z.array(uuid).max(100).optional(),
  forwardedMessages: z.array(uuid).max(20).optional(),
  /**
   * The message this one answers or forwards, so the original is marked once the mail left: `\Answered` for
   * a reply, `\Answered` and `$ReplyAll` for a reply to all, `$Forwarded` for a forward. A message that is not the
   * user's is ignored; a failure to mark never fails the send.
   */
  handled: z.object({ messageId: uuid, kind: z.enum(['reply', 'replyAll', 'forward']) }).optional(),
  pgp: PgpField,
});

export const SendBody = SendInput.extend({
  undoSeconds: z.number().optional(),
  draft: DraftPointer.optional(),
});

/** The answer of a delivered send. Each optional field appears only in the case it names. */
export const SendResult = z.object({
  ok: z.literal(true),
  sentCopySaved: z.literal(false).optional(),
  rejected: z.array(z.string()).optional(),
  sentFolder: z.string().optional(),
  messageId: z.string().optional(),
});

export const HeldSendResult = z.object({
  ok: z.literal(true),
  pending: z.literal(true),
  pendingId: uuid,
  sendAt: isoDate,
  remainingMs: z.number(),
});

/** `mailSend.send` 200: held for the undo window (`pending`), or delivered. */
export const SendOutcome = z.union([HeldSendResult, SendResult]).meta({ id: 'SendOutcome' });

export const HeldSendStatusName = z.enum([
  'pending',
  'sending',
  'sent',
  'failed',
  'cancelled',
  'lost',
  'unknown',
]);

export const HeldSendStatus = z.object({
  status: HeldSendStatusName,
  /** With `sending`: the mail server has the whole message and has not answered yet, which may take minutes. */
  awaitingServer: z.boolean().optional(),
  result: SendResult.optional(),
  error: z.string().optional(),
  code: z.string().optional(),
});

/** `mailSend.cancelSend` 200: cancelled, or too late (`cancelled: false` with the held send's status). */
export const CancelSendResult = z
  .union([
    z.object({ cancelled: z.literal(true) }).meta({ id: 'SendCancelled' }),
    HeldSendStatus.extend({ cancelled: z.literal(false) }).meta({ id: 'SendNotCancelled' }),
  ])
  .meta({ id: 'CancelSendResult' });

export const ReactionBody = z.object({ messageId: uuid, emoji: z.string() });

export const ReadReceiptStatus = z.object({
  status: z.enum(['none', 'done', 'blocked', 'confirm', 'ok']),
  mode: z.enum(['ask', 'always', 'never']),
  reason: z.enum(['multiple_addresses', 'return_path_mismatch']).optional(),
  address: z.string().optional(),
});

export const ReadReceiptAnswer = z.object({
  action: z.enum(['send', 'ignore']),
  confirm: z.boolean().optional(),
});

export const ReplyDraftIndicator = z.union([
  z.object({ exists: z.boolean(), accountId: z.string().optional() }),
  z.object({ unknown: z.literal(true) }),
]);

/** A stored `messages` row, snake_case, as the composer reads it to reopen a draft. */
export const DraftRow = z.object({
  id: z.string(),
  account_id: z.string(),
  folder: z.string(),
  uid: z.number(),
  uid_validity: z.union([z.number(), z.string()]).nullable().optional(),
  message_id: z.string().nullable(),
  subject: z.string().nullable().optional(),
  from_email: z.string().nullable().optional(),
  to_addresses: z.unknown().optional(),
  cc_addresses: z.unknown().optional(),
  bcc_addresses: z.unknown().optional(),
  in_reply_to: z.string().nullable().optional(),
  thread_references: z.string().nullable().optional(),
  thread_id: z.string().nullable().optional(),
  has_attachments: z.boolean().nullable().optional(),
  attachments_complete: z.boolean().nullable().optional(),
});

export const DraftBodyContent = z.object({
  html: z.string().nullable().optional(),
  text: z.string().nullable().optional(),
  /** The draft's attachments, as the message body route lists them: compose sends them from these parts. */
  attachments: z
    .array(z.object({ part: z.string(), filename: z.string(), type: z.string(), size: z.number() }))
    .optional(),
  /** Read from the saved copy's headers (`X-Priority`, `Importance`); absent when they could not be read. */
  priority: z.enum(['high', 'normal', 'low']).optional(),
  /** Whether the saved copy asks for a read receipt (`Disposition-Notification-To`); absent likewise. */
  readReceipt: z.boolean().optional(),
});

/** A file kept by `mailSend.uploadAttachment` until a send or a draft uses it. */
export const AttachmentUpload = z.object({
  id: uuid,
  filename: z.string(),
  contentType: z.string(),
  size: z.number().int(),
  expiresAt: z.string(),
  /** `mailSend.saveDraft` takes it in `inlineUploads`: a picture, on a server that knows the field. */
  inline: z.literal(true).optional(),
});

export const DraftAttachment = z.object({
  filename: z.string(),
  contentBase64: z.string(),
  contentType: z.string().optional(),
});

export const SaveDraftBody = z.object({
  accountId: z.string(),
  aliasId: z.string().optional(),
  to: z.union([z.string(), z.array(z.string())]).optional(),
  cc: z.array(z.string()).optional(),
  bcc: z.array(z.string()).optional(),
  subject: z.string().optional(),
  body: z.string().optional(),
  bodyIsHtml: z.boolean().optional(),
  quotedBody: z.string().optional(),
  quotedBodyHtml: z.string().optional(),
  editedSignature: z.string().nullable().optional(),
  inReplyTo: z.string().optional(),
  references: z.string().optional(),
  /** Written to the saved copy as on a send; `getReplyDraft?open=true` gives them back. */
  priority: z.enum(['high', 'normal', 'low']).optional(),
  readReceipt: z.boolean().optional(),
  existingUid: z.union([z.number(), z.string()]).optional(),
  existingFolder: z.string().optional(),
  existingAccountId: z.string().optional(),
  /** This client has read the encrypted draft it replaces: without it the save is `409 draft_encrypted`. */
  existingEncrypted: z.boolean().optional(),
  /** Up to 5 files and 15 MB, unless `uploadedAttachments` is used: then 100 files and 25 MB together. */
  attachments: z.array(DraftAttachment).max(100).optional(),
  /** Ids from `mailSend.uploadAttachment`. */
  uploadedAttachments: z.array(uuid).max(100).optional(),
  /**
   * Ids of uploaded pictures (their upload answered `inline: true`) that `body` shows as `src="upload:<id>"`: the
   * draft is saved as if it held their `data:` images. 404 `Attachment not found`, nothing saved.
   */
  inlineUploads: z.array(uuid).max(100).optional(),
  /** Parts of other messages, as in `SendInput`: a forward saved as a draft keeps them. */
  forwardedAttachments: z.array(ForwardedAttachment).max(100).optional(),
  includeIdentity: z.boolean().optional(),
  fromScheduled: z.object({ id: z.string(), editToken: z.string() }).optional(),
  /** `encrypted` only: the draft encrypted to the user's own key, with nothing of it in the clear beside. */
  pgp: PgpField,
});

export const SaveDraftResult = z.object({
  uid: z.number().nullable(),
  folder: z.string(),
  messageId: z.string().optional(),
  scheduledRemoved: z.boolean().optional(),
});

export const ScheduledSendStatus = z.enum([
  'scheduled',
  'editing',
  'sending',
  'paused',
  'failed',
  'uncertain',
  'cancelled',
  'sent',
]);

export const ScheduledSummary = z.object({
  subject: z.string(),
  to: z.array(z.string()),
  ccCount: z.number(),
  bccCount: z.number(),
  snippet: z.string(),
  attachmentCount: z.number(),
});

export const ScheduledSentResult = z.object({
  sentFolder: z.string().nullable(),
  messageId: z.string().nullable(),
  sentCopySaved: z.boolean().nullable(),
  /** `no_sent_folder`, `not_in_sent`, `sent_lookup_failed`, `account_missing`, `account_disabled` (spec, "The scheduled sender"). */
  sentCopyReason: z.string().optional(),
  rejected: z.array(z.string()),
  deferred: z.array(z.string()),
  lateReason: z.string().optional(),
});

export const ScheduledMessage = z.object({
  id: uuid,
  accountId: z.string(),
  status: ScheduledSendStatus,
  sendAt: isoDate,
  dueAt: isoDate,
  timeZone: z.string().nullable(),
  version: z.number(),
  attempts: z.number(),
  restoreUntil: isoDate.nullable(),
  sendingNow: z.boolean(),
  sentAt: isoDate.nullable(),
  sentLate: z.boolean().nullable(),
  pauseReason: z.string().nullable(),
  failureCode: z.string().nullable(),
  failureDetail: z.string().nullable(),
  /** Null once sent: the content is deleted. */
  summary: ScheduledSummary.nullable(),
  result: ScheduledSentResult.nullable(),
});

export const ScheduledSpec = z.object({
  v: z.number(),
  messageId: z.string(),
  aliasId: z.string().nullable(),
  to: z.array(z.string()),
  cc: z.array(z.string()),
  bcc: z.array(z.string()),
  subject: z.string(),
  body: z.string(),
  bodyIsHtml: z.boolean(),
  quotedBody: z.string().nullable(),
  quotedBodyHtml: z.string().nullable(),
  signature: z.string().nullable(),
  plaintextEmail: z.boolean(),
  inReplyTo: z.string().nullable(),
  references: z.string().nullable(),
  priority: z.enum(['high', 'normal', 'low']),
  readReceipt: z.boolean().optional(),
  composeFont: ComposeFont.optional(),
  compose: z.record(z.string(), z.unknown()).optional(),
});

export const ScheduledAttachmentMeta = z.object({
  index: z.number(),
  filename: z.string(),
  contentType: z.string(),
  size: z.number(),
  kind: z.string(),
});

export const ScheduledDetail = ScheduledMessage.extend({
  spec: ScheduledSpec.nullable(),
  attachments: z.array(ScheduledAttachmentMeta),
});

export const CreateScheduledBody = SendInput.extend({
  sendAt: z.union([z.string(), z.number()]),
  timeZone: z.string().optional(),
  clientKey: uuid,
  compose: z.record(z.string(), z.unknown()).optional(),
  draft: DraftPointer.optional(),
});

export const UpdateScheduledBody = SendInput.extend({
  editToken: uuid,
  version: z.number().int(),
  keepAttachments: z.array(z.number().int().min(0)).optional(),
  sendAt: z.union([z.string(), z.number()]).optional(),
  sendNow: z.boolean().optional(),
  timeZone: z.string().optional(),
  confirm: z.boolean().optional(),
  compose: z.record(z.string(), z.unknown()).optional(),
});

export const ScheduledAccepted = z.object({ id: uuid, sendAt: isoDate, status: ScheduledSendStatus });

export const SendNowAnswer = z.object({
  status: z.literal('scheduled'),
  sendAt: isoDate,
  undoToken: z.string(),
  undoUntil: isoDate,
});

export const ScheduledState = z.object({
  status: ScheduledSendStatus,
  sendAt: isoDate,
  pauseReason: z.string().optional(),
});

export const EditHold = z.object({
  editToken: uuid,
  editLeaseUntil: isoDate,
  version: z.number(),
  statusBefore: z.string().nullable(),
});

export const SignatureImage = z.object({
  id: uuid,
  url: z.string(),
  width: z.number(),
  height: z.number(),
});

const confirmBody = z.object({ confirm: z.boolean().optional() });

/** The headers `mailSend.send` reads: one stable key per logical send, reused on every retry. */
export const SendHeaders = z.object({
  'X-Idempotency-Key': z
    .string()
    .optional()
    .meta({
      description:
        'One key per logical send (a UUID), reused on every retry of it; cut to 128 characters, scoped ' +
        'to the user. A retry after the send finished gets the same answer (kept 24 h); one sent while ' +
        'the first is still being delivered gets 409, and one whose content changed 409 send_changed.',
    }),
});

/** The upload's file name, which the raw body cannot carry. */
export const UploadHeaders = z.object({
  'X-Filename': z.string().meta({
    description:
      'The file name, `encodeURIComponent`-encoded (at most 200 characters decoded, no path separator or ' +
      'control character): 400 when missing or unsafe.',
  }),
});

export const mailSendRoutes = defineRoutes([
  {
    id: 'mailSend.send',
    method: 'POST',
    path: '/api/mail/send',
    auth: 'session',
    headers: SendHeaders,
    body: SendBody,
    responses: {
      200: SendOutcome,
      202: HeldSendResult,
      400: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      409: SendErrorBody,
      429: SendErrorBody,
      500: SendErrorBody,
      502: SendErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#mailsendsend`,
  },
  {
    id: 'mailSend.sendReaction',
    method: 'POST',
    path: '/api/mail/send/reaction',
    auth: 'session',
    body: ReactionBody,
    responses: {
      200: SendResult.extend({ emoji: z.string() }),
      400: SendErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      409: SendErrorBody,
      422: SendErrorBody,
      500: SendErrorBody,
      502: ErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#mailsendsendreaction`,
  },
  {
    id: 'mailSend.sendStatus',
    method: 'GET',
    path: '/api/mail/send/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: HeldSendStatus, 400: ErrorBody },
    spec: `${SPEC}#mailsendsendstatus`,
  },
  {
    id: 'mailSend.cancelSend',
    method: 'POST',
    path: '/api/mail/send/:id/cancel',
    auth: 'session',
    params: IdParams,
    responses: {
      200: CancelSendResult,
      400: ErrorBody,
    },
    spec: `${SPEC}#mailsendcancelsend`,
  },
  {
    id: 'mailSend.sendHeldNow',
    method: 'POST',
    path: '/api/mail/send/:id/now',
    auth: 'session',
    params: IdParams,
    responses: {
      200: HeldSendStatus.extend({ started: z.boolean() }),
      400: ErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#mailsendsendheldnow`,
  },
  {
    id: 'mailSend.getReadReceipt',
    method: 'GET',
    path: '/api/mail/messages/:id/receipt',
    auth: 'session',
    params: IdParams,
    responses: {
      200: ReadReceiptStatus,
      400: ErrorBody,
      404: ErrorBody,
      409: ErrorBody,
      500: ErrorBody,
      502: ErrorBody,
    },
    spec: `${SPEC}#mailsendgetreadreceipt`,
  },
  {
    id: 'mailSend.answerReadReceipt',
    method: 'POST',
    path: '/api/mail/messages/:id/receipt',
    auth: 'session',
    params: IdParams,
    body: ReadReceiptAnswer,
    responses: {
      200: z.object({ status: z.enum(['done', 'ignored', 'sent']) }),
      400: ErrorBody,
      403: ErrorBody,
      404: ErrorBody,
      409: SendErrorBody,
      500: ErrorBody,
      502: ErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#mailsendanswerreadreceipt`,
  },
  {
    id: 'mailSend.replyDraftIndicators',
    method: 'POST',
    path: '/api/mail/reply-drafts/indicators',
    auth: 'session',
    body: z.object({
      ids: z.array(uuid).max(100),
      accountId: uuid.optional(),
      threaded: z.union([z.boolean(), z.literal('true')]).optional(),
    }),
    responses: {
      200: z.object({ indicators: z.record(z.string(), ReplyDraftIndicator) }),
      400: ErrorBody,
      503: ErrorBody,
    },
    spec: `${SPEC}#mailsendreplydraftindicators`,
  },
  {
    id: 'mailSend.getQuote',
    method: 'GET',
    path: '/api/mail/messages/:id/quote',
    auth: 'session',
    params: IdParams,
    responses: {
      200: Quote,
      400: ErrorBody,
      404: ErrorBody,
      502: ErrorBody,
    },
    spec: `${SPEC}#mailsendgetquote`,
  },
  {
    id: 'mailSend.getReplyDraft',
    method: 'GET',
    path: '/api/mail/messages/:id/reply-draft',
    auth: 'session',
    params: IdParams,
    query: z.object({
      accountId: z.string().optional(),
      threaded: z.string().optional(),
      open: z.string().optional(),
    }),
    responses: {
      200: z.object({ draft: DraftRow.nullable(), body: DraftBodyContent.optional() }),
      400: ErrorBody,
      404: ErrorBody,
      409: ErrorBody,
      503: ErrorBody,
    },
    spec: `${SPEC}#mailsendgetreplydraft`,
  },
  {
    id: 'mailSend.saveDraft',
    method: 'POST',
    path: '/api/mail/draft',
    auth: 'session',
    body: SaveDraftBody,
    responses: {
      200: SaveDraftResult,
      400: ErrorBody,
      404: ErrorBody,
      409: ErrorBody,
      422: ErrorBody,
      429: CodedErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#mailsendsavedraft`,
  },
  {
    id: 'mailSend.deleteDraft',
    method: 'DELETE',
    path: '/api/mail/draft/:uid',
    auth: 'session',
    params: z.object({ uid: z.string() }),
    query: z.object({ accountId: z.string(), folder: z.string(), encrypted: z.enum(['1']).optional() }),
    responses: {
      200: z.object({ ok: z.literal(true) }),
      400: ErrorBody,
      404: ErrorBody,
      409: ErrorBody,
      500: ErrorBody,
    },
    spec: `${SPEC}#mailsenddeletedraft`,
  },
  {
    id: 'mailSend.createScheduled',
    method: 'POST',
    path: '/api/mail/scheduled',
    auth: 'session',
    body: CreateScheduledBody,
    responses: {
      200: ScheduledAccepted,
      201: ScheduledAccepted,
      400: SendErrorBody,
      404: ErrorBody,
      409: SendErrorBody,
      413: SendErrorBody,
      422: SendErrorBody,
      429: SendErrorBody,
      502: SendErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#mailsendcreatescheduled`,
  },
  {
    id: 'mailSend.listScheduled',
    method: 'GET',
    path: '/api/mail/scheduled',
    auth: 'session',
    responses: { 200: z.object({ messages: z.array(ScheduledMessage), moreSent: z.boolean() }) },
    spec: `${SPEC}#mailsendlistscheduled`,
  },
  {
    id: 'mailSend.countScheduled',
    method: 'GET',
    path: '/api/mail/scheduled/count',
    auth: 'session',
    query: z.object({ accountId: z.string() }),
    responses: { 200: z.object({ count: z.number() }), 404: ErrorBody },
    spec: `${SPEC}#mailsendcountscheduled`,
  },
  {
    id: 'mailSend.getScheduled',
    method: 'GET',
    path: '/api/mail/scheduled/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: ScheduledDetail, 404: ErrorBody, 500: SendErrorBody },
    spec: `${SPEC}#mailsendgetscheduled`,
  },
  {
    id: 'mailSend.getScheduledAttachment',
    method: 'GET',
    path: '/api/mail/scheduled/:id/attachments/:index',
    auth: 'session',
    params: z.object({ id: z.string(), index: z.string() }),
    responses: { 200: BinaryBody, 404: ErrorBody, 500: SendErrorBody },
    spec: `${SPEC}#mailsendgetscheduledattachment`,
  },
  {
    id: 'mailSend.holdScheduled',
    method: 'POST',
    path: '/api/mail/scheduled/:id/hold',
    auth: 'session',
    params: IdParams,
    body: z.object({ editToken: uuid.nullable().optional(), takeover: z.boolean().optional() }),
    responses: { 200: EditHold, 400: ErrorBody, 404: ErrorBody, 409: SendErrorBody },
    spec: `${SPEC}#mailsendholdscheduled`,
  },
  {
    id: 'mailSend.releaseScheduled',
    method: 'POST',
    path: '/api/mail/scheduled/:id/release',
    auth: 'session',
    params: IdParams,
    body: z.object({ editToken: uuid, keepPaused: z.boolean().optional() }),
    responses: {
      200: z.object({ status: ScheduledSendStatus }),
      400: ErrorBody,
      404: ErrorBody,
      409: SendErrorBody,
    },
    spec: `${SPEC}#mailsendreleasescheduled`,
  },
  {
    id: 'mailSend.updateScheduled',
    method: 'PUT',
    path: '/api/mail/scheduled/:id',
    auth: 'session',
    params: IdParams,
    body: UpdateScheduledBody,
    responses: {
      200: z.union([
        SendNowAnswer.extend({ id: uuid, version: z.number() }),
        ScheduledAccepted.extend({ version: z.number() }),
      ]),
      400: SendErrorBody,
      404: ErrorBody,
      409: SendErrorBody,
      413: SendErrorBody,
      422: SendErrorBody,
      500: SendErrorBody,
      502: ErrorBody,
    },
    spec: `${SPEC}#mailsendupdatescheduled`,
  },
  {
    id: 'mailSend.rescheduleScheduled',
    method: 'PATCH',
    path: '/api/mail/scheduled/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({
      sendAt: z.union([z.string(), z.number()]),
      timeZone: z.string().optional(),
      confirm: z.boolean().optional(),
    }),
    responses: {
      200: z.object({ status: z.literal('scheduled'), sendAt: isoDate }),
      400: SendErrorBody,
      404: ErrorBody,
      409: SendErrorBody,
    },
    spec: `${SPEC}#mailsendreschedulescheduled`,
  },
  {
    id: 'mailSend.sendScheduledNow',
    method: 'POST',
    path: '/api/mail/scheduled/:id/send-now',
    auth: 'session',
    params: IdParams,
    body: confirmBody.extend({ editToken: uuid.nullable().optional() }),
    responses: {
      200: SendNowAnswer,
      400: ErrorBody,
      404: ErrorBody,
      409: SendErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#mailsendsendschedulednow`,
  },
  {
    id: 'mailSend.undoScheduledSendNow',
    method: 'POST',
    path: '/api/mail/scheduled/:id/send-now/undo',
    auth: 'session',
    params: IdParams,
    body: z.object({ undoToken: z.string() }),
    responses: { 200: ScheduledState, 404: ErrorBody, 409: SendErrorBody },
    spec: `${SPEC}#mailsendundoscheduledsendnow`,
  },
  {
    id: 'mailSend.resumeScheduled',
    method: 'POST',
    path: '/api/mail/scheduled/:id/resume',
    auth: 'session',
    params: IdParams,
    body: confirmBody,
    responses: {
      200: z.object({ status: z.literal('scheduled'), sendAt: isoDate }),
      404: ErrorBody,
      409: SendErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#mailsendresumescheduled`,
  },
  {
    id: 'mailSend.sendScheduledAnyway',
    method: 'POST',
    path: '/api/mail/scheduled/:id/send-anyway',
    auth: 'session',
    params: IdParams,
    body: confirmBody,
    responses: {
      200: z.object({ status: z.literal('scheduled'), sendAt: isoDate }),
      404: ErrorBody,
      409: SendErrorBody,
      503: SmtpDisabledBody,
    },
    spec: `${SPEC}#mailsendsendscheduledanyway`,
  },
  {
    id: 'mailSend.markScheduledSent',
    method: 'POST',
    path: '/api/mail/scheduled/:id/mark-sent',
    auth: 'session',
    params: IdParams,
    responses: { 200: z.object({ status: z.literal('sent') }), 404: ErrorBody, 409: SendErrorBody },
    spec: `${SPEC}#mailsendmarkscheduledsent`,
  },
  {
    id: 'mailSend.cancelScheduled',
    method: 'POST',
    path: '/api/mail/scheduled/:id/cancel',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ status: z.literal('cancelled'), undoUntil: isoDate }),
      404: ErrorBody,
      409: SendErrorBody,
    },
    spec: `${SPEC}#mailsendcancelscheduled`,
  },
  {
    id: 'mailSend.restoreScheduled',
    method: 'POST',
    path: '/api/mail/scheduled/:id/restore',
    auth: 'session',
    params: IdParams,
    responses: { 200: ScheduledState, 404: ErrorBody, 409: SendErrorBody, 422: SendErrorBody },
    spec: `${SPEC}#mailsendrestorescheduled`,
  },
  {
    id: 'mailSend.deleteScheduled',
    method: 'DELETE',
    path: '/api/mail/scheduled/:id',
    auth: 'session',
    params: IdParams,
    responses: { 204: NoBody, 404: ErrorBody, 409: SendErrorBody },
    spec: `${SPEC}#mailsenddeletescheduled`,
  },
  {
    // New: the file is sent once, raw, and the compose form then names it by id (`uploadedAttachments`) in every
    // autosave and in the send. Kept 24 hours after its last use, owner only.
    id: 'mailSend.uploadAttachment',
    method: 'POST',
    path: '/api/mail/attachments',
    auth: 'session',
    headers: UploadHeaders,
    body: BinaryBody,
    responses: {
      201: AttachmentUpload,
      400: ErrorBody,
      413: ErrorBody.extend({ maxBytes: z.number().int(), code: z.string().optional() }),
      415: ErrorBody,
      429: SendErrorBody,
    },
    spec: `${SPEC}#mailsenduploadattachment`,
  },
  {
    id: 'mailSend.deleteAttachment',
    method: 'DELETE',
    path: '/api/mail/attachments/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: z.object({ ok: z.literal(true) }), 404: ErrorBody },
    spec: `${SPEC}#mailsenddeleteattachment`,
  },
  {
    id: 'mailSend.uploadSignatureImage',
    method: 'POST',
    path: '/api/signature-images',
    auth: 'session',
    body: BinaryBody,
    responses: {
      201: SignatureImage,
      400: ErrorBody,
      409: SendErrorBody,
      413: ErrorBody,
      415: ErrorBody,
      429: ErrorBody,
    },
    spec: `${SPEC}#mailsenduploadsignatureimage`,
  },
  {
    id: 'mailSend.getSignatureImage',
    method: 'GET',
    path: '/api/signature-images/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: BinaryBody, 404: NoBody },
    spec: `${SPEC}#mailsendgetsignatureimage`,
  },
]);
