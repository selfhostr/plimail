// The forward callback of inbox rules (specs/api/mail-send.md, "Rule forwards"). The engine
// (`packages/imap/src/rules`) decides when a message is forwarded and keeps the (rule, message) ledger;
// this side loads the message, refuses a loop, builds the forward and sends it through the account's
// SMTP connector (so `SMTP_DISABLED`, the admin connection policy and the 421 retry apply as for any send).
import { createHmac } from 'node:crypto';
import { type Database, deriveKey, type Logger } from '@plimail/core';
import type { RuleForwardResult } from '@plimail/imap';
import { boundHeaderBlock, parseMessage, sanitizeEmail, withoutDarkScheme } from '@plimail/mime';
import {
  assertSmtpEnabled,
  headerSafe,
  MAX_ATTACHMENT_BYTES,
  mayHaveBeenDelivered,
  newMessageId,
  type OutgoingAttachment,
} from '@plimail/smtp';
import { sql } from 'kysely';
import type { SendMailbox } from './engineMailbox.ts';
import { composeHtmlToText } from './html.ts';
import { MAILER, refOf, type SmtpConnector } from './sending.ts';
import type { SendStore } from './store.ts';

export const LOOP_HEADER = 'X-Plimail-Loop';
/** A forward carries its own token and the newest nine it received. */
export const MAX_LOOP_TOKENS = 10;

/** Forwards one rule may send per hour, counted in memory per process (a restart resets the count). */
export const MAX_FORWARDS_PER_RULE_PER_HOUR = 30;
const HOUR_MS = 3_600_000;

/** Sliding one-hour window of send times per rule; refuses (without recording) once the cap is reached. */
export function createForwardLimiter(max = MAX_FORWARDS_PER_RULE_PER_HOUR, now: () => number = Date.now) {
  const sent = new Map<string, number[]>();
  return {
    take(ruleId: string): boolean {
      const t = now();
      const recent = (sent.get(ruleId) ?? []).filter((at) => t - at < HOUR_MS);
      if (recent.length >= max) {
        sent.set(ruleId, recent);
        return false;
      }
      recent.push(t);
      sent.set(ruleId, recent);
      if (sent.size > 10_000)
        for (const [k, v] of sent) if (v.every((at) => t - at >= HOUR_MS)) sent.delete(k);
      return true;
    },
    /** Gives back a slot taken for a forward that was not sent. */
    release(ruleId: string): void {
      sent.get(ruleId)?.pop();
    },
  };
}

/** What the engine passes (`createMailEngine({ ruleForwarder })`). Throws when nothing was sent. */
export type RuleForwarder = (req: {
  accountId: string;
  ruleId: string;
  messageRowId: string;
  recipient: string;
}) => Promise<RuleForwardResult>;

export type RuleForwarderDeps = {
  store: Pick<SendStore, 'account' | 'message'>;
  /** The user who owns the account: a rule forward has no session, the rule belongs to the account. */
  ownerOf(accountId: string): Promise<string | null>;
  mailbox: Pick<SendMailbox, 'fetchRaw' | 'fetchPart'>;
  smtp: SmtpConnector;
  /** The instance ENCRYPTION_KEY (loop tokens). */
  key: string;
  log?: Pick<Logger, 'info' | 'warn'>;
  /** Per-rule hourly cap; defaults to {@link MAX_FORWARDS_PER_RULE_PER_HOUR}. Tests inject their own. */
  limiter?: ReturnType<typeof createForwardLimiter>;
};

/** `owner` of an account, straight from `email_accounts`. */
export function pgAccountOwner(db: Database): RuleForwarderDeps['ownerOf'] {
  return async (accountId) => {
    if (!/^[0-9a-f-]{36}$/i.test(accountId)) return null;
    const { rows } = await sql<{ user_id: string }>`
      SELECT user_id FROM email_accounts WHERE id = ${accountId}`.execute(db);
    return rows[0]?.user_id ?? null;
  };
}

