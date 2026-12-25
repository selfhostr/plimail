// Scheduled messages (specs/api/mail-send.md, mailSend.*Scheduled): the route logic over
// `@plimail/smtp`'s store. Every change is one UPDATE naming the id, the user and the statuses it may
// change, so a race with the sender (a claim) or another tab loses cleanly: no row back, and a 409
// that says what the message is doing. Every change reaches the user's tabs as `scheduled_changed`
// and nudges the sender.
import { randomUUID } from 'node:crypto';
import type { Database, DB, Logger } from '@plimail/core';
import {
  aad,
  attachmentMetas,
  type ContentOptions,
  contentChanged,
  contentKey,
  contentOf,
  DecryptFailed,
  type DraftPointer,
  knownFiles,
  LIMITS,
  lockUser,
  missingSendFields,
  open,
  readAttachments,
  replaceContent,
  SCHEDULED_CHANGED,
  ScheduledFailure,
  type ScheduledJob,
  type ScheduledMailer,
  type ScheduledPayload,
  type ScheduledSummary,
  SEND_CHANGED_CODE,
  type SendContent,
  SendError,
  type StoredAttachment,
  seal,
  storeScheduled,
  UUID_RE,
  userUsage,
  validateSendInput,
} from '@plimail/smtp';
import { type Selectable, sql, type UpdateObject } from 'kysely';
import { composeHtmlToText } from './html.ts';
import {
  deleteSentDraft,
  type Push,
  prepareDelivery,
  resolveForwarded,
  resolveIdentity,
  type SendServices,
} from './sending.ts';
import { freeUploads } from './uploads.ts';

type Row = Selectable<DB['scheduled_messages']>;

/** What a scheduled route answers. */
export type Answer = { status: number; body: unknown; headers?: Record<string, string> };

const ok = (body: unknown, status = 200): Answer => ({ status, body });
const fail = (status: number, error: string, extra: Record<string, unknown> = {}): Answer => ({
  status,
  body: { error, ...extra },
});

const EDIT_LEASE = sql`interval '30 minutes'`;
const CANCEL_UNDO = sql`interval '10 minutes'`;
const SENT_IN_LIST = 50;
const SEND_NOW_MS = 10_000;
/** An Undo never puts back a message due sooner than this: it comes back paused instead. */
const DUE_MARGIN = sql`clock_timestamp() + interval '60 seconds'`;
const REAUTH_CODES = new Set(['oauth_reauth', 'oauth_app_config', 'auth_failed']);
/** Statuses the user can move back to scheduled. */
const MOVABLE = ['scheduled', 'paused', 'failed', 'uncertain'];

const NOT_FOUND = () => fail(404, 'Scheduled message not found');
const DECRYPT_FAILED = (what = 'message') =>
  fail(500, `This ${what} could not be decrypted on this server.`, { code: 'decrypt_failed' });

const STATE_TEXT: Record<string, string> = {
  sending: 'This message is being sent now.',
  sent: 'This message has already been sent.',
  cancelled: 'This message was deleted.',
  editing: 'This message is open for editing.',
  scheduled: 'This message is scheduled.',
  paused: 'This message is paused.',
  failed: 'This message failed to send.',
  uncertain: 'This message may already have been delivered.',
};
const stateFail = (status: string) =>
  fail(409, STATE_TEXT[status] ?? 'This message cannot be changed now.', { status });

const CONFIRM = {
  uncertain: {
    code: 'confirm_uncertain',
    error:
      'This message may already have been delivered: Plimail stopped while sending it. Check the Sent folder first. Send it again anyway?',
  },
  restored: {
    code: 'confirm_restored',
    error:
      'This was paused when a backup was restored. If the old server still runs, it may send it too. Send it from here?',
  },
} as const;

/** An action that could send a message that may already have gone out needs an explicit confirmation. */
function confirmFor(status: string | null, pauseReason: string | null, confirm: unknown) {
  if (confirm === true) return null;
  if (status === 'uncertain') return CONFIRM.uncertain;
  if (status === 'paused' && pauseReason === 'restored') return CONFIRM.restored;
  return null;
}
const askAnswer = (a: { code: string; error: string }) => fail(409, a.error, { code: a.code });

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());
const rowKey = (r: Pick<Row, 'id' | 'user_id' | 'version'>) => ({
  id: r.id,
  user_id: r.user_id,
  version: r.version,
});

export type ScheduledContext = { svc: SendServices; db: Database; push: Push; log: Logger };

function changed(ctx: ScheduledContext, userId: string, id: string, status: string): void {
  ctx.push(userId, { type: 'scheduled_changed', id, status } as never);
  ctx.svc.scheduler?.nudge();
}

// ── Presenting ──────────────────────────────────────────────────────────────

type StoredResult = {
  smtpResponse?: string;
  error?: string;
  sentFolder?: string | null;
  messageId?: string | null;
  sentCopySaved?: boolean | null;
  sentCopyReason?: string;
  rejected?: string[];
  deferred?: string[];
  lateReason?: string;
};

/** The server's reply line, else the explanation, except "try again" and anything for uncertain. */
function failureDetail(status: string, result: StoredResult | null): string | null {
  const reply =
    typeof result?.smtpResponse === 'string' ? result.smtpResponse.replace(/\s+/g, ' ').trim() : '';
  if (reply) return reply;
  const error = typeof result?.error === 'string' ? result.error.trim() : '';
  if (!error || status === 'uncertain' || /try again/i.test(error)) return null;
  return error;
}

function present(key: string, row: Row & { sending_now?: boolean | null }) {
  const summary = open<ScheduledSummary>(row.summary_enc, key, aad.summary(rowKey(row)));
  const result = open<StoredResult>(row.result_enc, key, aad.result(row));
  return {
    id: row.id,
    accountId: row.account_id,
    status: row.status,
    sendAt: iso(row.send_at),
    dueAt: iso(row.due_at),
    timeZone: row.time_zone,
    version: row.version,
    attempts: row.attempts,
    restoreUntil: row.status === 'cancelled' ? iso(row.purge_after) : null,
    sendingNow: row.sending_now === true,
    sentAt: iso(row.sent_at),
    sentLate: row.sent_late,
    pauseReason: row.pause_reason,
    failureCode: row.failure_code,
    failureDetail: row.status === 'sent' ? null : failureDetail(row.status, result),
    summary: row.status === 'sent' ? null : summary,
    result:
      row.status === 'sent' && result
        ? {
            sentFolder: result.sentFolder ?? null,
            messageId: result.messageId ?? null,
            sentCopySaved: result.sentCopySaved ?? null,
            ...(result.sentCopyReason ? { sentCopyReason: result.sentCopyReason } : {}),
            rejected: result.rejected ?? [],
            deferred: result.deferred ?? [],
            ...(result.lateReason ? { lateReason: result.lateReason } : {}),
          }
        : null,
  };
}

