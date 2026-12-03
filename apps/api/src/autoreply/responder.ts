// Plimail's own out-of-office replies (specs/api/autoreply.md#when-plimail-replies), for accounts whose server
// cannot run the Sieve one. Once a minute, and soon after a `new_messages` event of the account, the INBOX rows
// synced since the last look are checked against the skip rules (autoreply/rules.ts) on the header block the
// mail server holds, and each sender gets at most one reply every `interval_days`: the reply log row is claimed
// in one statement before sending, so two API processes never both answer. Nothing is sent while SMTP_DISABLED
// or IMAP_READ_ONLY (the shadow run) is set, and mail that arrived meanwhile is never answered later.
import type { MessageRef } from '@plimail/contract';
import type { Database, EventBus, Logger } from '@plimail/core';
import { newMessageId, smtpDisabled } from '@plimail/smtp';
import { sql } from 'kysely';
import { imapReadOnly } from '../mail/snoozeWaker.ts';
import type { SendMailbox } from '../send/engineMailbox.ts';
import { composeHtmlToText } from '../send/html.ts';
import { MAILER, type SmtpConnector } from '../send/sending.ts';
import type { SendStore } from '../send/store.ts';
import {
  decide,
  inPeriod,
  isNoReplySender,
  parseHeaderBlock,
  replySubject,
  threadingHeaders,
} from './rules.ts';
import {
  type AutoreplyRow,
  activePlimailRows,
  aliasNames,
  claimReply,
  ownAddresses,
  pruneLog,
  releaseReply,
  repliedWithin,
  repliesLastHour,
  setCursor,
  setFloor,
} from './store.ts';

export const AUTOREPLY_TICK_MS = 60_000;
/** Replies one account may send in an hour, whatever the senders. */
export const MAX_REPLIES_PER_HOUR = 30;
/** Rows synced this long before the cursor are looked at again (a sync transaction that committed late). */
const LOOKBACK_MS = 10 * 60_000;
/** Mail dated older than this is not answered, even when it is synced now (a reset folder synced anew). */
const MAX_AGE_MS = 3 * 24 * 3600_000;
const BATCH = 200;
const SEEN_MAX = 20_000;

export type ResponderDeps = {
  db: Database;
  mailbox: Pick<SendMailbox, 'fetchHeadersAndFlags'>;
  store: Pick<SendStore, 'account'>;
  smtp: SmtpConnector;
  log: Pick<Logger, 'info' | 'warn' | 'debug' | 'error'>;
  /** `new_messages` events start a look at the account within `pokeDelayMs`. */
  bus?: EventBus;
  env?: NodeJS.ProcessEnv;
  intervalMs?: number;
  pokeDelayMs?: number;
  maxPerHour?: number;
  now?: () => Date;
};

export type ResponderReport = { sent: number; skipped: number; failed: number; off: boolean };

type Candidate = {
  id: string;
  folder: string;
  uid: string | number;
  message_id: string | null;
  from_email: string | null;
  subject: string | null;
  is_bulk: boolean | null;
  synced_at: Date | string;
  uid_validity: string | number | null;
};

const escapeHtml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** The HTML part of a reply written as plain text only: paragraphs and line breaks kept. */
export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

export class AutoreplyResponder {
  readonly #deps: ResponderDeps;
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<ResponderReport> | undefined;
  #again = false;
  #stopping = false;
  #unsubscribe: (() => void) | undefined;
  #poke: NodeJS.Timeout | undefined;
  /** Rows already decided in this process (the lookback reads them again). */
  readonly #seen = new Set<string>();

  constructor(deps: ResponderDeps) {
    this.#deps = deps;
  }

