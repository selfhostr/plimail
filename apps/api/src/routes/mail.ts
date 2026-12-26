// Mail routes: reading (contract mailReadRoutes, specs/api/mail-read.md) and actions (contract
// mailActionsRoutes, specs/api/mail-actions.md). Sending is another module. The image proxy and the
// one-click unsubscribe reach third parties through the outbound guard (mail/outbound.ts).

import { MailCategory, mailActionsRoutes, mailReadRoutes } from '@plimail/contract';
import { QueryStoppedError } from '@plimail/core';
import { isConnectionRefusal } from '@plimail/imap';
import { boundHeaderBlock, loadInlineImages, sniffImageType } from '@plimail/mime';
import { smtpDisabled } from '@plimail/smtp';
import type { Context } from 'hono';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { AppEnv } from '../env.ts';
import { listLabels } from '../labels/store.ts';
import {
  bulkArchive,
  bulkDelete,
  bulkMove,
  copyMessage,
  deleteMessage,
  markAllRead,
  moveSpam,
  setFlags,
} from '../mail/actions.ts';
import { AttachmentScanner } from '../mail/attachmentScanner.ts';
import { attachmentKey, partReader, serveAttachment, serveThumbnail } from '../mail/attachmentServe.ts';
import {
  attachmentSafetyHeaders,
  attachmentsOf,
  BODY_FETCH_TIMEOUT_MS,
  BODY_REPAIR_TIMEOUT_MS,
  bccFromHeaders,
  bodyImagePrefs,
  bodyRow,
  contentDisposition,
  FetchTimeoutError,
  fetchBodyInto,
  hasStoredBody,
  headersFromRow,
  headerText,
  imagePrefs,
  MAX_ATTACHMENT_BYTES,
  MAX_RAW_BYTES,
  MAX_ZIP_BYTES,
  MAX_ZIP_FILES,
  messageIdFromHeaders,
  needsRepair,
  PREVIEW_CSP,
  previewType,
  safeFilename,
  sameMessageId,
  serveBody,
  servedAttachmentType,
  subjectFromHeaders,
  truncateName,
  uniqueNames,
  withBodyImages,
  withTimeout,
} from '../mail/body.ts';
import { type MailContext, MailRuntime } from '../mail/context.ts';
import { MailOps } from '../mail/engine.ts';
import {
  createFolder,
  deleteFolder,
  emptyFolder,
  FolderMoveError,
  moveFolder,
  renameFolder,
} from '../mail/folders.ts';
import {
  fetchImage,
  IMAGE_FAILURE_CACHE_CONTROL,
  ImageFailure,
  imageHeaders,
  imageKey,
  imageRefsOf,
  imageSignatureValid,
  imageSigner,
  proxyWidth,
} from '../mail/imageProxy.ts';
import {
  type InlineImageSigner,
  imageRoomCss,
  inlineImageHeaders,
  inlineImageSigner,
  inlineSignatureValid,
} from '../mail/inlineImageUrls.ts';
import { categoryCounts, cursorPageable, decodeCursor, listMessages, pageOf } from '../mail/lists.ts';
import { moveToAccount } from '../mail/moveToAccount.ts';
import {
  listNewsletters,
  newsletterMessageIds,
  type SenderState,
  setSenderState,
} from '../mail/newsletters.ts';
import { type Outbound, systemOutbound } from '../mail/outbound.ts';
import { PartSizes, pullStream } from '../mail/partStream.ts';
import { setMessagePinned, setThreadMuted } from '../mail/pinMute.ts';
import {
  cadenceOf,
  getMessage,
  getReactions,
  getThread,
  listFolders,
  messageByMessageId,
  messageIdForms,
  resolveMessage,
  unreadCounts,
} from '../mail/reads.ts';
import { RENDER_HEADERS, renderDocument } from '../mail/render.ts';
import { SearchTimeoutError, searchMessages, suggestContacts } from '../mail/search.ts';
import { changeSnooze, parseSnoozeUntil, snooze, unsnooze } from '../mail/snooze.ts';
import { enabledAccounts, ownedAccount, ownedMessage, ownedMessages, refOf } from '../mail/store.ts';
import { archiveThreads, moveThreads, trashThreads } from '../mail/threadActions.ts';
import {
  THUMBNAIL_MAX_INPUT_BYTES,
  type ThumbnailSize,
  Thumbnails,
  thumbnailKind,
} from '../mail/thumbnails.ts';
import { dkimCoversUnsubscribe, unsubscribe } from '../mail/unsubscribe.ts';
import { zipStream } from '../mail/zip.ts';
import type { Api, InputPart, RouteModule } from '../route.ts';

type ReadRoute = (typeof mailReadRoutes)[number];
type ActionRoute = (typeof mailActionsRoutes)[number];

function readRoute<I extends ReadRoute['id']>(id: I): Extract<ReadRoute, { id: I }> {
  return mailReadRoutes.find((r) => r.id === id) as Extract<ReadRoute, { id: I }>;
}
function actionRoute<I extends ActionRoute['id']>(id: I): Extract<ActionRoute, { id: I }> {
  return mailActionsRoutes.find((r) => r.id === id) as Extract<ActionRoute, { id: I }>;
}

type Status = 400 | 404 | 409 | 413 | 415 | 416 | 422 | 429 | 500 | 502 | 503 | 504;

const fail = (c: Context<AppEnv>, status: Status, error: string, extra: Record<string, unknown> = {}) =>
  c.json({ error, ...extra }, status);

/** A 400 with the old backend's message, picked from the first failing field. */
const invalidWith =
  (pick: (part: InputPart, field: string, issue: z.core.$ZodIssue) => string) =>
  (c: Context<AppEnv>, part: InputPart, error: z.ZodError) => {
    const issue = error.issues[0] as z.core.$ZodIssue;
    return fail(c, 400, pick(part, String(issue.path[0] ?? ''), issue));
  };

const fixed = (message: string) => invalidWith(() => message);

/** Per-user minute budgets of the routes that start engine or outbound work (in memory, per process). */
export const ACTION_LIMITS = {
  sync: { max: 20, error: 'Too many sync requests, try again in a minute' },
  syncFolders: { max: 10, error: 'Too many sync requests, try again in a minute' },
  // Also sent by the front on its own when a folder opens with no local mail.
  syncFolder: { max: 60, error: 'Too many sync requests, try again in a minute' },
  unsubscribe: { max: 20, error: 'Too many unsubscribe requests, try again in a minute' },
  // The list and the ids of a sender's mails: each scans the mails of 90 days.
  newsletters: { max: 60, error: 'Too many requests, try again in a minute' },
} as const;

/** The 429 (with Retry-After) once the user spent `kind`'s minute budget, else null. */
function overBudget(c: Context<AppEnv>, kind: keyof typeof ACTION_LIMITS) {
  const { max, error } = ACTION_LIMITS[kind];
  const rate = c.get('deps').mailAccounts.rateLimiter.consume(`${kind}:${c.get('userId')}`, max, 60_000);
  if (!rate.limited) return null;
  c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
  return fail(c, 429, error);
}

/** A bad id gets `message`; a bad query the default `Invalid query: <field>: <issue>`. */
const idOrQuery = (message: string) =>
  invalidWith((part, _field, issue) =>
    part === 'params' ? message : `Invalid ${part}: ${issue.path.join('.')}: ${issue.message}`,
  );

/** Bulk bodies: `ids` first, then the flag. */
const bulkInvalid = (badIds: string, flag?: [string, string]) =>
  invalidWith((_part, field, issue) => {
    if (field === 'ids') {
      if (issue.path.length > 1) return badIds;
      if (issue.code === 'too_big') return 'Too many ids — maximum 500 per request';
      return 'ids array required';
    }
    if (flag && field === flag[0]) return flag[1];
    return 'ids array required';
  });

const downloadHeaders = (type: string, name: string, size: number) => ({
  'Content-Type': servedAttachmentType(type),
  'Content-Disposition': contentDisposition(name),
  'Content-Length': String(size),
  ...attachmentSafetyHeaders,
});

