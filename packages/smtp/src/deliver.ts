import type Mail from 'nodemailer/lib/mailer/index.js';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import type { BuiltMessage } from './compose.ts';
import { renderRaw } from './compose.ts';
import { DeliveryError, mayHaveBeenDelivered } from './errors.ts';
import { assertSmtpEnabled } from './guard.ts';
import type { HandledOriginal } from './input.ts';
import type { DraftPointer, Later, Log, OutgoingMailbox, SendBookkeeping, SentRowMeta } from './ports.ts';
import { defaultLater, silentLog } from './ports.ts';
import { ANSWER_TIMEOUT_MS, type SendOptions } from './transport.ts';

// What happens once a message is built: SMTP, then the bookkeeping that can no longer turn a delivered
// message into a failure (specs/api/mail-send.md, "After SMTP accepted the message").

export const SENT_APPEND_TIMEOUT_MS = 20_000;
const AUTO_SAVE_SYNC_MS = [3_000, 15_000];
const AUTO_SAVE_LOOKUP_MS = [3_000, 10_000, 20_000];
const AFTER_APPEND_SYNC_MS = 1_000;
const APPEND_FALLBACK_SYNC_MS = [8_000, 60_000];

/** The answer of a delivered send, as the frontend reads it. */
export type SendResult = {
  ok: true;
  sentCopySaved?: false;
  rejected?: string[];
  sentFolder?: string;
  messageId?: string;
};

/** A recipient refused at RCPT while the server took the message for the others. */
export type Refusal = { recipient: string; responseCode: number | null };

export type SmtpSend = (mail: Mail.Options, options?: SendOptions) => Promise<SMTPTransport.SentMessageInfo>;

export type Delivery = {
  userId: string;
  accountId: string;
  built: BuiltMessage;
  send: SmtpSend;
  /** The server stores the Sent copy itself (see serverAutoSavesSent): nothing is appended. */
  serverAutoSaves: boolean;
  sentMeta: SentRowMeta;
  draft?: DraftPointer | null;
  /** The original this message answers or forwards: marked once the message is accepted. */
  handled?: HandledOriginal;
  /** The uploads its files came from: freed once it is sent, never before. */
  uploads?: readonly string[];
};

export type DeliverDeps = {
  mailbox: OutgoingMailbox;
  bookkeeping: SendBookkeeping;
  later?: Later;
  log?: Log;
  appendTimeoutMs?: number;
  /** ANSWER_TIMEOUT_MS unless set (tests). */
  answerTimeoutMs?: number;
  /** Waits before each look into Sent for a message whose sending ended without an answer (tests). */
  sentLookupDelaysMs?: number[];
};

export type DeliverHooks = {
  /** The server has the whole message and only its answer is waited for, for minutes at times. */
  onAwaitingAnswer?: () => void;
  /** Awaited the moment SMTP accepted, before any bookkeeping (held and scheduled sends record it). */
  onAccepted?: (refusals: Refusal[]) => Promise<void> | void;
};

const isGmailSmtp = (host: string | null) => /^smtp\.(gmail|googlemail)\.com$/i.test(String(host ?? ''));

/**
 * Whether the server saves the Sent copy itself: every OAuth account, and a Gmail account sending
 * through Gmail's own SMTP with its own mailbox login. Anything ambiguous appends: a missing Sent copy
 * is worse than a duplicate. `googleImap` is the engine's provider profile for the IMAP side.
 */