// ── Input ───────────────────────────────────────────────────────────────────

/** At least a minute ahead, at most 366 days, by this server's clock (which the 400 carries). */
export function checkSendAt(value: unknown, now: number): Date {
  const at = typeof value === 'string' || typeof value === 'number' ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) throw new SendError(400, 'sendAt must be a date and time');
  const serverNow = new Date(now).toISOString();
  if (at.getTime() < now + LIMITS.minAheadMs) {
    throw Object.assign(
      new SendError(400, 'The scheduled time must be at least a minute from now.', 'too_soon'),
      {
        serverNow,
      },
    );
  }
  if (at.getTime() > now + LIMITS.maxAheadMs) {
    throw Object.assign(new SendError(400, 'A message can be scheduled at most 366 days ahead.', 'too_far'), {
      serverNow,
    });
  }
  return at;
}

/** An IANA zone, kept for display; anything else is null. */
export function checkTimeZone(value: unknown): string | null {
  if (typeof value !== 'string' || !value || value.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

function sendErrorAnswer(err: unknown): Answer {
  if (err instanceof DecryptFailed) return DECRYPT_FAILED();
  if (!(err instanceof SendError)) throw err;
  const serverNow = (err as { serverNow?: string }).serverNow;
  return fail(err.status, err.message, {
    ...(err.code ? { code: err.code } : {}),
    ...(serverNow ? { serverNow } : {}),
  });
}

type Spec = {
  accountId: string;
  payload: ScheduledPayload;
  summary: Omit<ScheduledSummary, 'attachmentCount'>;
  attachments: StoredAttachment[];
};

/**
 * Everything the sender needs from a send body, checked as a send checks it, with forwarded content
 * fetched now and the Message-ID fixed. An existing Message-ID is kept unless From moved domain.
 */
async function buildSpec(
  ctx: ScheduledContext,
  userId: string,
  body: Record<string, unknown>,
  /** The uploads its files came from, kept until it is sent. */
  uploads: readonly string[],
  keepId?: string,
) {
  const input = validateSendInput(body);
  if (!UUID_RE.test(input.accountId)) throw new SendError(400, 'accountId is invalid');
  if (input.aliasId && !UUID_RE.test(input.aliasId)) throw new SendError(400, 'aliasId is invalid');
  const resolved = await resolveIdentity(ctx.svc, userId, input, { strictAlias: true, log: ctx.log });
  if (!resolved.account.enabled) throw new SendError(404, 'Account not found');
  const forwarded = await resolveForwarded(ctx.svc, userId, input);
  const { identity } = resolved;
  const domain = identity.fromEmail.split('@')[1] || 'plimail.local';
  const messageId =
    keepId?.endsWith(`@${domain}>`) === true ? keepId : `<${randomUUID().replaceAll('-', '')}@${domain}>`;
  const compose = body.compose;
  const payload: ScheduledPayload = {
    v: 1,
    messageId,
    aliasId: resolved.aliasId,
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    subject: input.subject,
    body: input.body,
    bodyIsHtml: input.bodyIsHtml,
    quotedBody: input.quotedBody ?? null,
    quotedBodyHtml: input.quotedBodyHtml ?? null,
    signature: identity.signature,
    plaintextEmail: identity.plaintextEmail,
    inReplyTo: input.inReplyTo ?? null,
    references: input.references ?? null,
    priority: input.priority,
    ...(input.readReceipt ? { readReceipt: true } : {}),
    ...(input.composeFont ? { composeFont: input.composeFont } : {}),
    ...(input.handled ? { handled: input.handled } : {}),
    ...(uploads.length ? { uploads: [...uploads] } : {}),
    ...(compose && typeof compose === 'object' && !Array.isArray(compose)
      ? { compose: compose as Record<string, unknown> }
      : {}),
  };
  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > LIMITS.payloadBytes) {
    throw new SendError(
      413,
      'The message is too large to schedule: its text and inline images may take at most 10 MB.',
      'payload_too_large',
    );
  }
  const clean = (s: string) => s.replace(/[\r\n\0]/g, '').trim();
  const attachments: StoredAttachment[] = [
    ...input.attachments.map((a) => ({
      filename: a.filename,
      contentType: (a.contentType && clean(a.contentType)) || 'application/octet-stream',
      kind: 'upload' as const,
      content: Buffer.from(a.content, 'base64'),
    })),
    ...forwarded.parts.map(({ cid, contentDisposition, ...a }) => ({
      ...a,
      kind: 'forwarded' as const,
      // An inline image of the quoted original keeps its Content-ID; the other parts are plain files.
      ...(cid && contentDisposition === 'inline'
        ? { disposition: 'inline' as const, cid }
        : { disposition: null }),
    })),
    ...forwarded.messages.map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      disposition: 'attachment' as const,
      kind: 'message' as const,
      content: a.content,
    })),
  ];
  const text = input.bodyIsHtml ? composeHtmlToText(input.body) : input.body;
  const spec: Spec = {
    accountId: resolved.account.id,
    payload,
    summary: {
      subject: input.subject,
      to: input.to,
      ccCount: input.cc.length,
      bccCount: input.bcc.length,
      snippet: text.replace(/\s+/g, ' ').trim().slice(0, 200),
    },
    attachments,
  };
  return spec;
}

const bytesOf = (payload: ScheduledPayload, attachments: StoredAttachment[]) =>
  Buffer.byteLength(JSON.stringify(payload), 'utf8') + attachments.reduce((n, a) => n + a.content.length, 0);