  start(): void {
    const every = this.#deps.intervalMs ?? AUTOREPLY_TICK_MS;
    this.#timer = setInterval(() => void this.run(), every);
    this.#timer.unref();
    this.#unsubscribe = this.#deps.bus?.subscribe((_userId, event) => {
      if (event.type !== 'new_messages' || (event as { folder?: string }).folder !== 'INBOX') return;
      if (this.#poke || this.#stopping) return;
      this.#poke = setTimeout(() => {
        this.#poke = undefined;
        void this.run();
      }, this.#deps.pokeDelayMs ?? 2_000);
      this.#poke.unref();
    });
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#timer) clearInterval(this.#timer);
    if (this.#poke) clearTimeout(this.#poke);
    this.#unsubscribe?.();
    await this.#running?.catch(() => {});
  }

  /** One look at every account, never two at once (a call during a run asks for one more after it). */
  run(): Promise<ResponderReport> {
    if (this.#running) {
      this.#again = true;
      return this.#running;
    }
    const go = async (): Promise<ResponderReport> => {
      let report: ResponderReport;
      do {
        this.#again = false;
        report = await this.tick().catch((err) => {
          this.#deps.log.error({ err }, 'autoreply: tick failed');
          return { sent: 0, skipped: 0, failed: 1, off: false };
        });
      } while (this.#again && !this.#stopping);
      return report;
    };
    this.#running = go().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  async tick(): Promise<ResponderReport> {
    const { db, log } = this.#deps;
    const env = this.#deps.env ?? process.env;
    const now = this.#deps.now?.() ?? new Date();
    const report: ResponderReport = { sent: 0, skipped: 0, failed: 0, off: false };
    const rows = await activePlimailRows(db);
    if (rows.length === 0) return report;
    if (smtpDisabled(env) || imapReadOnly(env)) {
      // sending is off: what arrives now is never answered, not even once sending is back
      for (const row of rows) await setFloor(db, row.accountId, now);
      report.off = true;
      return report;
    }
    for (const row of rows) {
      if (this.#stopping) break;
      try {
        await this.#account(row, now, report);
      } catch (err) {
        report.failed++;
        log.warn({ err, accountId: row.accountId }, 'autoreply: account look failed');
      }
    }
    await pruneLog(db).catch(() => {});
    return report;
  }

  async #account(row: AutoreplyRow, now: Date, report: ResponderReport): Promise<void> {
    const { db, log } = this.#deps;
    if (!inPeriod(row, now)) {
      // outside the period: mail that arrives now is not answered when the period starts
      await setFloor(db, row.accountId, now);
      return;
    }
    const enabledAt = row.enabledAt ?? now;
    const cursor = row.scanCursor ?? enabledAt;
    const since = new Date(Math.max(cursor.getTime() - LOOKBACK_MS, enabledAt.getTime()));
    const { rows: found } = await sql<Candidate>`
      SELECT m.id, m.folder, m.uid, m.message_id, m.from_email, m.subject, m.is_bulk, m.synced_at,
        f.uid_validity
      FROM messages m
      LEFT JOIN folders f ON f.account_id = m.account_id AND f.path = m.folder
      WHERE m.account_id = ${row.accountId} AND m.folder = 'INBOX' AND m.is_deleted = false
        AND m.synced_at > ${since} AND m.synced_at >= ${enabledAt}
        AND (m.date IS NULL OR m.date > ${new Date(now.getTime() - MAX_AGE_MS)})
      ORDER BY m.synced_at, m.id
      LIMIT ${BATCH}`.execute(db);
    if (found.length === 0) return;

    const own = await ownAddresses(db, row.accountId);
    let reached: Date | null = null;
    let account: Awaited<ReturnType<SendStore['account']>> | undefined;
    for (const m of found) {
      if (this.#stopping) break;
      const synced = new Date(m.synced_at);
      if (this.#seen.has(m.id)) {
        reached = synced;
        continue;
      }
      const from = (m.from_email ?? '').trim().toLowerCase();
      if (!from || own.includes(from) || isNoReplySender(from) || m.is_bulk === true) {
        this.#done(m.id);
        report.skipped++;
        reached = synced;
        continue;
      }
      if (await repliedWithin(db, row.accountId, from, row.intervalDays)) {
        this.#done(m.id);
        report.skipped++;
        reached = synced;
        continue;
      }
      if ((await repliesLastHour(db, row.accountId)) >= (this.#deps.maxPerHour ?? MAX_REPLIES_PER_HOUR)) {
        log.warn({ accountId: row.accountId }, 'autoreply: hourly cap reached, the rest waits');
        break;
      }
      const ref: MessageRef = {
        accountId: row.accountId,
        folder: m.folder,
        uid: Number(m.uid),
        messageId: m.message_id,
        ...(m.uid_validity !== null ? { uidValidity: Number(m.uid_validity) } : {}),
      };
      let headers: ReturnType<typeof parseHeaderBlock>;
      try {
        headers = parseHeaderBlock((await this.#deps.mailbox.fetchHeadersAndFlags(ref)).block);
      } catch (err) {
        // gone or unreachable: looked at again on the next tick (the cursor stays before it)
        log.warn({ err, accountId: row.accountId }, 'autoreply: headers not fetched');
        break;
      }
      const verdict = decide(headers, { ownAddresses: own });
      if (!verdict.reply) {
        log.debug({ accountId: row.accountId, reason: verdict.reason }, 'autoreply: no reply');
        this.#done(m.id);
        report.skipped++;
        reached = synced;
        continue;
      }
      account ??= await this.#deps.store.account(row.userId, row.accountId);
      if (!account) return;
      const claim = await claimReply(db, row.accountId, verdict.sender, row.intervalDays);
      this.#done(m.id);
      reached = synced;
      if (!claim.claimed) {
        report.skipped++;
        continue;
      }
      try {
        const aliases = await aliasNames(db, row.accountId);
        const fromAddress =
          verdict.recipient === account.email_address.trim().toLowerCase() || !aliases.has(verdict.recipient)
            ? account.email_address
            : verdict.recipient;
        const fromName = aliases.get(verdict.recipient) ?? (account.sender_name || account.name);
        const html = row.bodyHtml ?? textToHtml(row.bodyText);
        const send = await this.#deps.smtp(account);
        const info = await send({
          messageId: newMessageId(fromAddress),
          xMailer: MAILER,
          from: { name: fromName, address: fromAddress },
          to: verdict.sender,
          subject: replySubject(row, m.subject ?? undefined),
          headers: {
            'Auto-Submitted': 'auto-replied',
            'X-Auto-Response-Suppress': 'All',
            ...threadingHeaders(headers),
          },
          text: row.bodyHtml && !row.bodyText ? composeHtmlToText(row.bodyHtml) : row.bodyText,
          html,
        });
        if (info.rejected?.length) throw new Error('the server refused the recipient');
        report.sent++;
        log.info({ accountId: row.accountId }, 'autoreply: reply sent');
      } catch (err) {
        report.failed++;
        await releaseReply(db, row.accountId, verdict.sender, claim.previous).catch(() => {});
        log.warn(
          { accountId: row.accountId, code: (err as { code?: unknown }).code },
          'autoreply: reply not sent',
        );
      }
    }
    if (reached) await setCursor(db, row.accountId, reached);
  }

  #done(id: string): void {
    if (this.#seen.size >= SEEN_MAX) this.#seen.clear();
    this.#seen.add(id);
  }
}

export function startAutoreplyResponder(deps: ResponderDeps): AutoreplyResponder {
  const responder = new AutoreplyResponder(deps);
  responder.start();
  return responder;
}