export function serverAutoSavesSent(
  account: {
    oauth_provider: string | null;
    smtp_host: string | null;
    smtp_auth_user: string | null;
    auth_user: string | null;
  },
  googleImap: boolean,
): boolean {
  if (account.oauth_provider) return true;
  const smtpUser = (account.smtp_auth_user ?? '').trim().toLowerCase();
  const imapUser = (account.auth_user ?? '').trim().toLowerCase();
  return googleImap && isGmailSmtp(account.smtp_host) && (!smtpUser || smtpUser === imapUser);
}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function refusalsOf(info: SMTPTransport.SentMessageInfo): Refusal[] {
  const rejected: Array<string | { address: string }> = Array.isArray(info?.rejected) ? info.rejected : [];
  const errors =
    (info as { rejectedErrors?: Array<{ recipient?: string; responseCode?: number }> }).rejectedErrors ?? [];
  return rejected.map((r) => {
    const recipient = typeof r === 'string' ? r : r.address;
    const err = errors.find((e) => e.recipient === recipient);
    return { recipient, responseCode: err?.responseCode ?? null };
  });
}

/** Whether the server's own Sent copy of the message appears within the usual delays. Never throws. */
async function copyInSent(d: Delivery, deps: DeliverDeps, log: Log): Promise<boolean> {
  if (!d.serverAutoSaves) return false;
  try {
    const folder = await deps.bookkeeping.sentFolder(d.accountId);
    if (!folder) return false;
    for (const ms of deps.sentLookupDelaysMs ?? AUTO_SAVE_LOOKUP_MS) {
      await new Promise((r) => setTimeout(r, ms));
      if ((await deps.mailbox.findUidByMessageId(d.accountId, folder, d.built.messageId)) !== null)
        return true;
    }
  } catch (err) {
    log.warn({ err }, 'Sent lookup after a send without an answer failed');
  }
  return false;
}

/**
 * Sends over SMTP and records the message. Rejects only when SMTP did not accept it, with a
 * DeliveryError (its `cause` carries `smtpStage`). Once accepted, it always resolves.
 */
export async function deliverAndRecord(
  d: Delivery,
  deps: DeliverDeps,
  hooks: DeliverHooks = {},
): Promise<SendResult> {
  const log = deps.log ?? silentLog;
  const later = deps.later ?? defaultLater;
  let info: SMTPTransport.SentMessageInfo;
  try {
    // Whatever `send` is (a test double included): nothing goes out while sending is off.
    assertSmtpEnabled();
    // Before the message leaves: a copy for another account of this instance can be synced within seconds.
    await deps.bookkeeping
      .recordSeal?.(d.userId, d.built)
      .catch((err) => log.warn({ err }, 'seal not recorded'));
    info = await d.send(d.built.mail, {
      answerTimeoutMs: deps.answerTimeoutMs ?? ANSWER_TIMEOUT_MS,
      ...(hooks.onAwaitingAnswer ? { onBodySent: hooks.onAwaitingAnswer } : {}),
    });
  } catch (err) {
    // No answer came: a server that files the Sent copy itself tells by it whether the message left.
    if (!mayHaveBeenDelivered(err) || !(await copyInSent(d, deps, log))) throw new DeliveryError(err);
    log.info({ accountId: d.accountId }, 'smtp gave no answer, but the message is in Sent: it left');
    info = { rejected: [] } as unknown as SMTPTransport.SentMessageInfo;
  }
  const refusals = refusalsOf(info);
  const rejected = refusals.map((r) => r.recipient);
  if (rejected.length) {
    // Codes only: the server's text usually echoes the address.
    log.warn(
      { accountId: d.accountId, count: rejected.length, codes: refusals.map((r) => r.responseCode) },
      'smtp refused some recipients',
    );
  }
  if (hooks.onAccepted) {
    try {
      await hooks.onAccepted(refusals);
    } catch (err) {
      log.error({ err }, 'recording an accepted send failed');
    }
  }
  const base: SendResult = { ok: true, ...(rejected.length ? { rejected } : {}) };
  try {
    if (d.draft)
      await deps.bookkeeping
        .deleteSentDraft(d.userId, d.draft)
        .catch((err) => log.warn({ err }, 'sent draft not deleted'));
    await deps.bookkeeping
      .learnRecipients(d.userId, d.built.recipients ?? d.built.envelope.to, d.built.date)
      .catch((err) => log.warn({ err }, 'recipient learning failed'));
    const { handled } = d;
    if (handled && deps.bookkeeping.markHandled)
      await deps.bookkeeping
        .markHandled(d.userId, handled)
        .catch((err) => log.warn({ err }, 'original not marked as answered'));
    return { ...base, ...(await saveSentCopy(d, deps, later, log)) };
  } catch (err) {
    log.error({ err }, 'bookkeeping after a delivered send failed');
    return { ...base, sentCopySaved: false };
  }
}