/** Count and stored bytes under the user lock (taken by the caller); `exceptId` leaves out the row an edit replaces. */
async function checkLimits(
  db: Database,
  userId: string,
  adding: number,
  addingBytes: number,
  exceptId?: string,
) {
  let q = db
    .selectFrom('scheduled_messages')
    .select([
      sql<string>`count(*) filter (where status in ('scheduled','editing','sending','paused','failed','uncertain'))`.as(
        'pending',
      ),
      sql<string>`coalesce(sum(payload_bytes + attachment_bytes) filter (where status <> 'sent'), 0)`.as(
        'bytes',
      ),
    ])
    .where('user_id', '=', userId);
  if (exceptId) q = q.where('id', '<>', exceptId);
  const u = await q.executeTakeFirstOrThrow();
  if (Number(u.pending) + adding > LIMITS.pending) {
    throw new SendError(
      422,
      `You can have at most ${LIMITS.pending} scheduled messages. Send or delete some first.`,
      'too_many',
    );
  }
  if (Number(u.bytes) + addingBytes > LIMITS.storedBytes) {
    throw new SendError(
      422,
      'Your scheduled messages take up more than 250 MB. Send or delete some first.',
      'too_much_storage',
    );
  }
}

// ── Lookups ─────────────────────────────────────────────────────────────────

async function owned(db: Database, userId: string, id: string, forUpdate = false): Promise<Row | null> {
  if (!UUID_RE.test(id)) return null;
  let q = db.selectFrom('scheduled_messages').selectAll().where('id', '=', id).where('user_id', '=', userId);
  if (forUpdate) q = q.forUpdate();
  return (await q.executeTakeFirst()) ?? null;
}

const restorable = (row: Row, now: number) =>
  row.status === 'cancelled' && row.purge_after !== null && new Date(row.purge_after).getTime() > now;

/** No row changed: 404 for a message the user does not have, else 409 with what it is doing. */
async function noChange(db: Database, userId: string, id: string): Promise<Answer> {
  const row = await owned(db, userId, id);
  return row ? stateFail(row.status) : NOT_FOUND();
}

async function lostHold(db: Database, userId: string, id: string): Promise<Answer> {
  const row = await owned(db, userId, id);
  if (!row) return NOT_FOUND();
  return fail(409, 'This message is no longer open for editing here.', {
    code: 'hold_lost',
    status: row.status,
  });
}

/** Frees the uploads a message that has left was scheduled from. Never throws. */
async function freeUploadsOf(ctx: ScheduledContext, row: Row): Promise<void> {
  try {
    const payload = open<ScheduledPayload>(row.payload_enc, ctx.svc.key, aad.payload(rowKey(row)));
    await freeUploads(ctx.db, row.user_id, payload?.uploads ?? []);
  } catch (err) {
    ctx.log.warn({ err, id: row.id }, 'scheduled: uploads not freed');
  }
}

type Sets = UpdateObject<DB, 'scheduled_messages'>;

/** One scoped change: SET `sets` WHERE id, user and status in `from` (plus `where`), returning the row. */
async function scoped(
  db: Database,
  userId: string,
  id: string,
  from: string[],
  sets: Sets,
  where?: ReturnType<typeof sql<boolean>>,
): Promise<Row | null> {
  if (!UUID_RE.test(id)) return null;
  let q = db
    .updateTable('scheduled_messages')
    .set({ ...sets, updated_at: sql<Date>`now()` })
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .where('status', 'in', from);
  if (where) q = q.where(where);
  return (await q.returningAll().executeTakeFirst()) ?? null;
}

// ── Routes ──────────────────────────────────────────────────────────────────

type Existing = Pick<Row, 'id' | 'send_at' | 'status' | 'content'>;

/** `lock`: as it is until the end of the transaction, whoever restores, resumes, sends, purges or deletes it. */
const existingOf = async (
  db: Database,
  userId: string,
  clientKey: string,
  lock = false,
): Promise<Existing | undefined> =>
  db
    .selectFrom('scheduled_messages')
    .select(['id', 'send_at', 'status', 'content'])
    .where('user_id', '=', userId)
    .where('client_key', '=', clientKey)
    .$if(lock, (q) => q.forUpdate())
    .executeTakeFirst();

/**
 * The answer to a second create with one `clientKey`: the message it made, or `409 send_changed` when this one surely
 * says something else. Null when that first message will not leave (deleted, or refused by the mail server), whatever
 * this one says: it is scheduled. Never `200` then: an app says « scheduled », and the text would be nowhere.
 */
function answerExisting(r: Existing, now: SendContent | null): Answer | null {
  if (r.status === 'cancelled' || r.status === 'failed') return null;
  if (!contentChanged(r.content as SendContent | null, now))
    return ok({ id: r.id, sendAt: iso(r.send_at), status: r.status });
  return fail(409, SCHEDULED_CHANGED, { code: SEND_CHANGED_CODE });
}

const contentOfBody = (
  ctx: ScheduledContext,
  userId: string,
  body: Record<string, unknown>,
  options: ContentOptions,
) =>
  contentOf(contentKey(ctx.svc.key), userId, validateSendInput(body), {
    ...options,
    sendAt: new Date(body.sendAt as string),
  });

/**
 * What a retry gets when files it names are no longer there: a sent message frees its uploads. `read` puts the files
 * that are left in `body`, false when one is missing. Null when this `clientKey` made nothing.
 */
export async function replayScheduled(
  ctx: ScheduledContext,
  userId: string,
  body: Record<string, unknown>,
  asked: readonly string[],
  read: (ids: string[]) => Promise<boolean>,
): Promise<Answer | null> {
  if (typeof body.clientKey !== 'string' || !UUID_RE.test(body.clientKey)) return null;
  const before = await existingOf(ctx.db, userId, body.clientKey);
  if (!before) return null;
  if (!before.content) return answerExisting(before, null);
  const { gone, others } = knownFiles(before.content as SendContent, asked);
  if (others.length && !(await read(others))) return null;
  try {
    return answerExisting(
      before,
      contentOfBody(ctx, userId, body, {
        uploads: others,
        gone,
        known: (before.content as SendContent).files,
      }),
    );
  } catch (err) {
    return sendErrorAnswer(err);
  }
}