const download = (bytes: Uint8Array, type: string, name: string) =>
  new Response(bytes, { status: 200, headers: downloadHeaders(type, name, bytes.byteLength) });

const NOT_PREVIEWABLE = 'Not previewable';

/** The mail routes on a runtime of their own; tests pass one to wait for the background work. */

const NETWORK_CODES = new Set([
  'ETIMEOUT',
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'NoConnection',
  'ClosedAfterConnectTLS',
  'ClosedAfterConnectText',
]);
const NETWORK_TEXT =
  /failed to receive greeting|socket hang up|socket timeout|connection (closed|reset|lost)|unexpected close|closed unexpectedly|client network socket disconnected|\bETIMEDOUT\b|\bECONNRESET\b|\bECONNREFUSED\b|\bEPIPE\b|\bENOTFOUND\b|nothing received for|ssl routines|tls (handshake|connection)|certificate|self[- ]signed/i;

/**
 * A failure of the network path to the mail server (connect or greeting timeout, reset, refused, DNS, TLS,
 * a stalled connection), as opposed to a bug of ours: the server side of the body load. Looks through
 * `cause` and aggregated errors.
 */
export function isMailServerUnreachable(err: unknown, depth = 0): boolean {
  if (err == null || typeof err !== 'object' || depth > 4) return false;
  const e = err as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
  if (e.name === 'StallError' || e.name === 'TimeoutError') return true;
  if (typeof e.code === 'string' && (NETWORK_CODES.has(e.code) || /^(ERR_(SSL|TLS)|ERR_OSSL)/.test(e.code)))
    return true;
  if (typeof e.message === 'string' && NETWORK_TEXT.test(e.message)) return true;
  if (isMailServerUnreachable(e.cause, depth + 1)) return true;
  return Array.isArray(e.errors) && e.errors.some((x) => isMailServerUnreachable(x, depth + 1));
}

/** The engine says the ref no longer names a message: it was moved or deleted since the row was read. */
export function isMessageGone(err: unknown): boolean {
  const name = (err as Error | null)?.name;
  return name === 'NotFoundError' || name === 'MessageMismatchError';
}

/**
 * The 503 and 504 answers of a failed body fetch, with the old backend's fixed sentences (the front shows
 * them as is, and retries on "timed out", so the timeout text must not contain it). Null: a plain 500.
 */
export function bodyFetchRefusal(
  err: unknown,
): { status: 503 | 504; error: string; flag: Record<string, true> } | null {
  if (err instanceof FetchTimeoutError) {
    return {
      status: 504,
      error:
        'This message is taking too long to load, the mail server may be temporarily unreachable. Please try again.',
      flag: { timeout: true },
    };
  }
  const e = (err ?? {}) as { message?: unknown; providerRefusing?: unknown; poolExhausted?: unknown };
  const text = typeof e.message === 'string' ? e.message : '';
  if (/THROTTL/i.test(text)) {
    return {
      status: 503,
      error: 'The mail server is temporarily throttling access. Please wait a few minutes and try again.',
      flag: { throttled: true },
    };
  }
  if (e.providerRefusing === true || isConnectionRefusal(text)) {
    return {
      status: 503,
      error:
        'The mail server is limiting connections for this account. Plimail is backing off and will retry automatically; please try again shortly.',
      flag: { providerLimited: true },
    };
  }
  if (e.poolExhausted === true) {
    return {
      status: 503,
      error: 'This account is busy with other mail operations. Please try again in a moment.',
      flag: { busy: true },
    };
  }
  if (isMailServerUnreachable(err)) {
    return {
      status: 503,
      error: 'The mail server could not be reached. Please try again in a moment.',
      flag: { unreachable: true },
    };
  }
  return null;
}

/**
 * Runs `sync` and gives the accounts whose `sync_complete` from the engine reached the user meanwhile, so
 * a route does not send a second one. Throws what `sync` throws.
 */
async function syncAnnounced(ctx: MailContext, userId: string, sync: () => Promise<unknown>) {
  const announced = new Set<string>();
  const off = ctx.listen(userId, (event) => {
    if (event.type === 'sync_complete') announced.add(event.accountId);
  });
  try {
    await sync();
  } finally {
    off();
  }
  return announced;
}

export function mailRoutes(
  runtime = new MailRuntime(),
  outbound: Outbound = systemOutbound(),
  thumbnails: Thumbnails = new Thumbnails(),
  scanner: AttachmentScanner = new AttachmentScanner(),
): RouteModule {
  return (api: Api) => {
    const ctx: MailContext = {
      db: api.deps.db,
      ops: new MailOps(api.deps.engine, api.deps.log),
      log: api.deps.log,
      notify: (userId, event) => api.deps.hub.send(userId, event),
      listen: (userId, fn) => api.deps.bus.subscribe((_user, event) => fn(event), userId),
      runtime,
      outbound,
    };
    registerReads(api, ctx, thumbnails, scanner);
    registerActions(api, ctx);
  };
}

/** Headers shown to the reader (« Voir les en-têtes »): far above any real block. */
const MAX_SHOWN_HEADERS = 1024 * 1024;
const RAW_TOO_LARGE = 'Message source exceeds the 150 MB download limit.';

