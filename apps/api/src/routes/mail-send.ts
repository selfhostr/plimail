// Compose and send: specs/api/mail-send.md, contract `mailSendRoutes`. The work is in `@plimail/smtp`
// and `src/mail/`; these handlers read the request, call it, and answer.
//
// Bodies are read raw (`rawBody`) wherever the spec gives its own 400 messages: the checks of
// `@plimail/smtp` and `src/mail/` produce them, in the spec's order.
import { mailSendRoutes } from '@plimail/contract';
import { BudgetExceededError } from '@plimail/core';
import { proxyRemoteImages, sanitizeEmail } from '@plimail/mime';
import {
  type Delivery,
  DeliveryError,
  deleteDraft,
  deliverAndRecord,
  MAX_ATTACHMENT_BYTES,
  missingSendFields,
  SendError,
  SHORT_ANSWER_TIMEOUT_MS,
  SMTP_DISABLED_CODE,
  saveDraft,
  serverAutoSavesSent,
  singleUid,
  UUID_RE,
  validateDraftInput,
} from '@plimail/smtp';
import type { Context } from 'hono';
import type { AppEnv } from '../env.ts';
import { keepsItsWords } from '../guards.ts';
import { attachmentSafetyHeaders, downloadType, imageProxyPath } from '../mail/body.ts';
import { imageSigner } from '../mail/imageProxy.ts';
import type { Api } from '../route.ts';
import { imageSize, MAX_STORED_BYTES, MAX_UPLOAD_BYTES, sniffImage, stripMetadata } from '../send/images.ts';
import { quoteOf } from '../send/quote.ts';
import * as scheduled from '../send/scheduled.ts';
import {
  draftDeps,
  freeLock,
  googleImap,
  inlineComposeImages,
  isEncryptedDraft,
  type Push,
  prepareDelivery,
  refOf,
  resolveForwarded,
  resolveIdentity,
  type SendServices,
  takeLock,
} from '../send/sending.ts';
import {
  assessReceipt,
  buildMdn,
  buildReaction,
  headerMap,
  isEmoji,
  MAX_REACTIONS,
  MDN_SENT,
  reactionBlocker,
  reactionRecipients,
  reactionReferences,
  reactionSubject,
  receiptMode,
} from '../send/special.ts';
import type { MessageRow } from '../send/store.ts';
import { expandInlineUploads, expandUploads, UploadsError, uploadIds } from '../send/uploads.ts';
import { sendingOff } from './helpers.ts';

const byId = Object.fromEntries(mailSendRoutes.map((r) => [r.id, r])) as {
  [R in (typeof mailSendRoutes)[number] as R['id']]: R;
};

type C = Context<AppEnv>;
type Status = Parameters<C['json']>[1];
const RAW = { rawBody: true } as const;

const svcOf = (c: C): SendServices => c.get('deps').send;
const pushOf =
  (c: C): Push =>
  (userId, event) =>
    c.get('deps').hub.send(userId, event);
const answer = (c: C, status: number, body: unknown) => c.json(body as object, status as Status);
const sendError = (c: C, err: unknown) => {
  if (!(err instanceof SendError)) throw err;
  return answer(c, err.status, { error: err.message, ...(err.code ? { code: err.code } : {}) });
};

/** Immediate and held sends a user may start in a minute (scheduled sends have their own 30, in Postgres). */
export const SENDS_PER_MINUTE = 30;

const TOO_MUCH_AT_ONCE = 'Too many large messages are being sent at the same time. Try again in a minute.';

/** What the message of a send request keeps in memory, its uploaded files not counted. */
function contentBytes(body: Record<string, unknown>): number {
  const text = (v: unknown) => (typeof v === 'string' ? v.length : 0);
  const files = Array.isArray(body.attachments) ? (body.attachments as Array<{ content?: unknown }>) : [];
  return (
    text(body.body) +
    text(body.quotedBody) +
    text(body.quotedBodyHtml) +
    files.reduce((n, a) => n + Math.ceil(text(a?.content) * 0.75), 0)
  );
}

/**
 * Draft saves a user may make in a minute: each one may fetch forwarded parts again and write up to 35 MB
 * over IMAP. An autosave every few seconds stays far below.
 */
export const DRAFT_SAVES_PER_MINUTE = 60;

/** The JSON body as express.json() read it: `{}` for anything that is not JSON. Null: malformed. */
async function readJson(c: C): Promise<Record<string, unknown> | null> {
  if (!/^application\/(?:[\w.+-]+\+)?json\b/i.test(c.req.header('content-type') ?? '')) return {};
  const text = await c.req.text();
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return null;
  }
}