export async function createScheduled(
  ctx: ScheduledContext,
  userId: string,
  body: Record<string, unknown>,
  uploads: readonly string[] = [],
) {
  const { db } = ctx;
  if (typeof body.clientKey !== 'string' || !UUID_RE.test(body.clientKey)) {
    return fail(400, 'clientKey must be a UUID');
  }
  const clientKey = body.clientKey;
  const before = await existingOf(db, userId, clientKey);
  // Kept by an older version, without what it said.
  const old = before && !before.content && answerExisting(before, null);
  if (old) return old;

  let spec: Spec;
  let sendAt: Date;
  let content: SendContent | null;
  try {
    const known = (before?.content as SendContent | null | undefined)?.files;
    const answer = before && answerExisting(before, contentOfBody(ctx, userId, body, { uploads, known }));
    if (answer) return answer;
    sendAt = checkSendAt(body.sendAt, ctx.svc.now());
    spec = await buildSpec(ctx, userId, body, uploads);
    content = contentOfBody(ctx, userId, body, { uploads, parts: spec.attachments });
  } catch (err) {
    return sendErrorAnswer(err);
  }
  const timeZone = checkTimeZone(body.timeZone);
  let stored: { id: string; created: boolean } | { again: Answer };
  try {
    stored = await db.transaction().execute(async (tx) => {
      await lockUser(tx, userId);
      const other = await existingOf(tx, userId, clientKey, true);
      const again = other && answerExisting(other, content);
      if (again) return { again };
      // The create rate lives in Postgres (created_at), so it holds across restarts.
      if ((await userUsage(tx, userId)).createdLastMinute >= LIMITS.createsPerMinute) {
        throw new SendError(
          429,
          'Too many messages scheduled in a short time. Try again in a minute.',
          'rate_limited',
        );
      }
      await checkLimits(tx, userId, 1, bytesOf(spec.payload, spec.attachments));
      // The first one stays as it is in the list, deleted or failed; the key is this one's.
      if (other)
        await tx
          .updateTable('scheduled_messages')
          .set({ client_key: randomUUID() })
          .where('id', '=', other.id)
          .execute();
      return storeScheduled(tx, ctx.svc.key, {
        userId,
        accountId: spec.accountId,
        clientKey,
        sendAt,
        timeZone,
        payload: spec.payload,
        summary: { ...spec.summary, attachmentCount: spec.attachments.length },
        attachments: spec.attachments,
        content,
      });
    });
  } catch (err) {
    return sendErrorAnswer(err);
  }
  if ('again' in stored) return stored.again;
  if (!stored.created) {
    const other = await existingOf(db, userId, clientKey);
    return (other && answerExisting(other, content)) ?? NOT_FOUND();
  }
  // Only now the scheduled row is the copy: the draft it was written in goes.
  const draft = body.draft;
  if (draft && typeof draft === 'object' && !Array.isArray(draft)) {
    await deleteSentDraft(
      ctx.svc.store,
      ctx.svc.mailbox,
      ctx.push,
      ctx.log,
      userId,
      draft as DraftPointer,
    ).catch((err) => ctx.log.warn({ err }, 'scheduled: draft not deleted'));
  }
  changed(ctx, userId, stored.id, 'scheduled');
  return ok({ id: stored.id, sendAt: sendAt.toISOString(), status: 'scheduled' }, 201);
}

export async function listScheduled(ctx: ScheduledContext, userId: string): Promise<Answer> {
  const sendingNow = sql<boolean>`(status = 'scheduled' and due_at <= now() + ${`${SEND_NOW_MS} milliseconds`}::interval)`;
  const [openRows, sent] = await Promise.all([
    ctx.db
      .selectFrom('scheduled_messages')
      .selectAll()
      .select(sendingNow.as('sending_now'))
      .where('user_id', '=', userId)
      .where((eb) =>
        eb.or([
          eb('status', 'not in', ['cancelled', 'sent']),
          eb.and([eb('status', '=', 'cancelled'), eb('purge_after', '>', sql<Date>`now()`)]),
        ]),
      )
      .orderBy('send_at')
      .orderBy('id')
      .execute(),
    ctx.db
      .selectFrom('scheduled_messages')
      .selectAll()
      .where('user_id', '=', userId)
      .where('status', '=', 'sent')
      .orderBy(sql`sent_at desc nulls last`)
      .orderBy('id')
      .limit(SENT_IN_LIST + 1)
      .execute(),
  ]);
  return {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
    body: {
      messages: [...openRows, ...sent.slice(0, SENT_IN_LIST)].map((r) => present(ctx.svc.key, r)),
      moreSent: sent.length > SENT_IN_LIST,
    },
  };
}

export async function countScheduled(
  ctx: ScheduledContext,
  userId: string,
  accountId: string,
): Promise<Answer> {
  if (!UUID_RE.test(accountId) || !(await ctx.svc.store.account(userId, accountId))) {
    return fail(404, 'Account not found');
  }
  const r = await ctx.db
    .selectFrom('scheduled_messages')
    .select(sql<string>`count(*)`.as('count'))
    .where('user_id', '=', userId)
    .where('account_id', '=', accountId)
    .where('status', 'not in', ['sent', 'cancelled'])
    .executeTakeFirstOrThrow();
  return ok({ count: Number(r.count) });
}

export async function getScheduled(ctx: ScheduledContext, userId: string, id: string): Promise<Answer> {
  const row = await owned(ctx.db, userId, id);
  if (!row || (row.status === 'cancelled' && !restorable(row, ctx.svc.now()))) return NOT_FOUND();
  const key = ctx.svc.key;
  const spec = row.payload_enc
    ? open<ScheduledPayload>(row.payload_enc, key, aad.payload(rowKey(row)))
    : null;
  if (row.payload_enc && !spec) return DECRYPT_FAILED();
  const metas = row.payload_enc
    ? (await attachmentMetas(ctx.db, key, rowKey(row))).filter((m) => m !== null)
    : [];
  const shown = spec
    ? {
        v: spec.v,
        messageId: spec.messageId,
        aliasId: spec.aliasId ?? null,
        to: spec.to,
        cc: spec.cc ?? [],
        bcc: spec.bcc ?? [],
        subject: spec.subject ?? '',
        body: spec.body ?? '',
        bodyIsHtml: spec.bodyIsHtml === true,
        quotedBody: spec.quotedBody ?? null,
        quotedBodyHtml: spec.quotedBodyHtml ?? null,
        signature: spec.signature ?? null,
        plaintextEmail: spec.plaintextEmail === true,
        inReplyTo: spec.inReplyTo ?? null,
        references: spec.references ?? null,
        priority: spec.priority === 'high' || spec.priority === 'low' ? spec.priority : 'normal',
        ...(spec.readReceipt ? { readReceipt: true } : {}),
        ...(spec.composeFont ? { composeFont: spec.composeFont } : {}),
        ...(spec.compose ? { compose: spec.compose } : {}),
      }
    : null;
  return {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
    body: { ...present(key, row), spec: shown, attachments: metas },
  };
}

export type AttachmentAnswer = Answer | { status: 200; bytes: Buffer; contentType: string; filename: string };