function registerReads(api: Api, ctx: MailContext, thumbnails: Thumbnails, scanner: AttachmentScanner) {
  /** Decoded attachment sizes learned from complete streams, for ranges and Content-Length. */
  const partSizes = new PartSizes();
  /** Users with a ZIP being built (in memory, per process). */
  const zipsInProgress = new Set<string>();
  /** Users with a message source being fetched: it is buffered whole, so one at a time per user. */
  const rawsInProgress = new Set<string>();
  const { db } = ctx;
  const cadence = cadenceOf(api.deps.engine);

  api.route(readRoute('mail.listFolders'), async (c, { params }) => {
    const folders = await listFolders(db, c.get('userId'), params.id, Date.now(), cadence);
    return folders ? c.json(folders) : fail(c, 404, 'Account not found');
  });

  api.route(readRoute('mail.newsletters'), async (c) => {
    const over = overBudget(c, 'newsletters');
    if (over) return over;
    c.header('Cache-Control', 'no-store');
    return c.json(
      await listNewsletters(
        {
          db,
          ops: ctx.ops,
          headerTimeoutMs: BODY_FETCH_TIMEOUT_MS,
          onWarning: (err, messageId) => ctx.log.warn({ err, messageId }, 'newsletters: headers not read'),
        },
        c.get('userId'),
      ),
    );
  });

  api.route(
    readRoute('mail.newsletterMessages'),
    async (c, { query }) => {
      const over = overBudget(c, 'newsletters');
      if (over) return over;
      c.header('Cache-Control', 'no-store');
      const ids = await newsletterMessageIds(db, c.get('userId'), query);
      return ids ? c.json({ ids }) : fail(c, 404, 'Account not found');
    },
    { onInvalid: fixed('accountId, address and to required') },
  );

  api.route(readRoute('mail.unreadCounts'), async (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(await unreadCounts(db, c.get('userId'), Date.now(), cadence));
  });

  api.route(
    readRoute('mail.categoryCounts'),
    async (c, { query }) => {
      c.header('Cache-Control', 'no-store');
      return c.json(await categoryCounts(db, c.get('userId'), query.accountId));
    },
    { onInvalid: fixed('Invalid account id') },
  );

  api.route(
    readRoute('mail.listMessages'),
    async (c, { query }) => {
      const folder = query.folder ?? 'INBOX';
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
      if (/[\x00-\x1f\x7f]/.test(folder)) return fail(c, 400, 'Invalid folder name');
      const page = pageOf(query.limit, query.offset);
      // Only the five known names filter; anything else is ignored, as in the old backend.
      const category = MailCategory.safeParse(query.category);
      // Whole conversations: a folder's list only, not the label and Suivis lists that span folders.
      const conversations =
        query.conversations === 'true' &&
        query.label === undefined &&
        query.starredOnly !== 'true' &&
        folder !== 'Snoozed';
      const order = {
        threaded: query.threaded === 'true' || conversations,
        ...(conversations ? { conversations } : {}),
        sort: query.sort ?? 'date',
        dir: query.dir ?? 'desc',
        starredFirst: query.starredFirst === 'true',
      } as const;
      // A cursor replaces `offset` (ignored with it); only a date-sorted list outside Snoozed takes one.
      let cursor: ReturnType<typeof decodeCursor>;
      if (query.cursor !== undefined) {
        cursor = cursorPageable({ folder, sort: order.sort }) ? decodeCursor(query.cursor, order) : undefined;
        if (!cursor) return fail(c, 400, 'Invalid cursor');
      }
      // A label the user does not have (or a malformed id) keeps no row: an empty list, not an error.
      const labelKeyword =
        query.label === undefined
          ? undefined
          : ((await listLabels(db, c.get('userId'))).find((l) => l.id === query.label)?.keyword ?? null);
      return c.json(
        await listMessages(db, {
          userId: c.get('userId'),
          accountId: query.accountId,
          folder,
          ...page,
          ...(cursor ? { offset: 0, cursor } : {}),
          unreadOnly: query.unreadOnly === 'true',
          starredOnly: query.starredOnly === 'true',
          // No folder named: the Suivis list of the apps, or a label's list, every folder but Trash and Junk.
          allFolders:
            (query.starredOnly === 'true' || labelKeyword !== undefined) && query.folder === undefined,
          ...order,
          ...(category.success ? { category: category.data } : {}),
          ...(labelKeyword !== undefined ? { labelKeyword } : {}),
        }),
      );
    },
    {
      onInvalid: invalidWith((_p, field) =>
        field === 'sort'
          ? 'Invalid sort'
          : field === 'dir'
            ? 'Invalid sort direction'
            : field === 'cursor'
              ? 'Invalid cursor'
              : 'Invalid folder name',
      ),
    },
  );

  const thread = async (c: Context<AppEnv>, id: string, unified: string | undefined) => {
    try {
      const { messages, truncated } = await getThread(db, c.get('userId'), id, unified === 'true');
      // `truncated` only when cut, so every other answer stays the old one.
      return c.json(truncated ? { messages, truncated } : { messages });
    } catch (err) {
      ctx.log.error({ err }, 'thread fetch failed');
      return fail(c, 500, 'Failed to load thread');
    }
  };
  api.route(readRoute('mail.getThread'), (c, { query }) => thread(c, query.id, query.unified), {
    onInvalid: fixed('threadId required'),
  });
  api.route(readRoute('mail.getThreadByPath'), (c, { params, query }) =>
    thread(c, params.threadId, query.unified),
  );

  // Registered before `mail.getMessage`, whose `:id` would take `by-message-id` and answer 400.
  api.route(
    readRoute('mail.messageByMessageId'),
    async (c, { query }) => {
      const forms = messageIdForms(query.messageId);
      if (!forms) return fail(c, 400, 'Invalid messageId');
      try {
        const row = await messageByMessageId(db, c.get('userId'), forms);
        return row ? c.json(row) : fail(c, 404, 'Message not found');
      } catch (err) {
        ctx.log.error({ err }, 'message by Message-ID failed');
        return fail(c, 500, 'Failed to find message');
      }
    },
    {
      onInvalid: invalidWith((_p, _f, issue) =>
        issue.code === 'too_big' ? 'Invalid messageId' : 'messageId required',
      ),
    },
  );

  api.route(
    readRoute('mail.getMessage'),
    async (c, { params }) => {
      try {
        const row = await getMessage(db, c.get('userId'), params.id);
        return row ? c.json(row) : fail(c, 404, 'Message not found');
      } catch (err) {
        ctx.log.error({ err }, 'message fetch failed');
        return fail(c, 500, 'Failed to load message');
      }
    },
    { onInvalid: fixed('Invalid message ID') },
  );

  api.route(
    readRoute('mail.resolveMessage'),
    async (c, { query }) => {
      try {
        const row = await resolveMessage(db, c.get('userId'), query.ref, query.accountId);
        return row ? c.json(row) : fail(c, 404, 'Message not found');
      } catch (err) {
        ctx.log.error({ err }, 'resolve failed');
        return fail(c, 500, 'Failed to resolve message');
      }
    },
    { onInvalid: invalidWith((_p, field) => (field === 'accountId' ? 'Invalid accountId' : 'Missing ref')) },
  );

  type StoredRow = NonNullable<Awaited<ReturnType<typeof bodyRow>>>;
  type BodyLoad =
    | { row: StoredRow }
    | { decline: 'later' | 'repair' }
    | { status: 500 | 503 | 504; error: string; flag?: Record<string, true> };

  const withImages = async (row: StoredRow, sign?: InlineImageSigner) => {
    const read = await withBodyImages(db, row, sign);
    if (read.missing > 0)
      ctx.log.warn({ messageId: row.id, missing: read.missing }, 'stored body without its images');
    return read;
  };

  /** The signer `inlineImages=url` asks for; none, the images are put back in the body. */
  const inlineSigner = (userId: string, inlineImages?: 'url') =>
    inlineImages === 'url' ? inlineImageSigner(api.deps.config.encryptionKey, userId) : undefined;

  /** Bodies on their way from the mail server: the web asks for a mail's body and its page at the same time. */
  const fetching = new Map<string, ReturnType<typeof fetchBodyInto>>();
  const fetchOnce = (row: StoredRow, background: boolean) => {
    const key = `${row.id}:${background}`;
    const running = fetching.get(key);
    if (running) return running;
    const fetch = fetchBodyInto(db, ctx.ops, row, BODY_FETCH_TIMEOUT_MS, { background }).finally(() =>
      fetching.delete(key),
    );
    fetching.set(key, fetch);
    return fetch;
  };

  /** The body to serve for a row, as mail.getBody loads it (stored, repaired or fetched). */
  const loadBody = async (row: StoredRow, prefetch: boolean, sign?: InlineImageSigner): Promise<BodyLoad> => {
    if (hasStoredBody(row)) {
      const stored = await withImages(row, sign);
      // Lost images repair a draft too: shown without them, its next save would lose them for good.
      const lostImages = stored.missing > 0;
      if (!lostImages && !needsRepair(row)) return { row: stored.row };
      if (ctx.runtime.repairFailedRecently(row.id)) return { row: stored.row };
      if (prefetch) return { decline: 'repair' };
      // The repair runs to its end (and stores what it gets) even when the answer stops waiting.
      const repair = fetchBodyInto(db, ctx.ops, row, BODY_FETCH_TIMEOUT_MS, { lostImages });
      repair.catch(() => {});
      try {
        const repaired = await withImages(await withTimeout(repair, BODY_REPAIR_TIMEOUT_MS), sign);
        if (repaired.missing > 0) ctx.runtime.noteRepairFailed(row.id);
        return { row: repaired.row };
      } catch (err) {
        ctx.runtime.noteRepairFailed(row.id);
        ctx.log.warn({ err, messageId: row.id }, 'body repair failed');
        return { row: stored.row };
      }
    }
    if (prefetch && ctx.ops.prefetchVerdict(row.account_id) !== 'yes') return { decline: 'later' };
    try {
      const fetched = await fetchOnce(row, prefetch);
      return { row: (await withImages(fetched, sign)).row };
    } catch (err) {
      const refused = bodyFetchRefusal(err);
      if (refused) return refused;
      return { status: 500, error: err instanceof Error ? err.message || 'Unknown error' : 'Unknown error' };
    }
  };

  api.route(
    readRoute('mail.getBody'),
    async (c, { params, query }) => {
      const userId = c.get('userId');
      const row = await bodyRow(db, userId, params.id);
      if (!row) return fail(c, 404, 'Message not found');
      const loaded = await loadBody(row, query.prefetch === '1', inlineSigner(userId, query.inlineImages));
      // A prefetch that will not fetch: 204, nothing fetched or stored, and why.
      if ('decline' in loaded)
        return c.body(null, 204, { 'X-Prefetch': loaded.decline }) as unknown as Response;
      if (!('row' in loaded)) return fail(c, loaded.status, loaded.error, loaded.flag);
      const forceShow = query.remoteImages === '1';
      const images = await bodyImagePrefs(db, userId, loaded.row, forceShow);
      return c.json(
        serveBody(loaded.row, images.prefs, {
          remoteImages: forceShow,
          original: query.original === '1',
          sign: imageSigner(api.deps.config.encryptionKey, userId),
          senderKnown: images.senderKnown,
        }),
      );
    },
    { onInvalid: fixed('Invalid message id') },
  );

  api.route(
    readRoute('mail.renderBody'),
    async (c, { params, query }) => {
      const userId = c.get('userId');
      const row = await bodyRow(db, userId, params.id);
      if (!row) return fail(c, 404, 'Message not found');
      const loaded = await loadBody(row, false, inlineSigner(userId, query.inlineImages));
      if ('decline' in loaded) throw new Error('renderBody: a body load without prefetch declined');
      if (!('row' in loaded)) return fail(c, loaded.status, loaded.error, loaded.flag);
      const forceShow = query.remoteImages === '1';
      const images = await bodyImagePrefs(db, userId, loaded.row, forceShow);
      const served = serveBody(loaded.row, images.prefs, {
        remoteImages: forceShow,
        original: false,
        sign: imageSigner(api.deps.config.encryptionKey, userId),
        senderKnown: images.senderKnown,
      });
      const room = loaded.row.inline_urls ? imageRoomCss(served.html, loaded.row.inline_urls) : '';
      return c.body(renderDocument(served, query.theme ?? 'dark', room), 200, RENDER_HEADERS);
    },
    { onInvalid: idOrQuery('Invalid message id') },
  );

  api.route(
    readRoute('mail.getHeaders'),
    async (c, { params }) => {
      const row = await bodyRow(db, c.get('userId'), params.id);
      if (!row) return fail(c, 404, 'Message not found');
      let headers = '';
      let readable = '';
      try {
        // Shown as the server has them, up to a size; what is read out of them is bounded field by field.
        const block = await withTimeout(ctx.ops.fetchHeaders(refOf(row)), BODY_FETCH_TIMEOUT_MS);
        headers = headerText(block.subarray(0, MAX_SHOWN_HEADERS));
        readable = headerText(boundHeaderBlock(block));
      } catch {
        headers = '';
      }
      // Repairs a subject that was never stored, and only then: a subject already shown is never replaced.
      let subject = row.subject;
      try {
        if ((!subject || subject === '(no subject)') && headers.trim()) {
          const fromServer = subjectFromHeaders(readable);
          if (fromServer && fromServer !== '(no subject)') {
            await db.updateTable('messages').set({ subject: fromServer }).where('id', '=', row.id).execute();
            subject = fromServer;
          }
        }
      } catch (err) {
        ctx.log.warn({ err, messageId: row.id }, 'headers: subject repair failed');
        return fail(c, 500, 'Failed to fetch message headers');
      }
      return c.json({ headers: headers.trim() ? headers : headersFromRow(row), subject });
    },
    { onInvalid: fixed('Invalid message id') },
  );

  api.route(
    readRoute('mail.getBcc'),
    async (c, { params }) => {
      const row = await bodyRow(db, c.get('userId'), params.id);
      if (!row) return fail(c, 404, 'Message not found');
      if (Array.isArray(row.bcc_addresses)) {
        return c.json({
          bcc: serveBody(row, { block: true, addresses: [], domains: [] }, noOpts).bccAddresses,
        });
      }
      let headers = '';
      try {
        const block = await withTimeout(ctx.ops.fetchHeaders(refOf(row)), BODY_FETCH_TIMEOUT_MS);
        headers = headerText(boundHeaderBlock(block));
      } catch {
        headers = '';
      }
      if (!headers.trim())
        return fail(c, 502, "Could not read this draft's Bcc recipients from the mail server.");
      // Only a row that knows its Message-ID can tell the server copy changed.
      if (row.message_id && !sameMessageId(messageIdFromHeaders(headers), row.message_id)) {
        return fail(c, 409, 'This draft changed on the mail server. Refresh the folder and try again.');
      }
      return c.json({ bcc: bccFromHeaders(headers) });
    },
    { onInvalid: fixed('Invalid message id') },
  );

  api.route(
    readRoute('mail.getReactions'),
    async (c, { params }) => {
      try {
        // A deleted target is still answered (the old lookup did not filter on is_deleted).
        const [row] = await ownedMessages(db, c.get('userId'), [params.id]);
        if (!row) return fail(c, 404, 'Message not found');
        if (!row.message_id) return c.json({ reactions: [] });
        return c.json({ reactions: await getReactions(db, row.account_id, row.message_id) });
      } catch (err) {
        ctx.log.error({ err }, 'reactions fetch failed');
        return fail(c, 500, 'Failed to load reactions');
      }
    },
    { onInvalid: fixed('Invalid message ID') },
  );

  // Errors of the image proxy have no body (an <img> reads none); failures may be cached a while.
  const noBody = (
    c: Context<AppEnv>,
    status: 400 | 404 | 413 | 415 | 502,
    headers: Record<string, string> = {},
  ) => c.body(null, status, headers) as unknown as Response;

  api.route(
    readRoute('mail.getImage'),
    async (c, { params, query }) => {
      const userId = c.get('userId');
      // remoteImages 'never': the proxy loads nothing, whatever the reference.
      if ((await imagePrefs(db, userId)).never) return noBody(c, 404);
      // Only a reference the body route signed for this user: not one the message wrote itself.
      const sign = imageSigner(api.deps.config.encryptionKey, userId);
      if (!imageSignatureValid(sign, params.id, query.u, query.s)) return noBody(c, 404);
      const width = proxyWidth(query.w);
      const images = ctx.runtime.images;
      const refsKey = `${userId}:${params.id}`;
      let url = images.cachedRefs(refsKey)?.get(query.u);
      if (!url) {
        const row = await db
          .selectFrom('messages as m')
          .innerJoin('email_accounts as a', 'a.id', 'm.account_id')
          .select('m.body_html')
          .where('m.id', '=', params.id)
          .where('a.user_id', '=', userId)
          .executeTakeFirst();
        if (!row?.body_html) return noBody(c, 404);
        const refs = imageRefsOf(row.body_html);
        images.keepRefs(refsKey, refs);
        url = refs.get(query.u);
      }
      if (!url) return noBody(c, 404);

      const key = imageKey(userId, url, width);
      const etag = `"${key.slice(0, 40)}"`;
      const headers = imageHeaders(etag);
      if (c.req.header('if-none-match') === etag) return c.body(null, 304, headers) as unknown as Response;
      const failed = images.failure(key);
      if (failed) return noBody(c, failed, { 'Cache-Control': IMAGE_FAILURE_CACHE_CONTROL });
      const target = url;
      try {
        const image = await images.load(key, () =>
          images.limiter.run(userId, () => fetchImage(ctx.outbound, target)),
        );
        return new Response(image.bytes, {
          status: 200,
          headers: {
            ...headers,
            'Content-Type': image.type,
            'Content-Length': String(image.bytes.byteLength),
          },
        });
      } catch (err) {
        const status = err instanceof ImageFailure ? err.status : 502;
        return noBody(c, status, { 'Cache-Control': IMAGE_FAILURE_CACHE_CONTROL });
      }
    },
    { onInvalid: (c) => noBody(c, 400) },
  );

  const noInlineImage = (c: Context<AppEnv>) => noBody(c, 404, { 'Cache-Control': 'no-store' });

  api.route(
    readRoute('mail.getInlineImage'),
    async (c, { params: { hash }, query }) => {
      const sign = inlineImageSigner(api.deps.config.encryptionKey, c.get('userId'));
      if (!inlineSignatureValid(sign, hash, query.s)) return noInlineImage(c);
      const headers = inlineImageHeaders(hash);
      if (c.req.header('if-none-match') === headers.ETag)
        return c.body(null, 304, headers) as unknown as Response;
      const image = (await loadInlineImages(db, [hash])).get(hash);
      const type = image && sniffImageType(image.content);
      if (!type) return noInlineImage(c);
      return new Response(image.content, {
        status: 200,
        headers: { ...headers, 'Content-Type': type, 'Content-Length': String(image.content.byteLength) },
      });
    },
    { onInvalid: noInlineImage },
  );

  api.route(
    readRoute('mail.getAttachment'),
    async (c, { params, query }) => {
      const row = await bodyRow(db, c.get('userId'), params.id);
      if (!row) return fail(c, 404, 'Message not found');
      const att = attachmentsOf(row.attachments).find((a) => a.part === params.part);
      if (!att) return fail(c, 404, 'Attachment not found');
      if (att.size > MAX_ATTACHMENT_BYTES)
        return fail(c, 413, 'Attachment exceeds the 50 MB download limit.');
      // Inline only for a type that can hold no script, checked before any IMAP connection.
      const preview = query.inline === '1' ? previewType(att.type) : null;
      if (query.inline === '1' && !preview) return fail(c, 415, NOT_PREVIEWABLE);
      try {
        const res = await serveAttachment({
          read: partReader(ctx.ops, refOf(row), att.part),
          sizes: partSizes,
          key: attachmentKey(row, att.part),
          filename: att.filename,
          type: preview ?? (att.type || 'application/octet-stream'),
          preview: preview !== null,
          header: (name) => c.req.header(name),
        });
        if (res instanceof Response) return res;
        for (const [k, v] of Object.entries(res.headers ?? {})) c.header(k, v);
        return fail(c, res.status, res.error);
      } catch (err) {
        if ((err as Error).name === 'EngineUnsupportedError')
          return fail(c, 404, 'Could not fetch attachment');
        // The message left the folder (moved, deleted elsewhere): the same 404 as a row the sync dropped.
        if (isMessageGone(err)) return fail(c, 404, 'Attachment not found');
        ctx.log.warn({ err }, 'attachment fetch failed');
        // An unreachable mail server is not a fault of ours: 503/504, as the body route answers.
        const refused = bodyFetchRefusal(err);
        if (refused) return fail(c, refused.status, refused.error, refused.flag);
        return fail(c, 500, 'Failed to fetch attachment');
      }
    },
    {
      onInvalid: invalidWith((_p, field) =>
        field === 'part'
          ? 'Invalid attachment part identifier'
          : field === 'inline'
            ? 'Invalid inline flag'
            : 'Invalid message id',
      ),
    },
  );

  api.route(
    readRoute('mail.getAttachmentThumbnail'),
    async (c, { params, query }) => {
      const row = await bodyRow(db, c.get('userId'), params.id);
      if (!row) return fail(c, 404, 'Message not found');
      const att = attachmentsOf(row.attachments).find((a) => a.part === params.part);
      if (!att) return fail(c, 404, 'Attachment not found');
      // Decided on the declared type and size, before any IMAP connection; the bytes are checked again.
      const kind = thumbnailKind(att.type);
      if (!kind) return fail(c, 415, 'Not thumbnailable');
      // the stored size counts encoded bytes (base64: a third more)
      if (att.size > Math.ceil((THUMBNAIL_MAX_INPUT_BYTES * 4) / 3) + 64 * 1024)
        return fail(c, 413, 'Image too large for a thumbnail');
      try {
        const res = await serveThumbnail({
          read: partReader(ctx.ops, refOf(row), att.part),
          thumbnails,
          key: attachmentKey(row, att.part),
          kind,
          size: Number(query.size ?? '256') as ThumbnailSize,
          owner: c.get('userId'),
          header: (name) => c.req.header(name),
        });
        if (res instanceof Response) return res;
        for (const [k, v] of Object.entries(res.headers ?? {})) c.header(k, v);
        return fail(c, res.status, res.error);
      } catch (err) {
        if ((err as Error).name === 'EngineUnsupportedError')
          return fail(c, 404, 'Could not fetch attachment');
        if (isMessageGone(err)) return fail(c, 404, 'Attachment not found');
        ctx.log.warn({ err }, 'attachment thumbnail failed');
        return fail(c, 500, 'Failed to make the thumbnail');
      }
    },
    {
      onInvalid: invalidWith((_p, field) =>
        field === 'part'
          ? 'Invalid attachment part identifier'
          : field === 'size'
            ? 'Invalid thumbnail size'
            : 'Invalid message id',
      ),
    },
  );

  api.route(
    readRoute('mail.getAttachmentScan'),
    async (c, { params }) => {
      const row = await bodyRow(db, c.get('userId'), params.id);
      if (!row) return fail(c, 404, 'Message not found');
      const parts = attachmentsOf(row.attachments).map((a) => ({ ...a, key: attachmentKey(row, a.part) }));
      const fetch = async (part: string) =>
        (await withTimeout(ctx.ops.fetchPart(refOf(row), part), BODY_FETCH_TIMEOUT_MS))?.content ?? null;
      return c.json({ attachments: await scanner.scan(parts, fetch, ctx.log, { messageId: row.id }) });
    },
    { onInvalid: fixed('Invalid message id') },
  );

  api.route(
    readRoute('mail.getAttachmentsZip'),
    async (c, { params }) => {
      const row = await bodyRow(db, c.get('userId'), params.id);
      if (!row) return fail(c, 404, 'Message not found');
      const all = attachmentsOf(row.attachments);
      if (all.length === 0) return fail(c, 404, 'No attachments');
      if (all.length > MAX_ZIP_FILES) return fail(c, 400, 'Too many attachments (max 100)');
      // The total counts every known size, before the per-file filter (as the old route did).
      if (all.reduce((n, a) => n + a.size, 0) > MAX_ZIP_BYTES) {
        return fail(c, 413, 'Total attachment size exceeds the 150 MB ZIP limit.');
      }
      const fitting = all.filter((a) => a.size <= MAX_ATTACHMENT_BYTES);
      if (fitting.length === 0) return fail(c, 413, 'All attachments exceed the 50 MB per-file limit.');
      // One ZIP at a time per user: its files are read in memory first, so parallel requests multiply the peak.
      const userId = c.get('userId');
      if (zipsInProgress.has(userId))
        return fail(c, 429, 'A ZIP is already being prepared, try again shortly');
      zipsInProgress.add(userId);
      try {
        const files: Array<{ filename: string; content: Uint8Array }> = [];
        let read = 0;
        for (const att of fitting) {
          const part = await withTimeout(
            ctx.ops.fetchPart(refOf(row), att.part),
            BODY_FETCH_TIMEOUT_MS,
          ).catch((err: unknown) => {
            if ((err as Error).name === 'EngineUnsupportedError') throw err;
            return null;
          });
          if (part && part.content.byteLength <= MAX_ATTACHMENT_BYTES) {
            // The declared sizes can lie: the total counts the bytes really read.
            read += part.content.byteLength;
            if (read > MAX_ZIP_BYTES) {
              return fail(c, 413, 'Total attachment size exceeds the 150 MB ZIP limit.');
            }
            files.push({ filename: att.filename, content: part.content });
          }
        }
        if (files.length === 0) return fail(c, 404, 'Could not fetch attachments');
        const names = uniqueNames(files.map((f) => safeFilename(f.filename)));
        const zip = zipStream(files.map((f, i) => ({ name: names[i] as string, content: f.content })));
        const base = truncateName(row.subject ?? '', 100).trim() || 'attachments';
        return new Response(pullStream(zip.chunks), {
          status: 200,
          headers: downloadHeaders('application/zip', `${base}-attachments.zip`, zip.size),
        });
      } catch (err) {
        if ((err as Error).name === 'EngineUnsupportedError')
          return fail(c, 404, 'Could not fetch attachments');
        ctx.log.warn({ err }, 'zip failed');
        return fail(c, 500, 'Failed to create ZIP');
      } finally {
        zipsInProgress.delete(userId);
      }
    },
    { onInvalid: fixed('Invalid message id') },
  );

  api.route(
    readRoute('mail.getRawMessage'),
    async (c, { params }) => {
      const userId = c.get('userId');
      const row = await bodyRow(db, userId, params.id);
      if (!row) return fail(c, 404, 'Message not found');
      // The decoded attachment sizes are a floor of the source size: over the cap, no fetch at all.
      if (attachmentsOf(row.attachments).reduce((n, a) => n + a.size, 0) > MAX_RAW_BYTES) {
        return fail(c, 413, RAW_TOO_LARGE);
      }
      if (rawsInProgress.has(userId))
        return fail(c, 429, 'A message source is already being downloaded, try again shortly');
      rawsInProgress.add(userId);
      try {
        const raw = await withTimeout(ctx.ops.fetchRaw(refOf(row)), BODY_FETCH_TIMEOUT_MS);
        if (raw.byteLength === 0) return fail(c, 404, 'Could not fetch message source');
        if (raw.byteLength > MAX_RAW_BYTES) return fail(c, 413, RAW_TOO_LARGE);
        const base = truncateName(row.subject ?? '', 80).trim() || 'message';
        return download(raw, 'message/rfc822', `${base}.eml`);
      } catch (err) {
        if ((err as Error).name === 'EngineUnsupportedError')
          return fail(c, 404, 'Could not fetch message source');
        ctx.log.warn({ err }, 'raw fetch failed');
        return fail(c, 500, 'Failed to fetch message source');
      } finally {
        rawsInProgress.delete(userId);
      }
    },
    { onInvalid: fixed('Invalid message id') },
  );

  const limited = (c: Context<AppEnv>) => {
    const wait = ctx.runtime.searchLimiter.take(c.get('userId'));
    if (wait === null) return null;
    c.header('Retry-After', String(wait));
    return fail(c, 429, 'Too many search requests. Try again shortly.');
  };

  /** For a reader who is gone, or whose window searches something else now: read by nobody. */
  const stopped = (c: Context<AppEnv>) =>
    c.json({ error: 'A newer search took its place', code: 'search_replaced' as const }, 409);

  api.route(readRoute('search.messages'), async (c, { query }) => {
    const over = limited(c);
    if (over) return over;
    const q = query.q ?? '';
    const trimmed = q.trim();
    if (!trimmed) return c.json({ messages: [] });
    if (trimmed.length > 500) return fail(c, 400, 'Search query too long');
    const page = pageOf(query.limit, query.offset, 200);
    const search = ctx.runtime.windowSearches.begin(c.get('userId'), query.window, c.req.raw.signal);
    try {
      const rows = await searchMessages(db, {
        userId: c.get('userId'),
        q,
        accountId: query.accountId,
        folder: query.folder,
        ...page,
        timeoutMs: ctx.runtime.searchTimeoutMs,
        semantic: api.deps.semantic,
        signal: search.signal,
      });
      return c.json(rows === null ? { messages: [] } : { messages: rows, query: q });
    } catch (err) {
      // Neither a failure nor worth a line: this is what the user asked for by typing on.
      if (err instanceof QueryStoppedError) return stopped(c);
      // By name too: the engine's search (packages/imap) throws its own class of the same name.
      if (err instanceof SearchTimeoutError || (err as Error | null)?.name === 'SearchTimeoutError') {
        ctx.log.warn('search timed out');
        return fail(c, 503, 'Search took too long. Try a more specific query.');
      }
      ctx.log.error({ err }, 'search failed');
      return fail(c, 500, 'Search failed');
    } finally {
      search.end();
    }
  });

  api.route(readRoute('search.contacts'), async (c, { query }) => {
    const over = limited(c);
    if (over) return over;
    const q = (query.q ?? '').trim();
    if (q.length < 2) return c.json({ contacts: [] });
    if (q.length > 100) return fail(c, 400, 'Query too long');
    try {
      return c.json({ contacts: await suggestContacts(db, c.get('userId'), q, c.req.raw.signal) });
    } catch (err) {
      if (err instanceof QueryStoppedError) return stopped(c);
      ctx.log.error({ err }, 'contact search failed');
      return fail(c, 500, 'Failed to fetch contacts');
    }
  });
}