const escapeHtml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/**
 * The mailbox's token: an HMAC of its address under a key derived from ENCRYPTION_KEY. A sender knows the
 * address but not the key, so cannot make a mailbox's rules skip its mail. Same derivation as the old
 * backend, so both recognise each other's tokens while they share a mailbox.
 */
export function loopToken(key: string, accountEmail: string): string {
  return createHmac('sha256', deriveKey(key, 'rule-forward-loop'))
    .update(accountEmail.trim().toLowerCase())
    .digest('hex')
    .slice(0, 16);
}

/** The header block of a whole message, unfolded, each field at a size a reader can afford. */
function headOf(raw: Uint8Array): string {
  const text = Buffer.from(boundHeaderBlock(raw)).toString('latin1');
  const end = text.search(/\r?\n\r?\n/);
  return (end < 0 ? text : text.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ');
}

/** The well-formed tokens of the `X-Plimail-Loop` header(s) of a raw message. */
export function receivedLoopTokens(raw: Uint8Array): string[] {
  const head = headOf(raw);
  const tokens: string[] = [];
  for (const line of head.split(/\r?\n/)) {
    const m = /^x-plimail-loop:(.*)$/i.exec(line);
    if (m?.[1]) tokens.push(...(m[1].match(/\b[0-9a-f]{16}\b/g) ?? []));
  }
  return tokens;
}

/** True for a message that says a machine wrote it: `Auto-Submitted` other than `no` (RFC 3834), or `Precedence: bulk|list|junk`. */
export function isAutomated(raw: Uint8Array): boolean {
  const head = headOf(raw);
  for (const line of head.split(/\r?\n/)) {
    const auto = /^auto-submitted:(.*)$/i.exec(line);
    if (auto && (auto[1] ?? '').split(';')[0]?.trim().toLowerCase() !== 'no') return true;
    const prec = /^precedence:(.*)$/i.exec(line);
    if (prec && /^(bulk|list|junk)$/i.test((prec[1] ?? '').trim())) return true;
  }
  return false;
}

const addr = (a: { name: string; email: string }) => (a.name ? `${a.name} <${a.email}>` : a.email);

export function createRuleForwarder(deps: RuleForwarderDeps): RuleForwarder {
  const limiter = deps.limiter ?? createForwardLimiter();
  return async ({ accountId, ruleId, messageRowId, recipient }) => {
    // First: with sending off nothing is loaded, fetched or parsed.
    assertSmtpEnabled();
    const to = headerSafe(recipient);
    const at = to.lastIndexOf('@');
    if (!to || to !== recipient.trim() || at <= 0 || at === to.length - 1 || /[\s<>,;]/.test(to))
      throw new Error('forward recipient is not a plain address');

    const userId = await deps.ownerOf(accountId);
    const account = userId ? await deps.store.account(userId, accountId) : null;
    if (!userId || !account) throw new Error('forward account not found');
    const row = await deps.store.message(userId, messageRowId);
    if (!row || row.account_id !== accountId) throw new Error('forward source message not found');

    const ref = refOf(row);
    const raw = await deps.mailbox.fetchRaw(ref);
    if (!raw?.length) throw new Error('forward source message is empty');

    const own = loopToken(deps.key, account.email_address);
    const received = receivedLoopTokens(raw);
    if (received.includes(own)) {
      deps.log?.warn({ ruleId, messageRowId }, 'rule forward: loop detected, not forwarded');
      return 'loop';
    }

    if (isAutomated(raw)) {
      deps.log?.info({ ruleId, messageRowId }, 'rule forward: automated message, not forwarded');
      return 'automated';
    }

    const parsed = await parseMessage(raw);
    const h = parsed.headers;
    const html = parsed.html ? withoutDarkScheme(sanitizeEmail(parsed.html)) : null;
    const plain =
      parsed.text ?? (html ? composeHtmlToText(sanitizeEmail(html, { onWarning: () => {} })) : '');

    // Attachments: every listed part, within 25 MB together. An inline image the HTML refers to by cid keeps
    // its cid. A part that cannot be fetched stops the forward: a copy missing a file is a silent loss.
    const parts = [
      ...parsed.attachments,
      ...parsed.calendars
        .filter((c) => !parsed.attachments.some((a) => a.partId === c.partId))
        .map((c) => ({
          partId: c.partId,
          filename: 'invite.ics',
          contentType: 'text/calendar',
          size: c.content.length,
          contentId: null,
          disposition: 'attachment' as const,
        })),
    ];
    if (parts.reduce((n, p) => n + p.size, 0) > MAX_ATTACHMENT_BYTES)
      throw new Error('Total attachment size exceeds 25 MB');
    const attachments: OutgoingAttachment[] = [];
    for (const p of parts) {
      const got = p.partId ? await deps.mailbox.fetchPart(ref, p.partId) : null;
      if (!got) throw new Error('forward attachment unavailable');
      const shown = !!html && !!p.contentId && html.includes(`cid:${p.contentId}`);
      attachments.push({
        filename: headerSafe(p.filename ?? '') || 'attachment',
        content: Buffer.from(got.data),
        contentType: p.contentType || got.contentType || 'application/octet-stream',
        ...(shown && p.contentId ? { contentDisposition: 'inline' as const, cid: p.contentId } : {}),
      });
    }

    const date = h.date ? new Date(h.date).toUTCString() : '';
    const fields: Array<[string, string]> = [
      ['From', h.from.map(addr).join(', ')],
      ['Date', date],
      ['Subject', headerSafe(h.subject)],
      ['To', h.to.map(addr).join(', ')],
      ['Cc', h.cc.map(addr).join(', ')],
    ];
    const shownFields = fields.filter(([, v]) => v);
    const subject = headerSafe(h.subject);
    const banner = '---------- Forwarded message ----------';
    const mail = {
      messageId: newMessageId(account.email_address),
      xMailer: MAILER,
      from: { name: account.sender_name || account.name, address: account.email_address },
      to,
      subject: /^Fwd:/i.test(subject) ? subject : `Fwd: ${subject}`,
      headers: {
        'Auto-Submitted': 'auto-forwarded',
        [LOOP_HEADER]: [...received.slice(-(MAX_LOOP_TOKENS - 1)), own].join(', '),
      },
      text: `${[banner, ...shownFields.map(([k, v]) => `${k}: ${v}`)].join('\n')}\n\n${plain}`,
      ...(html
        ? {
            html: `<div>${banner}<br>${shownFields
              .map(([k, v]) => `<strong>${escapeHtml(k)}:</strong> ${escapeHtml(v)}<br>`)
              .join('')}</div><br>${html}`,
          }
        : {}),
      ...(attachments.length ? { attachments } : {}),
    };

    // The connector refuses with SMTP_DISABLED, the admin policy and a missing server before sending.
    if (!limiter.take(ruleId)) {
      deps.log?.warn({ ruleId, messageRowId }, 'rule forward: hourly cap reached, not forwarded');
      return 'capped';
    }
    let send: Awaited<ReturnType<typeof deps.smtp>>;
    try {
      send = await deps.smtp(account);
    } catch (err) {
      limiter.release(ruleId);
      throw err;
    }
    let info: Awaited<ReturnType<typeof send>>;
    try {
      info = await send(mail);
    } catch (err) {
      // The server had the whole message: it may be on its way. A second one is worse than none said to be sent.
      if (mayHaveBeenDelivered(err)) {
        deps.log?.warn({ ruleId, messageRowId }, 'rule forward: no answer from the server, perhaps sent');
        return 'maybe_sent';
      }
      limiter.release(ruleId);
      deps.log?.warn({ ruleId, messageRowId, code: (err as { code?: unknown }).code }, 'rule forward failed');
      throw err;
    }
    if (info.rejected?.length) {
      limiter.release(ruleId);
      throw new Error('forward recipient was refused by the server');
    }
    deps.log?.info({ ruleId, messageRowId }, 'rule forward sent');
    return 'sent';
  };
}