/** `Content-Disposition: attachment` with an ASCII fallback and the UTF-8 name. */
function attachmentDisposition(filename: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes
  const clean = filename.replace(/[\r\n\x00-\x1f\x7f"\\]/g, '_') || 'attachment';
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

/** A send result as the frontend reads it, from a delivery error: its public words and code. */
function deliveryFailure(err: DeliveryError) {
  return { error: err.publicMessage, ...(err.publicCode ? { code: err.publicCode } : {}) };
}

export function registerMailSendRoutes(api: Api): void {
  const log = api.deps.log;

  /**
   * `uploadedAttachments` become entries of `attachments` before the body is checked. An answer when one is
   * not the user's (404 `Attachment not found`) or the files together are over 25 MB; their ids otherwise.
   */
  const expand = async (
    c: C,
    body: Record<string, unknown>,
    shape: 'content' | 'contentBase64',
    reserve?: (bytes: number) => void,
  ) => {
    try {
      const now = new Date(svcOf(c).now());
      const files = await expandUploads(api.deps.db, c.get('userId'), body, shape, now, reserve);
      // Drafts only: a send carries its text whole.
      if (shape === 'contentBase64') await expandInlineUploads(api.deps.db, c.get('userId'), body, now);
      return files;
    } catch (err) {
      if (err instanceof UploadsError) return answer(c, err.status, { error: err.message });
      throw err;
    }
  };

  // ── Send, undo send ──

  const sendNow = async (c: C, arrived: () => void) => {
    const off = sendingOff(c);
    if (off) return off;
    const svc = svcOf(c);
    const userId = c.get('userId');
    const body = await readJson(c);
    if (body === null) return answer(c, 400, { error: 'Invalid JSON body' });
    // `accountId and to required` stays the first answer: only a send that has both is counted.
    const rate = missingSendFields(body)
      ? null
      : c.get('deps').mailAccounts.rateLimiter.consume(`send:${userId}`, SENDS_PER_MINUTE, 60_000);
    if (rate?.limited) {
      c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
      return answer(c, 429, {
        error: 'Too many messages sent in a short time. Try again in a minute.',
        code: 'rate_limited',
      });
    }
    const held = svc.memory.lease(userId);
    const reserve = (bytes: number) => {
      try {
        held.add(bytes);
      } catch (err) {
        if (!(err instanceof BudgetExceededError)) throw err;
        log.warn({ userId, scope: err.scope }, 'send refused: too many messages in memory');
        throw new SendError(429, TOO_MUCH_AT_ONCE, 'rate_limited');
      }
    };
    let handed = false;
    try {
      reserve(contentBytes(body));
      const named = uploadIds(body);
      const uploads = await expand(c, body, 'content', reserve);
      if (!Array.isArray(uploads)) {
        // Gone because this very message was sent: its retry gets the answer it missed.
        const before =
          uploads.status === 404
            ? await svc.outbox.replay(userId, body, c.req.header('x-idempotency-key'), named, async (ids) =>
                Array.isArray(
                  await expand(c, Object.assign(body, { uploadedAttachments: ids }), 'content', reserve),
                ),
              )
            : null;
        return before ? answer(c, before.status, before.body) : uploads;
      }
      handed = true;
      arrived();
      const result = await svc.outbox.send(
        userId,
        body,
        c.req.header('x-idempotency-key'),
        async (input) => {
          const resolved = await resolveIdentity(svc, userId, input, { log });
          const forwarded = await resolveForwarded(svc, userId, input);
          const parts = [...forwarded.parts, ...forwarded.messages];
          // Forwarded files were not known before they were fetched.
          reserve(parts.reduce((n, p) => n + p.content.length, 0));
          return prepareDelivery(svc, userId, resolved, input, parts);
        },
        held.release,
        uploads,
      );
      if ('saysWhy' in result && result.saysWhy) keepsItsWords(c);
      return answer(c, result.status, result.body);
    } catch (err) {
      if (err instanceof SendError && err.status === 429) c.header('Retry-After', '30');
      return sendError(c, err);
    } finally {
      if (!handed) held.release();
    }
  };

  api.route(
    byId['mailSend.send'],
    async (c) => {
      // Counted from here, before its body is read, until `outbox.send` counts it.
      const arrived = svcOf(c).outbox.trying(c.get('userId'), c.req.header('x-idempotency-key'));
      try {
        return await sendNow(c, arrived);
      } finally {
        arrived();
      }
    },
    RAW,
  );

  api.route(
    byId['mailSend.sendReaction'],
    async (c) => {
      const off = sendingOff(c);
      if (off) return off;
      const svc = svcOf(c);
      const userId = c.get('userId');
      const body = (await readJson(c)) ?? {};
      const { messageId, emoji } = body;
      if (typeof messageId !== 'string' || !UUID_RE.test(messageId)) {
        return answer(c, 400, { error: 'messageId required' });
      }
      if (!isEmoji(emoji))
        return answer(c, 400, { error: 'emoji must be a single emoji', code: 'invalid_emoji' });
      const target = await svc.store.message(userId, messageId);
      if (!target) return answer(c, 404, { error: 'Message not found' });
      const own = await svc.store.ownAddresses(userId, target.account_id);
      const ownSet = new Set(own.map((o) => o.email));
      const blocker = reactionBlocker(target, ownSet);
      if (blocker) return answer(c, 422, { error: 'This message cannot be reacted to', code: blocker });
      const mine = await svc.store.reactionsSent(
        target.account_id,
        target.message_id as string,
        [...ownSet],
        emoji,
      );
      if (mine.same)
        return answer(c, 409, { error: 'Already reacted with this emoji', code: 'already_reacted' });
      if (mine.count >= MAX_REACTIONS) {
        return answer(c, 422, { error: 'Too many reactions', code: 'too_many_reactions' });
      }
      const { to, cc } = reactionRecipients(target, ownSet);
      if (!to.length)
        return answer(c, 422, { error: 'Nobody to send the reaction to', code: 'no_recipients' });
      // The alias the message was sent to sends the reaction.
      const addressed = new Set(
        [...target.to_addresses, ...target.cc_addresses].map((a) =>
          String(a.email ?? a.address ?? '').toLowerCase(),
        ),
      );
      const alias = own.find((o) => o.aliasId && addressed.has(o.email));

      // A double click, or a retry of a lost answer, sends one reaction.
      const lock = `reaction:${userId}:${messageId}:${emoji}`;
      if (!takeLock(svc, lock, 60_000)) {
        return answer(c, 409, { error: 'This reaction is already being sent.', code: 'already_reacted' });
      }
      try {
        const resolved = await resolveIdentity(
          svc,
          userId,
          { accountId: target.account_id, aliasId: alias?.aliasId ?? undefined, editedSignature: null },
          { log },
        );
        const built = await buildReaction({
          fromName: resolved.identity.fromName,
          fromEmail: resolved.identity.fromEmail,
          to,
          cc,
          subject: reactionSubject(target.subject),
          inReplyTo: target.message_id as string,
          references: reactionReferences(target),
          emoji,
        });
        const delivery: Delivery = {
          userId,
          accountId: target.account_id,
          built,
          send: await svc.smtp(resolved.account),
          // Sent copy as for any send: a server that files it itself (Gmail SMTP) gets no APPEND.
          serverAutoSaves: serverAutoSavesSent(resolved.account, googleImap(resolved.account)),
          sentMeta: {
            messageId: built.messageId,
            subject: reactionSubject(target.subject),
            from: { name: resolved.identity.fromName, address: resolved.identity.fromEmail },
            to,
            cc,
            bcc: [],
            snippet: emoji,
            date: built.date,
            inReplyTo: target.message_id,
            references: reactionReferences(target),
            hasAttachments: false,
          },
        };
        const deps = svc.deliver;
        const result = await deliverAndRecord(delivery, {
          ...deps,
          // Within the lock of the reaction (60 s): it must not go out twice.
          answerTimeoutMs: SHORT_ANSWER_TIMEOUT_MS,
          bookkeeping: {
            ...deps.bookkeeping,
            writeSentRow: (a, f, u, meta) => svc.store.writeSentRow(a, f, u, meta, { emoji }),
          },
        });
        return answer(c, 200, { ...result, emoji });
      } catch (err) {
        freeLock(svc, lock);
        if (err instanceof DeliveryError) {
          if (err.saysWhy) keepsItsWords(c);
          return answer(c, err.publicCode === SMTP_DISABLED_CODE ? 503 : 500, deliveryFailure(err));
        }
        return sendError(c, err);
      }
    },
    RAW,
  );

  const heldId = (c: C) => {
    const id = c.req.param('id') ?? '';
    return UUID_RE.test(id) ? id : null;
  };

  api.route(byId['mailSend.sendStatus'], async (c) => {
    const id = heldId(c);
    if (!id) return answer(c, 400, { error: 'Invalid id' });
    return answer(c, 200, svcOf(c).outbox.held.status(c.get('userId'), id));
  });

  api.route(byId['mailSend.cancelSend'], async (c) => {
    const id = heldId(c);
    if (!id) return answer(c, 400, { error: 'Invalid id' });
    return answer(c, 200, await svcOf(c).outbox.held.cancel(c.get('userId'), id));
  });

  api.route(byId['mailSend.sendHeldNow'], async (c) => {
    const off = sendingOff(c);
    if (off) return off;
    const id = heldId(c);
    if (!id) return answer(c, 400, { error: 'Invalid id' });
    return answer(c, 200, svcOf(c).outbox.held.sendNow(c.get('userId'), id));
  });

  // ── Read receipts ──

  type Looked =
    | { error: [number, string] }
    | { mode: 'never' }
    | {
        row: MessageRow;
        mode: 'ask' | 'always';
        h: Map<string, string>;
        assessment: ReturnType<typeof assessReceipt>;
      };

  /** The message as the mail server has it now: headers re-read, never taken from the client. */
  async function lookUpReceipt(
    svc: SendServices,
    userId: string,
    id: string,
    honourNever: boolean,
  ): Promise<Looked> {
    const mode = receiptMode(await svc.store.preferences(userId));
    if (mode === 'never' && honourNever) return { mode };
    const row = await svc.store.message(userId, id);
    if (!row) return { error: [404, 'Message not found'] };
    if (!(await svc.store.account(userId, row.account_id))) return { error: [404, 'Account not found'] };
    // Headers and flags as the server has them now: a receipt answered here or in another client since the
    // last sync must not go out twice.
    let raw: Uint8Array;
    let flags: string[];
    try {
      ({ block: raw, flags } = await svc.mailbox.fetchHeadersAndFlags(refOf(row)));
    } catch (err) {
      log.warn({ err }, 'read receipt: message not read');
      return { error: [502, 'Could not read this message from the mail server.'] };
    }
    const h = headerMap(raw);
    const strip = (v: string | null | undefined) => String(v ?? '').replace(/[<>\s]/g, '');
    if (!h.size || (row.message_id && strip(h.get('message-id')) !== strip(row.message_id))) {
      return { error: [409, 'This message changed on the mail server. Refresh the folder and try again.'] };
    }
    const role = await svc.store.folderRole(row.account_id, row.folder);
    return {
      row,
      mode: mode === 'never' ? 'ask' : mode,
      h,
      assessment: assessReceipt(h, flags, role, row.is_bulk),
    };
  }

  api.route(byId['mailSend.getReadReceipt'], async (c) => {
    const id = c.req.param('id') ?? '';
    if (!UUID_RE.test(id)) return answer(c, 400, { error: 'Invalid message id' });
    let looked: Looked;
    try {
      looked = await lookUpReceipt(svcOf(c), c.get('userId'), id, true);
    } catch (err) {
      log.error({ err }, 'read receipt lookup failed');
      return answer(c, 500, { error: 'Failed to look up the read receipt request' });
    }
    if ('error' in looked) return answer(c, looked.error[0], { error: looked.error[1] });
    if (!('row' in looked)) return answer(c, 200, { status: 'none', mode: 'never' });
    const a = looked.assessment;
    return answer(c, 200, {
      status: a.status,
      mode: looked.mode,
      ...('reason' in a ? { reason: a.reason } : {}),
      ...(a.status === 'ok' || a.status === 'confirm' ? { address: a.address } : {}),
    });
  });

  api.route(
    byId['mailSend.answerReadReceipt'],
    async (c) => {
      const svc = svcOf(c);
      const userId = c.get('userId');
      const id = c.req.param('id') ?? '';
      if (!UUID_RE.test(id)) return answer(c, 400, { error: 'Invalid message id' });
      const body = (await readJson(c)) ?? {};
      const action = body.action;
      if (action !== 'send' && action !== 'ignore')
        return answer(c, 400, { error: 'action must be send or ignore' });
      // Before the lock and the $MDNSent flag: nothing is recorded for a receipt that cannot go out.
      const off = action === 'send' ? sendingOff(c) : null;
      if (off) return off;
      const lock = `receipt:${userId}:${id}`;
      if (!takeLock(svc, lock, 120_000)) {
        return answer(c, 409, { error: 'A read receipt for this message is already being handled.' });
      }
      try {
        const looked = await lookUpReceipt(svc, userId, id, false);
        if ('error' in looked) return answer(c, looked.error[0], { error: looked.error[1] });
        if (!('row' in looked)) return answer(c, 500, { error: 'Could not send the read receipt.' });
        const { row, assessment: a, h } = looked;
        if (a.status === 'done') return answer(c, 200, { status: 'done' });
        if (a.status === 'none' || a.status === 'blocked') {
          return answer(c, 409, {
            error: 'This message cannot be answered with a read receipt.',
            status: a.status,
          });
        }
        if (action === 'send' && a.status === 'confirm' && body.confirm !== true) {
          return answer(c, 409, {
            error: 'This request needs your confirmation.',
            status: 'confirm',
            reason: a.reason,
          });
        }
        // The answer is recorded on the server first: if that fails, nothing is sent.
        try {
          await svc.mailbox.addFlag(refOf(row), MDN_SENT);
        } catch (err) {
          log.warn({ err }, 'read receipt: $MDNSent not stored');
          return answer(c, 502, {
            error: 'Could not record the answer on the mail server, so nothing was sent.',
          });
        }
        if (action === 'ignore') return answer(c, 200, { status: 'ignored' });
        const account = await svc.store.account(userId, row.account_id);
        if (!account) return answer(c, 404, { error: 'Account not found' });
        const undo = () => svc.mailbox.removeFlag(refOf(row), MDN_SENT).catch(() => {});
        try {
          const send = await svc.smtp(account);
          const mdn = await buildMdn({
            fromName: account.sender_name || account.name,
            fromEmail: account.email_address,
            to: a.address,
            subject: row.subject,
            originalMessageId: h.get('message-id') ?? row.message_id,
            sentOn: h.get('date') ?? null,
          });
          await send(mdn.mail);
        } catch (err) {
          await undo();
          if (err instanceof SendError) return answer(c, err.status, { error: err.message });
          log.warn({ err }, 'read receipt not sent');
          return answer(c, 500, { error: 'Could not send the read receipt.' });
        }
        return answer(c, 200, { status: 'sent' });
      } finally {
        freeLock(svc, lock);
      }
    },
    RAW,
  );

  // ── Drafts ──

  api.route(
    byId['mailSend.replyDraftIndicators'],
    async (c) => {
      const svc = svcOf(c);
      const body = (await readJson(c)) ?? {};
      const ids = body.ids;
      // 0 to 100 UUID strings (an empty list answers no indicators); anything else is refused whole.
      if (
        !Array.isArray(ids) ||
        ids.length > 100 ||
        ids.some((i) => typeof i !== 'string' || !UUID_RE.test(i))
      ) {
        return answer(c, 400, { error: 'At most 100 message IDs required' });
      }
      // A falsy accountId means every account, as the old `accountId || null`.
      const accountId = body.accountId || undefined;
      if (accountId !== undefined && (typeof accountId !== 'string' || !UUID_RE.test(accountId))) {
        return answer(c, 400, { error: 'Could not check reply drafts' });
      }
      if (ids.length === 0) return answer(c, 200, { indicators: {} });
      try {
        const found = await svc.store.replyDrafts({
          userId: c.get('userId'),
          ids: ids.filter((i): i is string => typeof i === 'string'),
          ...(typeof accountId === 'string' ? { accountId } : {}),
          threaded: body.threaded === true || body.threaded === 'true',
        });
        const indicators: Record<string, unknown> = {};
        for (const [id, m] of found) {
          indicators[id] =
            'unknown' in m
              ? { unknown: true }
              : { exists: m.exists, ...(m.accountId ? { accountId: m.accountId } : {}) };
        }
        return answer(c, 200, { indicators });
      } catch (err) {
        log.error({ err }, 'reply draft indicators failed');
        return answer(c, 503, { error: 'Could not check reply drafts' });
      }
    },
    RAW,
  );

  /**
   * The priority and the read receipt request of a saved draft, from its headers on the mail server, so
   * the composer reopens it as it was. Nothing when the headers cannot be read: the draft still opens.
   */
  async function draftOptions(
    svc: SendServices,
    ref: Parameters<SendServices['mailbox']['fetchHeadersAndFlags']>[0],
  ): Promise<{ priority?: 'high' | 'normal' | 'low'; readReceipt?: boolean }> {
    let h: Map<string, string>;
    try {
      h = headerMap((await svc.mailbox.fetchHeadersAndFlags(ref)).block);
    } catch (err) {
      log.warn({ err }, 'reply draft headers not read');
      return {};
    }
    if (!h.size) return {};
    return { priority: draftPriority(h), readReceipt: Boolean(h.get('disposition-notification-to')?.trim()) };
  }

  api.route(byId['mailSend.getQuote'], async (c) => {
    const id = c.req.param('id') ?? '';
    if (!UUID_RE.test(id)) return answer(c, 400, { error: 'Invalid message ID' });
    try {
      return answer(c, 200, await quoteOf(svcOf(c), c.get('userId'), id));
    } catch (err) {
      return sendError(c, err);
    }
  });

  api.route(byId['mailSend.getReplyDraft'], async (c, { query }) => {
    const svc = svcOf(c);
    const userId = c.get('userId');
    const id = c.req.param('id') ?? '';
    if (!UUID_RE.test(id)) return answer(c, 400, { error: 'Invalid message ID' });
    const unavailable = () => answer(c, 503, { error: 'Could not check reply drafts' });
    if (query.accountId && !UUID_RE.test(query.accountId)) {
      return answer(c, 400, { error: 'Could not check reply drafts' });
    }
    const lookup = () =>
      svc.store.replyDrafts({
        userId,
        ids: [id],
        ...(query.accountId ? { accountId: query.accountId } : {}),
        threaded: query.threaded === 'true',
      });
    try {
      const match = (await lookup()).get(id);
      if (!match) return answer(c, 404, { error: 'Message not found' });
      if ('unknown' in match) return unavailable();
      if (!match.exists || !match.draft) return answer(c, 200, { draft: null });
      const draft = match.draft;
      // Its text is not here to give: the client starts a new reply, and the encrypted draft stays as it is.
      if (await isEncryptedDraft(svc.store, svc.mailbox, refOf(draft)))
        return answer(c, 200, { draft: null });
      const row = {
        id: draft.id,
        account_id: draft.account_id,
        folder: draft.folder,
        uid: draft.uid,
        uid_validity: draft.uid_validity,
        message_id: draft.message_id,
        subject: draft.subject,
        from_email: draft.from_email,
        to_addresses: draft.to_addresses,
        cc_addresses: draft.cc_addresses,
        bcc_addresses: draft.bcc_addresses,
        in_reply_to: draft.in_reply_to,
        thread_references: draft.thread_references,
        thread_id: draft.thread_id,
        has_attachments: draft.has_attachments,
        attachments_complete: true,
      };
      if (query.open !== 'true') return answer(c, 200, { draft: row });
      const body = await c.get('deps').engine.fetchBody(refOf(draft));
      // Re-read before answering: the draft must still be that message, replying to the chain.
      const again = (await lookup()).get(id);
      const still = again && 'draft' in again ? again.draft : undefined;
      if (
        !still ||
        still.id !== draft.id ||
        still.uid !== draft.uid ||
        still.folder !== draft.folder ||
        still.message_id !== draft.message_id ||
        still.uid_validity !== draft.uid_validity
      ) {
        return answer(c, 409, { error: 'This reply draft changed on the mail server. Try again.' });
      }
      const sign = imageSigner(c.get('deps').config.encryptionKey, userId);
      const proxied = (raw: string, width: number | null) => imageProxyPath(draft.id, raw, width, sign);
      const html = body.html
        ? proxyRemoteImages(
            sanitizeEmail(body.html, { preserveDraftSignature: true, onWarning: () => {} }),
            proxied,
          )
        : null;
      // The attachments too: compose forwards the draft's files from these parts (openSavedDraft.js).
      const attachments = body.attachments.map((a) => ({
        part: a.partId,
        filename: a.filename ?? '',
        type: a.contentType,
        size: a.size,
      }));
      return answer(c, 200, {
        draft: row,
        body: { html, text: body.text, attachments, ...(await draftOptions(svc, refOf(draft))) },
      });
    } catch (err) {
      log.warn({ err }, 'reply draft lookup failed');
      return unavailable();
    }
  });

  api.route(
    byId['mailSend.saveDraft'],
    async (c) => {
      const svc = svcOf(c);
      const userId = c.get('userId');
      const rate = c
        .get('deps')
        .mailAccounts.rateLimiter.consume(`draft:${userId}`, DRAFT_SAVES_PER_MINUTE, 60_000);
      if (rate.limited) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(rate.resetMs / 1000))));
        return answer(c, 429, {
          error: 'Too many draft saves in a short time. Try again in a minute.',
          code: 'rate_limited',
        });
      }
      const body = await readJson(c);
      if (body === null) return answer(c, 400, { error: 'Invalid JSON body' });
      const widened = Array.isArray(body.uploadedAttachments) && body.uploadedAttachments.length > 0;
      const files = await expand(c, body, 'contentBase64');
      if (!Array.isArray(files)) return files;
      try {
        // With uploads the draft follows the send's limits (100 files, 25 MB in all), not the 5 files and 15 MB.
        const input = validateDraftInput(body, widened ? { files: 100, bytes: MAX_ATTACHMENT_BYTES } : null);
        const { identity } = await resolveIdentity(svc, userId, input, { log });
        // A forward kept as a draft keeps the parts of the original, or the whole original for `part: 'rfc822'`
        // (read from the mail server, 25 MB with the files).
        const forwarded = input.forwardedAttachments.length
          ? await resolveForwarded(svc, userId, { ...input, forwardedMessages: [] })
          : { parts: [], messages: [] };
        const saved = await saveDraft(
          userId,
          await inlineComposeImages(svc.store, userId, input, log),
          identity,
          draftDeps(svc, pushOf(c), log),
          [...forwarded.parts, ...forwarded.messages],
        );
        const from = body.fromScheduled as { id?: unknown; editToken?: unknown } | undefined;
        let scheduledRemoved: boolean | undefined;
        if (
          from &&
          typeof from === 'object' &&
          typeof from.id === 'string' &&
          typeof from.editToken === 'string'
        ) {
          scheduledRemoved = svc.db
            ? await scheduled.removeEdited({ svc, db: svc.db, push: pushOf(c), log }, userId, {
                id: from.id,
                editToken: from.editToken,
              })
            : false;
        }
        return answer(c, 200, { ...saved, ...(scheduledRemoved !== undefined ? { scheduledRemoved } : {}) });
      } catch (err) {
        // The browser keeps the draft and tries again; without this line a refusal is invisible here.
        log.warn(
          { userId, status: err instanceof SendError ? err.status : 500, err: (err as Error)?.message },
          'draft save failed',
        );
        return sendError(c, err);
      }
    },
    RAW,
  );

  api.route(
    byId['mailSend.deleteDraft'],
    async (c) => {
      try {
        const out = await deleteDraft(
          c.get('userId'),
          {
            uid: c.req.param('uid'),
            accountId: c.req.query('accountId'),
            folder: c.req.query('folder'),
            encrypted: c.req.query('encrypted') === '1',
          },
          draftDeps(svcOf(c), pushOf(c), log),
        );
        return answer(c, 200, out);
      } catch (err) {
        return sendError(c, err);
      }
    },
    {
      // The uid is checked first, as the old route did: a bad uid with no query is `Invalid uid`.
      onInvalid: (c) =>
        c.json(
          { error: singleUid(c.req.param('uid')) === null ? 'Invalid uid' : 'accountId and folder required' },
          400,
        ),
    },
  );

  // ── Scheduled ──

  /** Runs a scheduled handler with its context; 503 where there is no database (unit tests). */
  const withDb = async (c: C, fn: (ctx: scheduled.ScheduledContext) => Promise<scheduled.Answer>) => {
    const svc = svcOf(c);
    if (!svc.db) return answer(c, 503, { error: 'Scheduled sending is not available' });
    const a = await fn({ svc, db: svc.db, push: pushOf(c), log });
    if (a.headers) for (const [k, v] of Object.entries(a.headers)) c.header(k, v);
    if (a.status === 204) return c.body(null, 204);
    return answer(c, a.status, a.body);
  };
  const param = (c: C) => c.req.param('id') ?? '';
  /** `expand` for a scheduled send, in the shape of a scheduled answer. */
  const scheduledUploads = async (
    c: C,
    body: Record<string, unknown>,
  ): Promise<scheduled.Answer | string[]> => {
    try {
      return await expandUploads(api.deps.db, c.get('userId'), body, 'content', new Date(svcOf(c).now()));
    } catch (err) {
      if (err instanceof UploadsError) return { status: err.status, body: { error: err.message } };
      throw err;
    }
  };
  const bodyOf = async (c: C) => (await readJson(c)) ?? {};

  api.route(
    byId['mailSend.createScheduled'],
    async (c) => {
      const off = sendingOff(c);
      if (off) return off;
      const body = await readJson(c);
      if (body === null) return answer(c, 400, { error: 'Invalid JSON body' });
      return withDb(c, async (ctx) => {
        // The spec's first check, before anything is looked up.
        const missing = missingSendFields(body);
        if (missing) return { status: 400, body: { error: missing } };
        const named = uploadIds(body);
        const uploads = await scheduledUploads(c, body);
        if (!Array.isArray(uploads)) {
          // Gone because this very message was sent since: its retry gets the answer it missed.
          const before =
            uploads.status === 404
              ? await scheduled.replayScheduled(ctx, c.get('userId'), body, named, async (ids) =>
                  Array.isArray(await scheduledUploads(c, Object.assign(body, { uploadedAttachments: ids }))),
                )
              : null;
          return before ?? uploads;
        }
        return scheduled.createScheduled(ctx, c.get('userId'), body, uploads);
      });
    },
    RAW,
  );

  api.route(byId['mailSend.listScheduled'], (c) =>
    withDb(c, (ctx) => scheduled.listScheduled(ctx, c.get('userId'))),
  );

  api.route(
    byId['mailSend.countScheduled'],
    (c) => withDb(c, (ctx) => scheduled.countScheduled(ctx, c.get('userId'), c.req.query('accountId') ?? '')),
    { onInvalid: (c) => c.json({ error: 'Account not found' }, 404) },
  );

  api.route(byId['mailSend.getScheduled'], (c) =>
    withDb(c, (ctx) => scheduled.getScheduled(ctx, c.get('userId'), param(c))),
  );

  api.route(byId['mailSend.getScheduledAttachment'], async (c) => {
    const svc = svcOf(c);
    // A malformed id is 404 before the index is read (the old `validId` middleware).
    if (!UUID_RE.test(param(c))) return answer(c, 404, { error: 'Scheduled message not found' });
    if (!svc.db) return answer(c, 503, { error: 'Scheduled sending is not available' });
    const a = await scheduled.getScheduledAttachment(
      { svc, db: svc.db, push: pushOf(c), log },
      c.get('userId'),
      param(c),
      c.req.param('index') ?? '',
    );
    if ('bytes' in a) {
      return c.body(new Uint8Array(a.bytes), 200, {
        'Content-Type': downloadType(a.contentType, c.req.header('accept')),
        'Content-Disposition': attachmentDisposition(a.filename),
        ...attachmentSafetyHeaders,
        'Cache-Control': 'no-store',
      });
    }
    return answer(c, a.status, a.body);
  });

  /** The scheduled actions that make a message go out now (refused while sending is off). */
  const SENDS = new Set<string>([
    'mailSend.sendScheduledNow',
    'mailSend.resumeScheduled',
    'mailSend.sendScheduledAnyway',
  ]);
  const scheduledAction = <K extends keyof typeof byId>(
    id: K,
    fn: (
      ctx: scheduled.ScheduledContext,
      userId: string,
      sid: string,
      body: Record<string, unknown>,
      uploads: string[],
    ) => Promise<scheduled.Answer>,
  ) =>
    api.route(
      byId[id],
      async (c: C) => {
        // A malformed id is 404 before anything else (the old `validId` middleware).
        if (!UUID_RE.test(param(c))) return answer(c, 404, { error: 'Scheduled message not found' });
        const off = SENDS.has(id) ? sendingOff(c) : null;
        if (off) return off;
        const body = await bodyOf(c);
        return withDb(c, async (ctx) => {
          const uploads = id === 'mailSend.updateScheduled' ? await scheduledUploads(c, body) : [];
          if (!Array.isArray(uploads)) return uploads;
          return fn(ctx, c.get('userId'), param(c), body, uploads);
        });
      },
      RAW,
    );

  scheduledAction('mailSend.holdScheduled', scheduled.holdScheduled);
  scheduledAction('mailSend.releaseScheduled', scheduled.releaseScheduled);
  scheduledAction('mailSend.updateScheduled', scheduled.updateScheduled);
  scheduledAction('mailSend.rescheduleScheduled', scheduled.rescheduleScheduled);
  scheduledAction('mailSend.sendScheduledNow', scheduled.sendScheduledNow);
  scheduledAction('mailSend.undoScheduledSendNow', scheduled.undoScheduledSendNow);
  scheduledAction('mailSend.resumeScheduled', scheduled.resumeScheduled);
  scheduledAction('mailSend.sendScheduledAnyway', scheduled.sendScheduledAnyway);
  scheduledAction('mailSend.markScheduledSent', (ctx, u, id) => scheduled.markScheduledSent(ctx, u, id));
  scheduledAction('mailSend.cancelScheduled', (ctx, u, id) => scheduled.cancelScheduled(ctx, u, id));
  scheduledAction('mailSend.restoreScheduled', (ctx, u, id) => scheduled.restoreScheduled(ctx, u, id));
  api.route(byId['mailSend.deleteScheduled'], (c) =>
    withDb(c, (ctx) => scheduled.deleteScheduled(ctx, c.get('userId'), param(c))),
  );

  // ── Signature images ──

  const uploads = new Map<string, number[]>();
  const UPLOADS_PER_MINUTE = 30;

  api.route(
    byId['mailSend.uploadSignatureImage'],
    async (c) => {
      const svc = svcOf(c);
      const userId = c.get('userId');
      const now = svc.now();
      const recent = (uploads.get(userId) ?? []).filter((t) => t > now - 60_000);
      if (recent.length >= UPLOADS_PER_MINUTE) {
        c.header(
          'Retry-After',
          String(Math.max(1, Math.ceil(((recent[0] as number) + 60_000 - now) / 1000))),
        );
        return answer(c, 429, { error: 'Too many uploads. Try again in a minute.' });
      }
      recent.push(now);
      uploads.set(userId, recent);
      const bytes = Buffer.from(await c.req.arrayBuffer());
      // An empty body is no image: the old raw parser left no buffer, and the answer was the 415.
      if (!bytes.length) return answer(c, 415, { error: 'Use a PNG, JPEG, GIF or WebP image' });
      if (bytes.length > MAX_UPLOAD_BYTES) return answer(c, 413, { error: 'The image may be at most 5 MB' });
      const type = sniffImage(bytes);
      if (!type) return answer(c, 415, { error: 'Use a PNG, JPEG, GIF or WebP image' });
      const size = imageSize(bytes, type);
      if (!size?.width || !size.height) return answer(c, 400, { error: 'The image could not be read' });
      const data = stripMetadata(bytes, type);
      if (data.length > MAX_STORED_BYTES) {
        return answer(c, 413, { error: 'The image is still over 1 MB once scaled down; use a smaller one' });
      }
      const stored = await svc.store.addSignatureImage(userId, { contentType: type, data, ...size });
      if (stored === 'quota') {
        return answer(c, 409, {
          error: 'You can keep at most 50 signature images (20 MB). Remove some from your signatures first.',
          code: 'signature_image_quota',
        });
      }
      return answer(c, 201, { id: stored.id, url: `/api/signature-images/${stored.id}`, ...size });
    },
    RAW,
  );

  api.route(byId['mailSend.getSignatureImage'], async (c) => {
    const id = param(c);
    const [img] = UUID_RE.test(id) ? await svcOf(c).store.signatureImages(c.get('userId'), [id]) : [];
    if (!img) return c.body(null, 404);
    return c.body(new Uint8Array(img.data), 200, {
      'Content-Type': img.contentType,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
  });
}

/** `X-Priority` (1-2 high, 4-5 low), else `Importance`, as nodemailer writes them on a send or a draft. */
function draftPriority(h: Map<string, string>): 'high' | 'normal' | 'low' {
  const x = /^\s*([1-5])/.exec(h.get('x-priority') ?? '');
  if (x) {
    const n = Number(x[1]);
    return n <= 2 ? 'high' : n >= 4 ? 'low' : 'normal';
  }
  const importance = (h.get('importance') ?? '').trim().toLowerCase();
  return importance === 'high' ? 'high' : importance === 'low' ? 'low' : 'normal';
}
