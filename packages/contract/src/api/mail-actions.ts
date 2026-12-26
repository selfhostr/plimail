// Routes under /api/mail that change mail. Behaviour: specs/api/mail-actions.md.
import { z } from 'zod';
import { ErrorBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/mail-actions.md';

// The old backend accepts any 8-4-4-4-12 hex id, whatever its version nibble.
const Id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/** A folder name or path: 1 to 255 characters, no control character. */
export const MailFolderName = z
  .string()
  .min(1)
  .max(255)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
  .refine((s) => !/[\x00-\x1f\x7f]/.test(s), 'control character');

/**
 * Why a folder was not moved: `not_found` (the folder, or the new parent, is not in the account),
 * `protected` (INBOX, a special folder, or a folder holding one), `into_itself` (the new parent is the folder
 * or one of its subfolders), `exists` (the new parent already has a folder of that name), `no_hierarchy`
 * (the server has no subfolders).
 */
export const MailFolderMoveRefusal = z.enum([
  'not_found',
  'protected',
  'into_itself',
  'exists',
  'no_hierarchy',
]);
export const MailFolderMoveError = ErrorBody.extend({ code: MailFolderMoveRefusal });

const IdParams = z.object({ id: Id });
const BulkIds = z.array(Id).min(1).max(500);
const Ok = z.object({ ok: z.literal(true) });

/** Ids whose flag actually changed. */
export const MailBulkFlagResult = z.object({ ok: z.literal(true), updated: z.array(z.string()) });

export const MailBulkDeleteFailReason = z.enum(['not_found', 'no_trash', 'changed', 'imap']);

export const MailBulkDeleteResult = z.object({
  ok: z.literal(true),
  deleted: z.array(z.string()),
  failed: z.array(z.object({ id: z.string(), reason: MailBulkDeleteFailReason })),
});

export const MailBulkMoveResult = z.object({ ok: z.literal(true), moved: z.array(z.string()) });

/**
 * Why a message was not moved to another account. Nothing changed for `not_found`, `busy`, `same_account`
 * (use `mail.bulkMove`), `no_message_id` (its identity cannot be proved before the delete), `changed` (the
 * source UID no longer holds it), `fetch_failed` and `append_failed`: the message is only where it was.
 * `not_verified`: the destination answered the APPEND but the copy could not be found there, so the source
 * was kept and a copy may exist in both accounts. `source_kept`: the copy is confirmed in the destination,
 * but the source could not be removed: the message is in both accounts.
 */
export const MailMoveToAccountFailReason = z.enum([
  'not_found',
  'busy',
  'same_account',
  'no_message_id',
  'changed',
  'fetch_failed',
  'append_failed',
  'not_verified',
  'source_kept',
]);

export const MailBulkMoveToAccountResult = z.object({
  ok: z.literal(true),
  /** Copied to the destination, the copy checked there, then removed from the source. */
  moved: z.array(z.string()),
  failed: z.array(z.object({ id: z.string(), reason: MailMoveToAccountFailReason })),
});

export const MailBulkArchiveResult = z.object({
  ok: z.literal(true),
  archived: z.array(z.string()),
  /** Account ids with no archive folder. */
  noArchiveFolder: z.array(z.string()),
});

/**
 * A conversation as one row of a folder's list: its thread key (`thread_id` of the threaded list), the folder, and
 * the account of the list (absent: the unified inbox, every account in it).
 */
export const MailThreadInFolder = z.object({
  threadId: z.string().min(1).max(998),
  folder: MailFolderName,
  accountId: Id.optional(),
});
const ThreadTargets = z.array(MailThreadInFolder).min(1).max(100);

/** One requested conversation: the ids of its messages the server found in the folder, and those it moved. */
export const MailThreadMoved = z.object({
  threadId: z.string(),
  folder: z.string(),
  accountId: z.string().nullable(),
  ids: z.array(z.string()),
  moved: z.array(z.string()),
});

export const MailArchiveThreadsResult = z.object({
  ok: z.literal(true),
  /** In the order of the request. */
  threads: z.array(MailThreadMoved),
  /** Account ids with no archive folder. */
  noArchiveFolder: z.array(z.string()),
});

export const MailTrashThreadsResult = z.object({ ok: z.literal(true), threads: z.array(MailThreadMoved) });

export const MailMoveThreadsResult = z.object({ ok: z.literal(true), threads: z.array(MailThreadMoved) });

/** Spam and ham: moved (`newUid`), or already there (`alreadyInFolder`). */
export const MailSpamMoveResult = z.union([
  z.object({ ok: z.literal(true), folder: z.string(), newUid: z.number().int().nullable() }),
  z.object({ ok: z.literal(true), alreadyInFolder: z.literal(true), folder: z.string() }),
]);

export const MailUnsubscribeResult = z.union([
  z.object({ ok: z.literal(true), type: z.literal('one-click') }),
  z.object({
    ok: z.literal(true),
    type: z.enum(['url', 'mailto']),
    url: z.string().nullable(),
    mailto: z.string().nullable(),
    /** The one-click request was sent and did not work: nothing is unsubscribed yet. */
    oneClickFailed: z.boolean().optional(),
  }),
]);

export const MailCategory = z.enum(['primary', 'newsletter', 'promotion', 'automated', 'social']);

const SnoozeBody = z.object({ until: z.string() });

// Every route needs a session: 401 is common to all.
const E400 = { 400: ErrorBody, 401: ErrorBody };
const E404 = { ...E400, 404: ErrorBody };
/** A per-user minute budget, with `Retry-After`. */
const E429 = { 429: ErrorBody };

export const mailActionsRoutes = defineRoutes([
  {
    id: 'mail.setRead',
    method: 'PATCH',
    path: '/api/mail/messages/:id/read',
    auth: 'session',
    params: IdParams,
    body: z.object({ read: z.boolean() }),
    responses: { 200: z.object({ ok: z.literal(true), is_read: z.boolean() }), ...E404 },
    spec: `${SPEC}#mailsetread`,
  },
  {
    id: 'mail.setStar',
    method: 'PATCH',
    path: '/api/mail/messages/:id/star',
    auth: 'session',
    params: IdParams,
    body: z.object({ starred: z.boolean() }),
    responses: { 200: z.object({ ok: z.literal(true), is_starred: z.boolean() }), ...E404 },
    spec: `${SPEC}#mailsetstar`,
  },
  {
    id: 'mail.bulkRead',
    method: 'POST',
    path: '/api/mail/messages/bulk-read',
    auth: 'session',
    body: z.object({ ids: BulkIds, read: z.boolean() }),
    responses: { 200: MailBulkFlagResult, ...E400, 500: ErrorBody },
    spec: `${SPEC}#mailbulkread`,
  },
  {
    id: 'mail.bulkStar',
    method: 'POST',
    path: '/api/mail/messages/bulk-star',
    auth: 'session',
    body: z.object({ ids: BulkIds, starred: z.boolean() }),
    responses: { 200: MailBulkFlagResult, ...E400, 500: ErrorBody },
    spec: `${SPEC}#mailbulkstar`,
  },
  {
    id: 'mail.markAllRead',
    method: 'POST',
    path: '/api/mail/mark-all-read',
    auth: 'session',
    body: z.object({ accountId: Id, folder: MailFolderName.optional() }),
    responses: { 200: Ok, ...E404 },
    spec: `${SPEC}#mailmarkallread`,
  },
  {
    id: 'mail.deleteMessage',
    method: 'DELETE',
    path: '/api/mail/messages/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: Ok, ...E404, 409: ErrorBody, 422: ErrorBody, 500: ErrorBody },
    spec: `${SPEC}#maildeletemessage`,
  },
  {
    id: 'mail.bulkDelete',
    method: 'POST',
    path: '/api/mail/messages/bulk-delete',
    auth: 'session',
    body: z.object({ ids: BulkIds }),
    responses: { 200: MailBulkDeleteResult, ...E400, 500: ErrorBody },
    spec: `${SPEC}#mailbulkdelete`,
  },
  {
    id: 'mail.bulkMove',
    method: 'POST',
    path: '/api/mail/messages/bulk-move',
    auth: 'session',
    body: z.object({ ids: BulkIds, folder: MailFolderName }),
    responses: { 200: MailBulkMoveResult, ...E400, 500: ErrorBody },
    spec: `${SPEC}#mailbulkmove`,
  },
  {
    id: 'mail.bulkMoveToAccount',
    method: 'POST',
    path: '/api/mail/messages/bulk-move-to-account',
    auth: 'session',
    body: z.object({ ids: z.array(Id).min(1).max(50), accountId: Id, folder: MailFolderName }),
    responses: { 200: MailBulkMoveToAccountResult, ...E404, 500: ErrorBody },
    spec: `${SPEC}#mailbulkmovetoaccount`,
  },
  {
    id: 'mail.bulkArchive',
    method: 'POST',
    path: '/api/mail/messages/bulk-archive',
    auth: 'session',
    body: z.object({ ids: BulkIds }),
    responses: { 200: MailBulkArchiveResult, ...E400, 500: ErrorBody },
    spec: `${SPEC}#mailbulkarchive`,
  },
  {
    id: 'mail.archiveThreads',
    method: 'POST',
    path: '/api/mail/threads/archive',
    auth: 'session',
    body: z.object({ threads: ThreadTargets }),
    responses: { 200: MailArchiveThreadsResult, ...E400 },
    spec: `${SPEC}#mailarchivethreads`,
  },
  {
    id: 'mail.trashThreads',
    method: 'POST',
    path: '/api/mail/threads/trash',
    auth: 'session',
    body: z.object({ threads: ThreadTargets }),
    responses: { 200: MailTrashThreadsResult, ...E400 },
    spec: `${SPEC}#mailtrashthreads`,
  },
  {
    id: 'mail.moveThreads',
    method: 'POST',
    path: '/api/mail/threads/move',
    auth: 'session',
    body: z.object({ threads: ThreadTargets, folder: MailFolderName }),
    responses: { 200: MailMoveThreadsResult, ...E400 },
    spec: `${SPEC}#mailmovethreads`,
  },
  {
    id: 'mail.copyMessage',
    method: 'POST',
    path: '/api/mail/messages/:id/copy',
    auth: 'session',
    params: IdParams,
    body: z.object({ folder: MailFolderName }),
    responses: {
      200: z.object({ ok: z.literal(true), uid: z.number().int().nullable() }),
      ...E404,
      502: ErrorBody,
    },
    spec: `${SPEC}#mailcopymessage`,
  },
  {
    id: 'mail.markSpam',
    method: 'POST',
    path: '/api/mail/messages/:id/spam',
    auth: 'session',
    params: IdParams,
    responses: { 200: MailSpamMoveResult, ...E404, 422: ErrorBody, 502: ErrorBody },
    spec: `${SPEC}#mailmarkspam`,
  },
  {
    id: 'mail.markHam',
    method: 'POST',
    path: '/api/mail/messages/:id/ham',
    auth: 'session',
    params: IdParams,
    responses: { 200: MailSpamMoveResult, ...E404, 502: ErrorBody },
    spec: `${SPEC}#mailmarkham`,
  },
  {
    id: 'mail.snooze',
    method: 'POST',
    path: '/api/mail/messages/:id/snooze',
    auth: 'session',
    params: IdParams,
    body: SnoozeBody,
    responses: { 200: Ok, ...E404, 500: ErrorBody },
    spec: `${SPEC}#mailsnooze`,
  },
  {
    id: 'mail.changeSnooze',
    method: 'PATCH',
    path: '/api/mail/messages/:id/snooze',
    auth: 'session',
    params: IdParams,
    body: SnoozeBody,
    responses: { 200: z.object({ ok: z.literal(true), until: z.string() }), ...E404 },
    spec: `${SPEC}#mailchangesnooze`,
  },
  {
    id: 'mail.unsnooze',
    method: 'POST',
    path: '/api/mail/messages/:id/unsnooze',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ ok: z.literal(true), restored: z.number().int().positive() }),
      ...E404,
      500: ErrorBody,
    },
    spec: `${SPEC}#mailunsnooze`,
  },
  {
    id: 'mail.createFolder',
    method: 'POST',
    path: '/api/mail/folders',
    auth: 'session',
    body: z.object({ accountId: Id, name: z.string(), parentPath: MailFolderName.nullish() }),
    responses: { 200: z.object({ ok: z.literal(true), path: z.string() }), ...E404, 500: ErrorBody },
    spec: `${SPEC}#mailcreatefolder`,
  },
  {
    id: 'mail.deleteFolder',
    method: 'POST',
    path: '/api/mail/folders/delete',
    auth: 'session',
    body: z.object({ accountId: Id, path: MailFolderName }),
    responses: { 200: Ok, ...E404, 500: ErrorBody },
    spec: `${SPEC}#maildeletefolder`,
  },
  {
    id: 'mail.renameFolder',
    method: 'POST',
    path: '/api/mail/folders/rename',
    auth: 'session',
    body: z.object({ accountId: Id, oldPath: MailFolderName, newName: z.string() }),
    responses: { 200: z.object({ ok: z.literal(true), newPath: z.string() }), ...E404, 500: ErrorBody },
    spec: `${SPEC}#mailrenamefolder`,
  },
  {
    id: 'mail.moveFolder',
    method: 'POST',
    path: '/api/mail/folders/move',
    auth: 'session',
    // `parentPath: null` moves the folder to the top of the account's hierarchy.
    body: z.object({ accountId: Id, path: MailFolderName, parentPath: MailFolderName.nullable() }),
    responses: {
      200: z.object({ ok: z.literal(true), newPath: z.string() }),
      400: z.union([MailFolderMoveError, ErrorBody]),
      401: ErrorBody,
      404: z.union([MailFolderMoveError, ErrorBody]),
      409: MailFolderMoveError,
      502: ErrorBody,
    },
    spec: `${SPEC}#mailmovefolder`,
  },
  {
    id: 'mail.emptyFolder',
    method: 'POST',
    path: '/api/mail/folders/empty',
    auth: 'session',
    body: z.object({ accountId: Id, path: MailFolderName }),
    responses: {
      202: z.object({ ok: z.literal(true), started: z.literal(true) }),
      ...E404,
      409: ErrorBody,
    },
    spec: `${SPEC}#mailemptyfolder`,
  },
  {
    id: 'mail.setCategory',
    method: 'PATCH',
    path: '/api/mail/messages/:id/category',
    auth: 'session',
    params: IdParams,
    body: z.object({ category: MailCategory }),
    responses: { 200: z.object({ ok: z.literal(true), category: MailCategory }), ...E404 },
    spec: `${SPEC}#mailsetcategory`,
  },
  {
    id: 'mail.pinMessage',
    method: 'PATCH',
    path: '/api/mail/messages/:id/pin',
    auth: 'session',
    params: IdParams,
    body: z.object({ pinned: z.boolean() }),
    responses: { 200: z.object({ ok: z.literal(true), pinned: z.boolean() }), ...E404 },
    spec: `${SPEC}#mailpinmessage`,
  },
  {
    id: 'mail.muteThread',
    method: 'PATCH',
    path: '/api/mail/threads/:threadId/mute',
    auth: 'session',
    params: z.object({ threadId: z.string().min(1).max(998) }),
    body: z.object({ muted: z.boolean() }),
    responses: { 200: z.object({ ok: z.literal(true), muted: z.boolean() }), ...E404, 409: ErrorBody },
    spec: `${SPEC}#mailmutethread`,
  },
  {
    id: 'mail.unsubscribe',
    method: 'POST',
    path: '/api/mail/messages/:id/unsubscribe',
    auth: 'session',
    params: IdParams,
    /** `manual=1`: no one-click request, only the sender's page or address. */
    query: z.object({ manual: z.literal('1').optional() }),
    responses: { 200: MailUnsubscribeResult, ...E404, ...E429 },
    spec: `${SPEC}#mailunsubscribe`,
  },
  {
    id: 'mail.unsubscribeDone',
    method: 'POST',
    path: '/api/mail/messages/:id/unsubscribe/done',
    auth: 'session',
    params: IdParams,
    responses: { 200: z.object({ ok: z.literal(true) }), ...E404, ...E429 },
    spec: `${SPEC}#mailunsubscribedone`,
  },
  {
    id: 'mail.syncNow',
    method: 'POST',
    path: '/api/mail/sync',
    auth: 'session',
    body: z.object({ accountId: Id.optional() }),
    responses: { 200: Ok, ...E404, ...E429 },
    spec: `${SPEC}#mailsyncnow`,
  },
  {
    id: 'mail.syncFolders',
    method: 'POST',
    path: '/api/mail/sync-folders',
    auth: 'session',
    body: z.object({ accountId: Id.optional() }),
    responses: { 200: Ok, ...E404, ...E429 },
    spec: `${SPEC}#mailsyncfolders`,
  },
  {
    id: 'mail.syncFolder',
    method: 'POST',
    path: '/api/mail/sync-folder',
    auth: 'session',
    body: z.object({ accountId: Id, folder: MailFolderName }),
    responses: { 200: Ok, ...E404, ...E429 },
    spec: `${SPEC}#mailsyncfolder`,
  },
]);