async function saveSentCopy(
  d: Delivery,
  deps: DeliverDeps,
  later: Later,
  log: Log,
): Promise<Partial<SendResult>> {
  const { mailbox, bookkeeping } = deps;
  // The later looks keep these, not the message with its attachments.
  const { accountId } = d;
  const folder = await bookkeeping.sentFolder(accountId);
  if (!folder) return {};
  const found = { sentFolder: folder, messageId: d.built.messageId };
  const sync = (ms: number) =>
    later(ms, () =>
      mailbox.syncFolder(accountId, folder).catch((err) => log.warn({ err }, 'sent sync failed')),
    );

  if (d.serverAutoSaves) {
    for (const ms of AUTO_SAVE_SYNC_MS) sync(ms);
    lookUpAutoSaved(
      { accountId, messageId: d.built.messageId, sentMeta: d.sentMeta },
      deps,
      folder,
      log,
      later,
      0,
    );
    return found;
  }
  // Exactly once: APPEND is not idempotent, so it is never retried.
  try {
    const raw = await renderRaw(d.built.mail);
    const uid = await withTimeout(
      mailbox.append(d.accountId, folder, raw, ['\\Seen']),
      deps.appendTimeoutMs ?? SENT_APPEND_TIMEOUT_MS,
      'Sent APPEND timed out',
    );
    if (uid !== null) {
      await bookkeeping
        .writeSentRow(d.accountId, folder, uid, d.sentMeta)
        .catch((err) => log.warn({ err }, 'sent row not written'));
    }
    sync(AFTER_APPEND_SYNC_MS);
    return found;
  } catch (err) {
    log.warn({ err, accountId: d.accountId }, 'sent copy not saved');
    // The APPEND may still land late: look again later.
    for (const ms of APPEND_FALLBACK_SYNC_MS) sync(ms);
    return { ...found, sentCopySaved: false };
  }
}

/** The server stores the copy: write its row (Bcc included) once a search by Message-ID finds it. */
function lookUpAutoSaved(
  sent: { accountId: string; messageId: string; sentMeta: SentRowMeta },
  deps: DeliverDeps,
  folder: string,
  log: Log,
  later: Later,
  step: number,
): void {
  const ms = AUTO_SAVE_LOOKUP_MS[step];
  if (ms === undefined) return;
  later(ms, async () => {
    try {
      const uid = await deps.mailbox.findUidByMessageId(sent.accountId, folder, sent.messageId);
      if (uid !== null)
        return await deps.bookkeeping.writeSentRow(sent.accountId, folder, uid, sent.sentMeta);
    } catch (err) {
      log.warn({ err }, 'sent lookup failed');
    }
    lookUpAutoSaved(sent, deps, folder, log, later, step + 1);
  });
}

/** The Sent row of a built message. */
export function sentRowMeta(built: BuiltMessage, text: string, hasUploads: boolean): SentRowMeta {
  const m = built.mail;
  const from = m.from as { name: string; address: string };
  const list = (v: unknown) => (typeof v === 'string' && v ? v.split(', ') : []);
  return {
    messageId: built.messageId,
    subject: String(m.subject ?? ''),
    from,
    to: list(m.to),
    cc: list(m.cc),
    bcc: list(m.bcc),
    snippet: text.replace(/\s+/g, ' ').trim().slice(0, 200),
    date: built.date,
    inReplyTo: typeof m.inReplyTo === 'string' ? m.inReplyTo : null,
    references: typeof m.references === 'string' ? m.references : null,
    hasAttachments: hasUploads,
  };
}