export async function getScheduledAttachment(
  ctx: ScheduledContext,
  userId: string,
  id: string,
  index: string,
): Promise<AttachmentAnswer> {
  const missing = () => fail(404, 'Attachment not found');
  if (!/^\d{1,3}$/.test(index)) return missing();
  const row = await owned(ctx.db, userId, id);
  if (!row || (row.status === 'cancelled' && !restorable(row, ctx.svc.now()))) return missing();
  let att: Awaited<ReturnType<typeof readAttachments>>[number] | undefined;
  try {
    [att] = await readAttachments(ctx.db, ctx.svc.key, rowKey(row), Number(index));
  } catch {
    return DECRYPT_FAILED('attachment');
  }
  if (!att) return missing();
  return {
    status: 200,
    bytes: att.content,
    contentType: att.meta.contentType || 'application/octet-stream',
    filename: att.meta.filename,
  };
}

const holdAnswer = (r: Row) =>
  ok({
    editToken: r.edit_token,
    editLeaseUntil: iso(r.edit_lease_until),
    version: r.version,
    statusBefore: r.status_before,
  });

export async function holdScheduled(
  ctx: ScheduledContext,
  userId: string,
  id: string,
  body: { editToken?: unknown; takeover?: unknown },
): Promise<Answer> {
  const { db } = ctx;
  const given = body.editToken;
  if (given !== undefined && given !== null) {
    if (typeof given !== 'string' || !UUID_RE.test(given)) return fail(400, 'editToken must be a UUID');
    const row = await scoped(
      db,
      userId,
      id,
      ['editing'],
      { edit_lease_until: sql<Date>`now() + ${EDIT_LEASE}` },
      sql<boolean>`edit_token = ${given}::uuid`,
    );
    return row ? holdAnswer(row) : lostHold(db, userId, id);
  }
  const takeover = body.takeover === true;
  const row = await scoped(
    db,
    userId,
    id,
    [...MOVABLE, 'editing'],
    {
      status: 'editing',
      status_before: sql<string>`case when status = 'editing' then status_before else status end`,
      edit_token: randomUUID(),
      edit_lease_until: sql<Date>`now() + ${EDIT_LEASE}`,
    },
    takeover
      ? undefined
      : sql<boolean>`(status <> 'editing' or edit_lease_until is null or edit_lease_until < now())`,
  );
  if (!row) {
    const current = await owned(db, userId, id);
    if (current?.status === 'editing') {
      return fail(409, 'This message is open for editing somewhere else.', {
        code: 'held_elsewhere',
        status: 'editing',
      });
    }
    return current ? stateFail(current.status) : NOT_FOUND();
  }
  changed(ctx, userId, row.id, 'editing');
  return holdAnswer(row);
}

export async function releaseScheduled(
  ctx: ScheduledContext,
  userId: string,
  id: string,
  body: { editToken?: unknown; keepPaused?: unknown },
): Promise<Answer> {
  const token = typeof body.editToken === 'string' ? body.editToken : '';
  if (!UUID_RE.test(token)) return fail(400, 'editToken is required');
  const clear = { status_before: null, edit_token: null, edit_lease_until: null };
  const sets: Sets =
    body.keepPaused === true
      ? {
          status: sql<string>`case when status_before in ('failed', 'uncertain') then status_before else 'paused' end`,
          pause_reason: sql<string>`case when status_before in ('paused', 'failed', 'uncertain') then pause_reason else 'user' end`,
          ...clear,
        }
      : { status: sql<string>`coalesce(status_before, 'scheduled')`, ...clear };
  const row = await scoped(ctx.db, userId, id, ['editing'], sets, sql<boolean>`edit_token = ${token}::uuid`);
  if (!row) return lostHold(ctx.db, userId, id);
  changed(ctx, userId, row.id, row.status);
  return ok({ status: row.status });
}

// Send now: due in 10 s so its Undo has a window. The Undo token carries what Send now replaced,
// sealed with the instance key and bound to id, user and version: the client cannot forge it.

const undoAad = (r: Pick<Row, 'id' | 'user_id' | 'version'>) =>
  `scheduled:${r.id}:${r.user_id}:undo:${r.version}`;

type Previous = Pick<
  Row,
  'status' | 'send_at' | 'due_at' | 'attempts' | 'failure_code' | 'pause_reason' | 'smtp_started_at'
>;

function sendNowAnswer(key: string, previous: Previous, updated: Row) {
  const until = new Date(updated.send_at).getTime();
  const undoToken = seal(
    {
      sendAt: iso(updated.send_at),
      until,
      previous: {
        status: previous.status,
        sendAt: iso(previous.send_at),
        dueAt: iso(previous.due_at),
        attempts: previous.attempts,
        failureCode: previous.failure_code,
        pauseReason: previous.pause_reason,
        smtpStartedAt: iso(previous.smtp_started_at),
      },
    },
    key,
    undoAad(updated),
  ).toString('base64url');
  return {
    status: 'scheduled',
    sendAt: iso(updated.send_at),
    undoToken,
    undoUntil: new Date(until).toISOString(),
  };
}

/** Send now's time, to the millisecond, from the clock as the statement runs. */
async function sendNowAt(db: Database): Promise<Date> {
  const r = await sql<{
    at: Date;
  }>`select date_trunc('milliseconds', clock_timestamp() + ${`${SEND_NOW_MS} milliseconds`}::interval) as at`.execute(
    db,
  );
  return r.rows[0]?.at as Date;
}