const noOpts = { remoteImages: false, original: false, sign: () => '' };

function registerActions(api: Api, ctx: MailContext) {
  const { db } = ctx;
  const badId = fixed('Invalid message id');

  api.route(
    actionRoute('mail.setRead'),
    async (c, { params, body }) => {
      const { found } = await setFlags(ctx, c.get('userId'), [params.id], 'seen', body.read, {
        withAccountId: true,
      });
      const [row] = found;
      if (!row) return fail(c, 404, 'Message not found');
      return c.json({ ok: true as const, is_read: body.read });
    },
    {
      onInvalid: invalidWith((part) => (part === 'params' ? 'Invalid message id' : 'read must be a boolean')),
    },
  );

  api.route(
    actionRoute('mail.setStar'),
    async (c, { params, body }) => {
      const { found } = await setFlags(ctx, c.get('userId'), [params.id], 'flagged', body.starred, {
        withAccountId: true,
      });
      if (found.length === 0) return fail(c, 404, 'Message not found');
      return c.json({ ok: true as const, is_starred: body.starred });
    },
    {
      onInvalid: invalidWith((part) =>
        part === 'params' ? 'Invalid message id' : 'starred must be a boolean',
      ),
    },
  );

  api.route(
    actionRoute('mail.bulkRead'),
    async (c, { body }) => {
      const { changed } = await setFlags(ctx, c.get('userId'), body.ids, 'seen', body.read);
      return c.json({ ok: true as const, updated: changed.map((r) => r.id) });
    },
    { onInvalid: bulkInvalid('Invalid message IDs', ['read', 'read must be a boolean']) },
  );

  api.route(
    actionRoute('mail.bulkStar'),
    async (c, { body }) => {
      const { changed } = await setFlags(ctx, c.get('userId'), body.ids, 'flagged', body.starred);
      return c.json({ ok: true as const, updated: changed.map((r) => r.id) });
    },
    { onInvalid: bulkInvalid('Invalid message IDs', ['starred', 'starred must be a boolean']) },
  );

  api.route(
    actionRoute('mail.markAllRead'),
    async (c, { body }) => {
      const userId = c.get('userId');
      if (!(await ownedAccount(db, userId, body.accountId))) return fail(c, 404, 'Account not found');
      await markAllRead(ctx, userId, body.accountId, body.folder ?? 'INBOX');
      return c.json({ ok: true as const });
    },
    {
      onInvalid: invalidWith((_p, field) =>
        field === 'folder' ? 'Invalid folder name' : 'Invalid account id',
      ),
    },
  );

  api.route(
    actionRoute('mail.deleteMessage'),
    async (c, { params }) => {
      const res = await deleteMessage(ctx, c.get('userId'), params.id);
      return 'ok' in res ? c.json({ ok: true as const }) : fail(c, res.status, res.error);
    },
    { onInvalid: badId },
  );

  api.route(
    actionRoute('mail.bulkDelete'),
    async (c, { body }) =>
      c.json({ ok: true as const, ...(await bulkDelete(ctx, c.get('userId'), body.ids)) }),
    { onInvalid: bulkInvalid('Invalid message id format') },
  );

  api.route(
    actionRoute('mail.bulkMove'),
    async (c, { body }) =>
      c.json({ ok: true as const, moved: await bulkMove(ctx, c.get('userId'), body.ids, body.folder) }),
    {
      onInvalid: invalidWith((_p, field, issue) => {
        if (field === 'folder') return body400(issue, 'Invalid destination folder');
        if (field === 'ids' && issue.path.length > 1) return 'Invalid message id format';
        if (field === 'ids' && issue.code === 'too_big') return 'Too many ids — maximum 500 per request';
        return 'ids array and folder required';
      }),
    },
  );

  api.route(
    actionRoute('mail.bulkMoveToAccount'),
    async (c, { body }) => {
      const res = await moveToAccount(ctx, c.get('userId'), body.ids, body.accountId, body.folder);
      return 'status' in res ? fail(c, res.status, res.error) : c.json({ ok: true as const, ...res });
    },
    {
      onInvalid: invalidWith((_p, field, issue) => {
        if (field === 'ids' && issue.path.length > 1) return 'Invalid message id format';
        if (issue.code === 'invalid_type') return 'ids, accountId and folder required';
        if (field === 'ids' && issue.code === 'too_big') return 'Too many ids — maximum 50 per request';
        if (field === 'folder') return 'Invalid destination folder';
        if (field === 'accountId') return 'Invalid account id';
        return 'ids, accountId and folder required';
      }),
    },
  );

  api.route(
    actionRoute('mail.bulkArchive'),
    async (c, { body }) =>
      c.json({ ok: true as const, ...(await bulkArchive(ctx, c.get('userId'), body.ids)) }),
    { onInvalid: bulkInvalid('Invalid message IDs') },
  );

  api.route(
    actionRoute('mail.archiveThreads'),
    async (c, { body }) =>
      c.json({ ok: true as const, ...(await archiveThreads(ctx, c.get('userId'), body.threads)) }),
    { onInvalid: fixed('Invalid threads') },
  );

  api.route(
    actionRoute('mail.trashThreads'),
    async (c, { body }) =>
      c.json({ ok: true as const, ...(await trashThreads(ctx, c.get('userId'), body.threads)) }),
    { onInvalid: fixed('Invalid threads') },
  );

  api.route(
    actionRoute('mail.moveThreads'),
    async (c, { body }) =>
      c.json({ ok: true as const, ...(await moveThreads(ctx, c.get('userId'), body.threads, body.folder)) }),
    { onInvalid: fixed('Invalid threads') },
  );

  api.route(
    actionRoute('mail.copyMessage'),
    async (c, { params, body }) => {
      const res = await copyMessage(ctx, c.get('userId'), params.id, body.folder);
      return 'ok' in res ? c.json(res) : fail(c, res.status, res.error);
    },
    { onInvalid: fixed('Invalid message or folder') },
  );

  for (const [id, spam] of [
    ['mail.markSpam', true],
    ['mail.markHam', false],
  ] as const) {
    api.route(
      actionRoute(id),
      async (c, { params }) => {
        const res = await moveSpam(ctx, c.get('userId'), params.id, spam);
        return 'ok' in res ? c.json(res) : fail(c, res.status, res.error);
      },
      { onInvalid: badId },
    );
  }

  const untilInvalid = invalidWith((part) =>
    part === 'params' ? 'Invalid message id' : 'until is required',
  );

  api.route(
    actionRoute('mail.snooze'),
    async (c, { params, body }) => {
      const until = parseSnoozeUntil(body.until);
      if (typeof until === 'string') return fail(c, 400, until);
      const res = await snooze(ctx, c.get('userId'), params.id, until);
      return res ? fail(c, res.status, res.error) : c.json({ ok: true as const });
    },
    { onInvalid: untilInvalid },
  );

  api.route(
    actionRoute('mail.changeSnooze'),
    async (c, { params, body }) => {
      const until = parseSnoozeUntil(body.until);
      if (typeof until === 'string') return fail(c, 400, until);
      const res = await changeSnooze(ctx, c.get('userId'), params.id, until);
      return 'error' in res
        ? fail(c, res.status, res.error)
        : c.json({ ok: true as const, until: res.until });
    },
    { onInvalid: untilInvalid },
  );

  api.route(
    actionRoute('mail.unsnooze'),
    async (c, { params }) => {
      const res = await unsnooze(ctx, c.get('userId'), params.id);
      return 'error' in res
        ? fail(c, res.status, res.error)
        : c.json({ ok: true as const, restored: res.restored });
    },
    { onInvalid: badId },
  );

  api.route(
    actionRoute('mail.createFolder'),
    async (c, { body }) => {
      const name = body.name.trim();
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
      if (!name || name.length > 255 || /[\x00-\x1f\x7f]/.test(name)) {
        return fail(c, 400, name ? 'Invalid folder name' : 'accountId and name required');
      }
      if (!(await ownedAccount(db, c.get('userId'), body.accountId)))
        return fail(c, 404, 'Account not found');
      try {
        const path = await createFolder(ctx, body.accountId, name, body.parentPath ?? null);
        return c.json({ ok: true as const, path });
      } catch (err) {
        ctx.log.warn({ err }, 'create folder failed');
        return fail(c, 500, 'Failed to create folder');
      }
    },
    {
      onInvalid: invalidWith((_p, field, issue) =>
        field === 'parentPath'
          ? 'Invalid parent path'
          : issue.code === 'invalid_type'
            ? 'accountId and name required'
            : 'Invalid account id',
      ),
    },
  );

  api.route(
    actionRoute('mail.deleteFolder'),
    async (c, { body }) => {
      if (!(await ownedAccount(db, c.get('userId'), body.accountId)))
        return fail(c, 404, 'Account not found');
      try {
        await deleteFolder(ctx, body.accountId, body.path);
        return c.json({ ok: true as const });
      } catch (err) {
        ctx.log.warn({ err }, 'delete folder failed');
        return fail(c, 500, 'Failed to delete folder on server');
      }
    },
    { onInvalid: pathInvalid('accountId and path required') },
  );

  api.route(
    actionRoute('mail.renameFolder'),
    async (c, { body }) => {
      const newName = body.newName.trim();
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
      if (!newName || newName.length > 255 || /[\x00-\x1f\x7f]/.test(newName)) {
        return fail(c, 400, newName ? 'Invalid folder name' : 'Missing required fields');
      }
      if (!(await ownedAccount(db, c.get('userId'), body.accountId)))
        return fail(c, 404, 'Account not found');
      try {
        const newPath = await renameFolder(ctx, body.accountId, body.oldPath, newName);
        return c.json({ ok: true as const, newPath });
      } catch (err) {
        ctx.log.warn({ err }, 'rename folder failed');
        return fail(c, 500, 'Failed to rename folder');
      }
    },
    { onInvalid: pathInvalid('Missing required fields', 'oldPath') },
  );

  api.route(
    actionRoute('mail.moveFolder'),
    async (c, { body }) => {
      if (!(await ownedAccount(db, c.get('userId'), body.accountId)))
        return fail(c, 404, 'Account not found');
      try {
        const newPath = await moveFolder(ctx, body.accountId, body.path, body.parentPath);
        return c.json({ ok: true as const, newPath });
      } catch (err) {
        if (err instanceof FolderMoveError) return fail(c, err.status, err.message, { code: err.code });
        ctx.log.warn({ err, accountId: body.accountId }, 'move folder failed');
        return fail(c, 502, 'Failed to move folder');
      }
    },
    {
      onInvalid: invalidWith((_p, field, issue) => {
        if (issue.code === 'invalid_type') return 'accountId, path and parentPath required';
        if (field === 'accountId') return 'Invalid account id';
        return 'Invalid folder path';
      }),
    },
  );

  api.route(
    actionRoute('mail.emptyFolder'),
    async (c, { body }) => {
      const userId = c.get('userId');
      if (!(await ownedAccount(db, userId, body.accountId))) return fail(c, 404, 'Account not found');
      if (!emptyFolder(ctx, userId, body.accountId, body.path)) {
        return fail(c, 409, 'This folder is already being emptied');
      }
      return c.json({ ok: true as const, started: true as const }, 202);
    },
    { onInvalid: pathInvalid('accountId and path required') },
  );

  api.route(
    actionRoute('mail.setCategory'),
    async (c, { params, body }) => {
      // The row is the user's before the engine sees its id (INV-24); the engine also skips another
      // user's message. Database only (no IMAP keyword).
      const userId = c.get('userId');
      if (!(await ownedMessage(db, userId, params.id))) return fail(c, 404, 'Message not found');
      const changed = await ctx.ops.setCategory(userId, [params.id], body.category);
      if (changed.length === 0) return fail(c, 404, 'Message not found');
      return c.json({ ok: true as const, category: body.category });
    },
    { onInvalid: invalidWith((part) => (part === 'params' ? 'Invalid message id' : 'Invalid category')) },
  );

  api.route(
    actionRoute('mail.pinMessage'),
    async (c, { params, body }) => {
      // Plimail's own state, no IMAP flag; a message of another user, or one the sync deleted, is 404.
      if (!(await setMessagePinned(db, c.get('userId'), params.id, body.pinned))) {
        return fail(c, 404, 'Message not found');
      }
      return c.json({ ok: true as const, pinned: body.pinned });
    },
    {
      onInvalid: invalidWith((part) =>
        part === 'params' ? 'Invalid message id' : 'pinned must be a boolean',
      ),
    },
  );

  api.route(
    actionRoute('mail.muteThread'),
    async (c, { params, body }) => {
      const result = await setThreadMuted(db, c.get('userId'), params.threadId, body.muted);
      if (result === 'not_found') return fail(c, 404, 'Thread not found');
      if (result === 'full') return fail(c, 409, 'Too many muted threads');
      return c.json({ ok: true as const, muted: body.muted });
    },
    {
      onInvalid: invalidWith((part) => (part === 'params' ? 'Invalid thread id' : 'muted must be a boolean')),
    },
  );

  /**
   * What Plimail knows of the unsubscription of a mail (`unsubscribed_at` only once it is done), and of its sender
   * for the Newsletters page.
   */
  const setUnsubscribeState = async (id: string, state: SenderState, method: string) => {
    await db
      .updateTable('messages')
      .set({ unsubscribe_state: state, unsubscribed_at: state === 'done' ? new Date() : null })
      .where('id', '=', id)
      // Done stays done, whatever is tried again afterwards.
      .where(sql<boolean>`unsubscribe_state IS DISTINCT FROM 'done'`)
      .execute();
    await setSenderState(db, id, state, method);
  };

  api.route(
    actionRoute('mail.unsubscribe'),
    async (c, { params, query }) => {
      const over = overBudget(c, 'unsubscribe');
      if (over) return over;
      const row = await ownedMessage(db, c.get('userId'), params.id);
      if (!row) return fail(c, 404, 'Message not found');
      const header = await db
        .selectFrom('messages')
        .select(['list_unsubscribe', 'list_unsubscribe_post', 'sender_failed'])
        .where('id', '=', row.id)
        .executeTakeFirst();
      if (!header?.list_unsubscribe) return fail(c, 400, 'No unsubscribe header');
      const outcome = await unsubscribe(
        ctx.outbound,
        header.list_unsubscribe,
        // SMTP_DISABLED: no POST to a third party, the fallback below hands the link to the user. So does `manual`.
        smtpDisabled() || query.manual ? null : header.list_unsubscribe_post,
        {
          // RFC 8058: not for a mail that failed authentication, nor when no DKIM signature covers the headers.
          mayPost: async () => {
            if (header.sender_failed) return false;
            try {
              const block = await withTimeout(ctx.ops.fetchHeaders(refOf(row)), BODY_FETCH_TIMEOUT_MS);
              return dkimCoversUnsubscribe(block);
            } catch (err) {
              ctx.log.warn({ err, messageId: row.id }, 'unsubscribe: headers not read, no one-click request');
              return false;
            }
          },
          onWarning: (what) => ctx.log.warn({ messageId: row.id }, what),
        },
      );
      if (outcome.kind === 'error') return fail(c, 400, outcome.error);
      if (outcome.kind === 'one-click') {
        await setUnsubscribeState(row.id, 'done', 'one-click');
        return c.json({ ok: true as const, type: 'one-click' as const });
      }
      const { url, mailto, failed } = outcome;
      if (url || mailto) {
        const way = url ? 'page' : 'mail';
        await setUnsubscribeState(row.id, failed ? 'failed' : way, failed ? 'one-click' : way);
      }
      return c.json({
        ok: true as const,
        type: url ? ('url' as const) : ('mailto' as const),
        url,
        mailto,
        ...(failed ? { oneClickFailed: true } : {}),
      });
    },
    { onInvalid: badId },
  );

  api.route(
    actionRoute('mail.unsubscribeDone'),
    async (c, { params }) => {
      const over = overBudget(c, 'unsubscribe');
      if (over) return over;
      const row = await ownedMessage(db, c.get('userId'), params.id);
      if (!row) return fail(c, 404, 'Message not found');
      await setUnsubscribeState(row.id, 'done', 'manual');
      return c.json({ ok: true as const });
    },
    { onInvalid: badId },
  );

  /** The enabled accounts to sync; a disabled account of the user is found (200) but not synced. */
  const accountsFor = async (userId: string, accountId: string | undefined) => {
    const accounts = await enabledAccounts(db, userId);
    if (!accountId) return accounts.map((a) => a.id);
    if (accounts.some((a) => a.id === accountId)) return [accountId];
    return (await ownedAccount(db, userId, accountId)) ? [] : null;
  };

  api.route(
    actionRoute('mail.syncNow'),
    async (c, { body }) => {
      const over = overBudget(c, 'sync');
      if (over) return over;
      const userId = c.get('userId');
      const ids = await accountsFor(userId, body.accountId);
      if (!ids) return fail(c, 404, 'Account not found');
      // The Sync button waits for a `sync_complete` once every INBOX sync is over, whatever happened. The
      // old backend sent exactly one, at the end (`accountId` null for all accounts). The engine already
      // ends each on-demand run with its own (MailEngine.syncFolder), so for one account ours would be a
      // second one: we send it only when the engine's did not reach the user (sync failed, account
      // disabled, engine not bridged yet). For all accounts the null one is always ours.
      ctx.runtime.background(ctx.log, 'manual sync', async () => {
        const announced = await syncAnnounced(ctx, userId, () =>
          Promise.allSettled(ids.map((id) => ctx.ops.syncNow(id))).then((results) => {
            for (const r of results) {
              if (r.status === 'rejected') ctx.log.warn({ err: r.reason }, 'manual sync failed');
            }
          }),
        );
        const accountId = body.accountId ?? null;
        if (accountId === null || !announced.has(accountId)) {
          ctx.notify(userId, { type: 'sync_complete', accountId });
        }
      });
      return c.json({ ok: true as const });
    },
    { onInvalid: fixed('Invalid account id') },
  );

  api.route(
    actionRoute('mail.syncFolders'),
    async (c, { body }) => {
      const over = overBudget(c, 'syncFolders');
      if (over) return over;
      const userId = c.get('userId');
      const ids = await accountsFor(userId, body.accountId);
      if (!ids) return fail(c, 404, 'Account not found');
      // `folders_synced` per account whose folder list was read: the front refetches the list on it.
      for (const id of ids)
        ctx.runtime.background(ctx.log, 'folder list sync', async () => {
          await ctx.ops.syncFolders(id);
          ctx.notify(userId, { type: 'folders_synced', accountId: id });
        });
      return c.json({ ok: true as const });
    },
    { onInvalid: fixed('Invalid account id') },
  );

  api.route(
    actionRoute('mail.syncFolder'),
    async (c, { body }) => {
      const over = overBudget(c, 'syncFolder');
      if (over) return over;
      const userId = c.get('userId');
      const ids = await accountsFor(userId, body.accountId);
      if (!ids) return fail(c, 404, 'Account not found');
      // A disabled account of the user is found, so 200 like the old backend's ownership check, but it
      // is not synced (the old backend's check did not filter on `enabled`; nothing reads the account).
      if (ids.length === 0) return c.json({ ok: true as const });
      // One `sync_complete` after a successful on-demand sync (none after a failed one, as the old
      // backend): the list reloads on it. The engine sends it itself (MailEngine.syncFolder); ours only
      // stands in when the engine's did not reach the user.
      ctx.runtime.background(ctx.log, 'folder sync', async () => {
        const announced = await syncAnnounced(ctx, userId, () =>
          ctx.ops.syncFolder(body.accountId, body.folder),
        );
        if (!announced.has(body.accountId)) {
          ctx.notify(userId, { type: 'sync_complete', accountId: body.accountId });
        }
      });
      return c.json({ ok: true as const });
    },
    {
      onInvalid: invalidWith((_p, field, issue) =>
        issue.code === 'invalid_type'
          ? 'accountId and folder required'
          : field === 'folder'
            ? 'Invalid folder name'
            : 'Invalid account id',
      ),
    },
  );
}

const body400 = (issue: z.core.$ZodIssue, otherwise: string) =>
  issue.code === 'invalid_type' ? 'ids array and folder required' : otherwise;

/** Folder routes: a missing field, else a bad path, else a bad account id. */
const pathInvalid = (missing: string, pathField = 'path') =>
  invalidWith((_p, field, issue) => {
    if (issue.code === 'invalid_type') return missing;
    if (field === pathField) return 'Invalid folder path';
    if (field === 'accountId') return 'Invalid account id';
    return missing;
  });