export async function updateScheduled(
  ctx: ScheduledContext,
  userId: string,
  id: string,
  body: Record<string, unknown>,
  uploads: readonly string[] = [],
): Promise<Answer> {
  const { db } = ctx;
  const editToken = typeof body.editToken === 'string' ? body.editToken : '';
  if (!UUID_RE.test(editToken)) return fail(400, 'editToken is required');
  if (!Number.isInteger(body.version)) return fail(400, 'version is required');
  const keep = Array.isArray(body.keepAttachments) ? (body.keepAttachments as unknown[]) : [];
  if (!keep.every((i) => Number.isInteger(i) && (i as number) >= 0)) {
    return fail(400, 'keepAttachments must be attachment indexes');
  }
  // Missing fields answer before any lookup, as the old route did.
  const missing = missingSendFields(body);
  if (missing) return fail(400, missing);
  const sendNow = body.sendNow === true;

  const current = await owned(db, userId, id);
  if (!current) return NOT_FOUND();
  if (current.status !== 'editing' || current.edit_token !== editToken) return lostHold(db, userId, id);
  if (current.version !== body.version) {
    return fail(409, 'This message was changed elsewhere. Open it again.', { code: 'version_conflict' });
  }
  const ask = confirmFor(current.status_before, current.pause_reason, body.confirm);
  if (ask) return askAnswer(ask);

  let spec: Spec;
  let sendAt: Date | null = null;
  try {
    if (!sendNow) sendAt = checkSendAt(body.sendAt, ctx.svc.now());
    const before = open<ScheduledPayload>(current.payload_enc, ctx.svc.key, aad.payload(rowKey(current)));
    const all = [...new Set([...(before?.uploads ?? []), ...uploads])];
    spec = await buildSpec(ctx, userId, body, all, before?.messageId);
  } catch (err) {
    return sendErrorAnswer(err);
  }
  const timeZone = checkTimeZone(body.timeZone);

  type Saved =
    | { lost: true }
    | { conflict: true }
    | { ask: { code: string; error: string } }
    | { version: number; previous?: Previous; updated?: Row };
  let saved: Saved;
  try {
    saved = await db.transaction().execute(async (tx): Promise<Saved> => {
      await lockUser(tx, userId);
      const row = await owned(tx, userId, id, true);
      if (row?.status !== 'editing' || row.edit_token !== editToken) return { lost: true };
      if (row.version !== body.version) return { conflict: true };
      const again = confirmFor(row.status_before, row.pause_reason, body.confirm);
      if (again) return { ask: again };
      const kept = keep.length
        ? (await readAttachments(tx, ctx.svc.key, rowKey(row))).filter((a) => keep.includes(a.index))
        : [];
      if (kept.length !== new Set(keep).size) {
        throw new SendError(400, 'keepAttachments names an attachment the message does not have');
      }
      const attachments: StoredAttachment[] = [
        ...kept.map(({ meta, content }) => ({
          filename: meta.filename,
          contentType: meta.contentType,
          disposition: meta.disposition,
          kind: meta.kind,
          ...(meta.cid ? { cid: meta.cid } : {}),
          content,
        })),
        ...spec.attachments,
      ];
      if (attachments.reduce((n, a) => n + a.content.length, 0) > LIMITS.attachmentBytes) {
        throw new SendError(400, 'Total attachment size exceeds 25 MB');
      }
      await checkLimits(tx, userId, 1, bytesOf(spec.payload, attachments), row.id);
      const version = await replaceContent(tx, ctx.svc.key, rowKey(row), {
        payload: spec.payload,
        summary: { ...spec.summary, attachmentCount: attachments.length },
        attachments,
      });
      const at = sendNow ? await sendNowAt(tx) : (sendAt as Date);
      const updated = await tx
        .updateTable('scheduled_messages')
        .set({
          status: 'scheduled',
          account_id: spec.accountId,
          send_at: at,
          due_at: at,
          time_zone: timeZone,
          attempts: 0,
          failure_code: null,
          pause_reason: null,
          status_before: null,
          edit_token: null,
          edit_lease_until: null,
          smtp_started_at: null,
          updated_at: sql<Date>`now()`,
        })
        .where('id', '=', row.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return sendNow
        ? { version, previous: { ...row, status: row.status_before || 'scheduled' }, updated }
        : { version };
    });
  } catch (err) {
    return sendErrorAnswer(err);
  }
  if ('lost' in saved) return lostHold(db, userId, id);
  if ('conflict' in saved) {
    return fail(409, 'This message was changed elsewhere. Open it again.', { code: 'version_conflict' });
  }
  if ('ask' in saved) return askAnswer(saved.ask);
  changed(ctx, userId, id, 'scheduled');
  if (saved.previous && saved.updated) {
    return ok({ id, version: saved.version, ...sendNowAnswer(ctx.svc.key, saved.previous, saved.updated) });
  }
  return ok({ id, version: saved.version, sendAt: sendAt?.toISOString(), status: 'scheduled' });
}

/** The confirmation must still hold in the UPDATE, in case the row changed after it was read. */
const confirmed = (confirm: boolean) =>
  sql<boolean>`(${confirm}::boolean or (status <> 'uncertain' and pause_reason is distinct from 'restored'))`;

export async function rescheduleScheduled(
  ctx: ScheduledContext,
  userId: string,
  id: string,
  body: { sendAt?: unknown; timeZone?: unknown; confirm?: unknown },
): Promise<Answer> {
  const row = await owned(ctx.db, userId, id);
  if (!row) return NOT_FOUND();
  const confirm = body.confirm === true;
  let sendAt: Date;
  try {
    sendAt = checkSendAt(body.sendAt, ctx.svc.now());
  } catch (err) {
    return sendErrorAnswer(err);
  }
  const ask = confirmFor(row.status, row.pause_reason, confirm);
  if (ask) return askAnswer(ask);
  const updated = await scoped(
    ctx.db,
    userId,
    row.id,
    MOVABLE,
    {
      status: 'scheduled',
      send_at: sendAt,
      due_at: sendAt,
      time_zone: checkTimeZone(body.timeZone),
      attempts: 0,
      failure_code: null,
      pause_reason: null,
    },
    confirmed(confirm),
  );
  if (!updated) return noChange(ctx.db, userId, row.id);
  changed(ctx, userId, row.id, 'scheduled');
  return ok({ status: 'scheduled', sendAt: iso(updated.send_at) });
}

export async function sendScheduledNow(
  ctx: ScheduledContext,
  userId: string,
  id: string,
  body: { confirm?: unknown; editToken?: unknown },
): Promise<Answer> {
  const given = body.editToken;
  if (given !== undefined && given !== null && (typeof given !== 'string' || !UUID_RE.test(given))) {
    return fail(400, 'editToken must be a UUID');
  }
  type Done =
    | { missing: true }
    | { lost: true }
    | { state: string }
    | { ask: { code: string; error: string } }
    | { sendingNow: true }
    | { previous: Previous; updated: Row };
  const done = await ctx.db.transaction().execute(async (tx): Promise<Done> => {
    const row = await owned(tx, userId, id, true);
    if (!row) return { missing: true };
    const editing = row.status === 'editing';
    if (given && !(editing && row.edit_token === given)) return { lost: true };
    if (editing && !given) return { state: row.status };
    const previousStatus = editing ? row.status_before || 'scheduled' : row.status;
    if (!MOVABLE.includes(previousStatus)) return { state: row.status };
    const ask = confirmFor(previousStatus, row.pause_reason, body.confirm);
    if (ask) return { ask };
    const at = await sendNowAt(tx);
    // Already due within Send now's delay (another Send now in its window): refused, so the first
    // Undo still stands. One held in a composer is never refused.
    const updated = await tx
      .updateTable('scheduled_messages')
      .set({
        status: 'scheduled',
        send_at: at,
        due_at: at,
        attempts: 0,
        failure_code: null,
        pause_reason: null,
        status_before: null,
        edit_token: null,
        edit_lease_until: null,
        updated_at: sql<Date>`now()`,
      })
      .where('id', '=', row.id)
      .where('user_id', '=', userId)
      .where(
        sql<boolean>`not (${previousStatus}::text = 'scheduled' and status <> 'editing' and due_at <= clock_timestamp() + ${`${SEND_NOW_MS} milliseconds`}::interval)`,
      )
      .returningAll()
      .executeTakeFirst();
    if (!updated) return { sendingNow: true };
    return { previous: { ...row, status: previousStatus }, updated };
  });
  if ('lost' in done) return lostHold(ctx.db, userId, id);
  if ('missing' in done) return NOT_FOUND();
  if ('state' in done) return stateFail(done.state);
  if ('ask' in done) return askAnswer(done.ask);
  if ('sendingNow' in done) {
    return fail(409, 'This message is about to be sent.', { code: 'sending_now', status: 'scheduled' });
  }
  changed(ctx, userId, id, 'scheduled');
  return ok(sendNowAnswer(ctx.svc.key, done.previous, done.updated));
}

type UndoToken = {
  sendAt: string;
  until: number;
  previous: {
    status: string;
    sendAt: string;
    dueAt: string;
    attempts: number;
    failureCode: string | null;
    pauseReason: string | null;
    smtpStartedAt?: string | null;
  };
};

export async function undoScheduledSendNow(
  ctx: ScheduledContext,
  userId: string,
  id: string,
  body: { undoToken?: unknown },
): Promise<Answer> {
  const row = await owned(ctx.db, userId, id);
  if (!row) return NOT_FOUND();
  const elsewhere = () =>
    fail(409, 'This message is open in another window.', { code: 'held_elsewhere', status: 'editing' });
  if (row.status === 'editing') return elsewhere();
  let token: UndoToken | null = null;
  try {
    token = open<UndoToken>(
      Buffer.from(String(body.undoToken ?? ''), 'base64url'),
      ctx.svc.key,
      undoAad(row),
    );
  } catch {
    token = null;
  }
  if (!token?.previous)
    return fail(409, 'This can no longer be undone.', { code: 'undo_expired', status: row.status });
  const late = () => fail(409, 'Too late to undo: the message is going out.', { code: 'undo_expired' });
  if (ctx.svc.now() >= token.until)
    return { ...late(), body: { ...(late().body as object), status: row.status } };
  const p = token.previous;
  const due = sql<boolean>`(${p.status}::text = 'scheduled' and least(${p.sendAt}::timestamptz, ${p.dueAt}::timestamptz) < ${DUE_MARGIN})`;
  const carried = p.smtpStartedAt !== undefined;
  const updated = await scoped(
    ctx.db,
    userId,
    row.id,
    ['scheduled'],
    {
      status: sql<string>`case when ${due} then 'paused' else ${p.status}::text end`,
      send_at: new Date(p.sendAt),
      due_at: new Date(p.dueAt),
      attempts: p.attempts,
      failure_code: p.failureCode,
      pause_reason: sql<string>`case when ${due} then 'user' else ${p.pauseReason}::text end`,
      ...(carried ? { smtp_started_at: p.smtpStartedAt ? new Date(p.smtpStartedAt) : null } : {}),
    },
    sql<boolean>`send_at = ${new Date(token.sendAt)} and version = ${row.version}`,
  );
  if (!updated) {
    const now = await owned(ctx.db, userId, row.id);
    return now?.status === 'editing' ? elsewhere() : late();
  }
  changed(ctx, userId, row.id, updated.status);
  return ok({
    status: updated.status,
    sendAt: iso(updated.send_at),
    ...(updated.pause_reason ? { pauseReason: updated.pause_reason } : {}),
  });
}

export async function resumeScheduled(
  ctx: ScheduledContext,
  userId: string,
  id: string,
  body: { confirm?: unknown },
): Promise<Answer> {
  const row = await owned(ctx.db, userId, id);
  if (!row) return NOT_FOUND();
  const confirm = body.confirm === true;
  if (!['paused', 'failed'].includes(row.status)) return stateFail(row.status);
  const ask = confirmFor(row.status, row.pause_reason, confirm);
  if (ask) return askAnswer(ask);
  if (row.pause_reason === 'needs_reauth' || row.pause_reason === 'account_disabled') {
    const account = await ctx.svc.store.account(userId, row.account_id);
    if (!account?.enabled) return fail(409, 'Turn the account on again first.', { code: 'account_disabled' });
    if (REAUTH_CODES.has(account.sync_error_code ?? '')) {
      return fail(409, 'Sign in to the account again first.', { code: 'needs_reauth' });
    }
  }
  const updated = await scoped(
    ctx.db,
    userId,
    row.id,
    ['paused', 'failed'],
    {
      status: 'scheduled',
      send_at: sql<Date>`now()`,
      due_at: sql<Date>`now()`,
      attempts: 0,
      failure_code: null,
      pause_reason: null,
    },
    confirmed(confirm),
  );
  if (!updated) return noChange(ctx.db, userId, row.id);
  changed(ctx, userId, row.id, 'scheduled');
  return ok({ status: 'scheduled', sendAt: iso(updated.send_at) });
}

export async function sendScheduledAnyway(
  ctx: ScheduledContext,
  userId: string,
  id: string,
  body: { confirm?: unknown },
): Promise<Answer> {
  const row = await owned(ctx.db, userId, id);
  if (!row) return NOT_FOUND();
  if (row.status !== 'uncertain') return stateFail(row.status);
  if (body.confirm !== true) return askAnswer(CONFIRM.uncertain);
  const updated = await scoped(ctx.db, userId, row.id, ['uncertain'], {
    status: 'scheduled',
    send_at: sql<Date>`now()`,
    due_at: sql<Date>`now()`,
    attempts: 0,
    failure_code: null,
    smtp_started_at: null,
  });
  if (!updated) return noChange(ctx.db, userId, row.id);
  changed(ctx, userId, row.id, 'scheduled');
  return ok({ status: 'scheduled', sendAt: iso(updated.send_at) });
}

export async function markScheduledSent(ctx: ScheduledContext, userId: string, id: string): Promise<Answer> {
  const done = await ctx.db
    .transaction()
    .execute(async (tx): Promise<{ state: string } | { sent: Row } | null> => {
      const row = await owned(tx, userId, id, true);
      if (!row) return null;
      if (row.status !== 'uncertain') return { state: row.status };
      await tx
        .updateTable('scheduled_messages')
        .set({
          status: 'sent',
          sent_at: sql<Date>`now()`,
          payload_enc: null,
          summary_enc: null,
          failure_code: null,
          result_enc: seal({ ok: true, markedSent: true }, ctx.svc.key, aad.result(row)),
          purge_after: sql<Date>`now()`,
          updated_at: sql<Date>`now()`,
        })
        .where('id', '=', row.id)
        .execute();
      await tx.deleteFrom('scheduled_message_attachments').where('scheduled_id', '=', row.id).execute();
      return { sent: row };
    });
  if (!done) return NOT_FOUND();
  if ('state' in done) return stateFail(done.state);
  await freeUploadsOf(ctx, done.sent);
  changed(ctx, userId, id, 'sent');
  return ok({ status: 'sent' });
}

export async function cancelScheduled(ctx: ScheduledContext, userId: string, id: string): Promise<Answer> {
  const row = await scoped(ctx.db, userId, id, [...MOVABLE, 'editing'], {
    status: 'cancelled',
    status_before: sql<string>`case when status = 'editing' then status_before else status end`,
    purge_after: sql<Date>`now() + ${CANCEL_UNDO}`,
    edit_token: null,
    edit_lease_until: null,
  });
  if (!row) {
    const current = await owned(ctx.db, userId, id);
    if (!current) return NOT_FOUND();
    if (current.status === 'cancelled')
      return ok({ status: 'cancelled', undoUntil: iso(current.purge_after) });
    return stateFail(current.status);
  }
  changed(ctx, userId, row.id, 'cancelled');
  return ok({ status: 'cancelled', undoUntil: iso(row.purge_after) });
}

export async function restoreScheduled(ctx: ScheduledContext, userId: string, id: string): Promise<Answer> {
  type Restored = { missing: true } | { state: string } | { expired: true } | { row: Row };
  let r: Restored;
  try {
    r = await ctx.db.transaction().execute(async (tx): Promise<Restored> => {
      await lockUser(tx, userId);
      const current = await owned(tx, userId, id, true);
      if (!current) return { missing: true };
      if (current.status !== 'cancelled') return { state: current.status };
      await checkLimits(tx, userId, 1, 0, id);
      const due = sql<boolean>`(coalesce(status_before, 'scheduled') = 'scheduled' and least(send_at, due_at) < ${DUE_MARGIN})`;
      const row = await tx
        .updateTable('scheduled_messages')
        .set({
          status: sql<string>`case when ${due} then 'paused' else coalesce(status_before, 'scheduled') end`,
          pause_reason: sql<string>`case when ${due} then 'user' else pause_reason end`,
          status_before: null,
          purge_after: null,
          updated_at: sql<Date>`now()`,
        })
        .where('id', '=', id)
        .where('user_id', '=', userId)
        .where('status', '=', 'cancelled')
        .where('purge_after', '>', sql<Date>`now()`)
        .returningAll()
        .executeTakeFirst();
      return row ? { row } : { expired: true };
    });
  } catch (err) {
    return sendErrorAnswer(err);
  }
  if ('missing' in r) return NOT_FOUND();
  if ('state' in r) return stateFail(r.state);
  if ('expired' in r) return fail(409, 'This can no longer be undone.', { status: 'cancelled' });
  const { row } = r;
  changed(ctx, userId, row.id, row.status);
  return ok({
    status: row.status,
    sendAt: iso(row.send_at),
    ...(row.status === 'paused' && row.pause_reason ? { pauseReason: row.pause_reason } : {}),
  });
}

export async function deleteScheduled(ctx: ScheduledContext, userId: string, id: string): Promise<Answer> {
  if (!UUID_RE.test(id)) return NOT_FOUND();
  const gone = await ctx.db
    .deleteFrom('scheduled_messages')
    .where('id', '=', id)
    .where('user_id', '=', userId)
    .where('status', '<>', 'sending')
    .returning('id')
    .executeTakeFirst();
  if (!gone) return noChange(ctx.db, userId, id);
  changed(ctx, userId, id, 'deleted');
  return { status: 204, body: null };
}

/** `fromScheduled` of a draft save: deletes the row while that edit hold is still the caller's. */
export async function removeEdited(
  ctx: ScheduledContext,
  userId: string,
  from: { id: string; editToken: string },
): Promise<boolean> {
  if (!UUID_RE.test(from.id) || !UUID_RE.test(from.editToken)) return false;
  const gone = await ctx.db
    .deleteFrom('scheduled_messages')
    .where('id', '=', from.id)
    .where('user_id', '=', userId)
    .where('status', '=', 'editing')
    .where('edit_token', '=', from.editToken)
    .returning('id')
    .executeTakeFirst();
  if (gone) changed(ctx, userId, from.id, 'deleted');
  return gone !== undefined;
}

// ── The sender's mailer ─────────────────────────────────────────────────────

/** Builds one attempt: From read now (an alias gone fails), signature and plain-text choice as stored. */
export function scheduledMailer(svc: SendServices, log: Logger): ScheduledMailer {
  return {
    async prepare(job: ScheduledJob) {
      let resolved: Awaited<ReturnType<typeof resolveIdentity>>;
      try {
        resolved = await resolveIdentity(svc, job.userId, job.input, {
          strictAlias: true,
          log,
          inlineImages: false,
        });
      } catch (err) {
        if (err instanceof SendError && err.message === 'Alias not found')
          throw new ScheduledFailure('alias_missing');
        if (err instanceof SendError && err.status === 404) throw new ScheduledFailure('account_missing');
        throw err;
      }
      resolved.identity.signature = job.payload.signature ?? null;
      resolved.identity.plaintextEmail = job.payload.plaintextEmail === true;
      return prepareDelivery(svc, job.userId, resolved, job.input, job.attachments, {
        messageId: job.messageId,
        date: job.date,
      });
    },
  };
}
