// Plimail's own out-of-office replies (specs/api/autoreply.md#when-plimail-replies), for accounts whose server
// cannot run the Sieve one. Once a minute, and soon after a `new_messages` event of the account, the INBOX rows
// synced since the last look are checked against the skip rules (autoreply/rules.ts) on the header block the
// mail server holds, and each sender gets at most one reply every `interval_days`: the reply log row is claimed
// in one statement before sending, so two API processes never both answer. Nothing is sent while SMTP_DISABLED
// or IMAP_READ_ONLY (the shadow run) is set, and mail that arrived meanwhile is never answered later.
import type { MessageRef } from '@plimail/contract';
import { type Database, type EventBus, FairSlots, type Logger } from '@plimail/core';
import { mayHaveBeenDelivered, newMessageId, smtpDisabled } from '@plimail/smtp';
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
/**
 * Arrival is the row's `date` (the server's INTERNALDATE, kept by MOVE and COPY), never `synced_at`, which
 * every upsert, resync and move sets anew. Mail must have arrived after the floor (less this clock skew)...
 */
export const ARRIVAL_SKEW_MS = 5 * 60_000;
/**
 * ...and have reached INBOX within this delay of its arrival: a row that shows up later is mail moved in from
 * another folder (Junk, Archive) or synced anew, never new mail.
 */
export const ARRIVAL_LAG_MS = 30 * 60_000;
/** How often the Sieve side is written again (pending) or tried again (auto mode after a failure). */
export const SIEVE_RETRY_MS = 15 * 60_000;

/**
 * The floor stored when mail must never be answered (sending off, outside the period): the scan subtracts the
 * skew from `enabled_at`, so it is added here and mail that arrived before `now` stays below the floor.
 */
const floorAt = (now: Date) => new Date(now.getTime() + ARRIVAL_SKEW_MS);
const BATCH = 200;
/** One look at one account: what is left of a burst waits for the next look, which starts where this one ended. */
const ACCOUNT_LOOK_MS = 60_000;
/** How long a tick waits for slow accounts. They go on by themselves, and are left alone until they are done. */
const TICK_WAIT_MS = 30_000;
/** Accounts looked at at once, one for each user. */
const LOOKS_AT_ONCE = 8;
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
  /** TICK_WAIT_MS unless set (tests). */
  tickWaitMs?: number;
  /** Writes the pending Sieve sides and retries Sieve in auto mode (service.ts maintainSieve). */
  sieveMaintenance?: () => Promise<void>;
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
  /** `synced_at` to the microsecond, where the next page starts. */
  synced_key: string;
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
  #dead = false;
  #lastSieve = 0;
  /** Accounts being looked at; one whose server is slow stays here over several ticks. */
  readonly #looks = new Map<string, Promise<void>>();
  /** The Sieve upkeep under way, one at a time. */
  #sieve: Promise<void> | undefined;
  readonly #slots = new FairSlots({ total: LOOKS_AT_ONCE, perOwner: 1 });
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

  /** Stops the timers and the event poke; a run in flight ends after its current message. Synchronous. */
  halt(): void {
    this.#stopping = true;
    if (this.#timer) clearInterval(this.#timer);
    if (this.#poke) clearTimeout(this.#poke);
    this.#poke = undefined;
    this.#unsubscribe?.();
  }

  /**
   * Halts, then waits for the run in flight at most `budgetMs`. After that the responder touches the database
   * no more (the pool is about to close): a send still in flight is not recorded as failed, its claim stays.
   */
  async stop(budgetMs = 3_000): Promise<boolean> {
    this.halt();
    const running =
      this.#running || this.#sieve || this.#looks.size > 0
        ? Promise.allSettled([this.#running, this.#sieve, ...this.#looks.values()])
        : undefined;
    if (!running) {
      this.#dead = true;
      return true;
    }
    let timer: NodeJS.Timeout | undefined;
    const done = await Promise.race([
      running.then(() => true),
      new Promise<false>((r) => {
        timer = setTimeout(() => r(false), budgetMs);
      }),
    ]);
    clearTimeout(timer);
    this.#dead = true;
    return done;
  }

  /** One look at every account, never two at once of the same one (a call during a run asks for one more after it). */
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
    if (this.#dead) return report;
    if (this.#deps.sieveMaintenance && now.getTime() - this.#lastSieve >= SIEVE_RETRY_MS) {
      this.#lastSieve = now.getTime();
      this.#sieve ??= this.#deps
        .sieveMaintenance()
        .catch((err) => log.warn({ err }, 'autoreply: Sieve upkeep failed'))
        .finally(() => {
          this.#sieve = undefined;
        });
      await this.#within(this.#sieve);
    }
    const rows = await activePlimailRows(db);
    if (rows.length === 0) return report;
    if (smtpDisabled(env) || imapReadOnly(env)) {
      // sending is off: what arrives now is never answered, not even once sending is back
      for (const row of rows) await setFloor(db, row.accountId, floorAt(now));
      report.off = true;
      return report;
    }
    for (const row of rows) {
      if (this.#stopping) break;
      if (this.#looks.has(row.accountId)) continue;
      const look = this.#slots
        .run(row.userId, async () => {
          if (!this.#stopping && !this.#dead) await this.#account(row, now, report);
        })
        .catch((err) => {
          report.failed++;
          log.warn({ err, accountId: row.accountId }, 'autoreply: account look failed');
        })
        .finally(() => this.#looks.delete(row.accountId));
      this.#looks.set(row.accountId, look);
    }
    await this.#within(Promise.all(this.#looks.values()));
    if (this.#looks.size > 0)
      log.warn({ accounts: this.#looks.size }, 'autoreply: accounts still busy, the others go on');
    if (this.#dead) return report;
    await pruneLog(db).catch(() => {});
    return report;
  }

  /** Waits for `work`, not for ever: one user's slow mail server must not stop the replies of the others. */
  async #within(work: Promise<unknown>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      work,
      new Promise<void>((r) => {
        timer = setTimeout(r, this.#deps.tickWaitMs ?? TICK_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
  }

  async #account(row: AutoreplyRow, now: Date, report: ResponderReport): Promise<void> {
    const { db, log } = this.#deps;
    if (!inPeriod(row, now)) {
      // outside the period: mail that arrives now is not answered when the period starts
      await setFloor(db, row.accountId, floorAt(now));
      return;
    }
    const enabledAt = row.enabledAt ?? now;
    const cursor = row.scanCursor ?? enabledAt;
    const since = new Date(Math.max(cursor.getTime() - LOOKBACK_MS, enabledAt.getTime()));
    const floor = new Date(Math.max(enabledAt.getTime() - ARRIVAL_SKEW_MS, now.getTime() - MAX_AGE_MS));
    const page = async (after: Candidate | undefined) =>
      (
        await sql<Candidate>`
      SELECT m.id, m.folder, m.uid, m.message_id, m.from_email, m.subject, m.is_bulk, m.synced_at,
        m.synced_at::text AS synced_key, f.uid_validity
      FROM messages m
      LEFT JOIN folders f ON f.account_id = m.account_id AND f.path = m.folder
      WHERE m.account_id = ${row.accountId} AND m.folder = 'INBOX' AND m.is_deleted = false
        AND m.synced_at > ${since}
        AND m.date IS NOT NULL
        AND m.date >= ${floor}
        AND m.synced_at <= m.date + make_interval(secs => ${ARRIVAL_LAG_MS / 1000})
        ${after ? sql`AND (m.synced_at, m.id) > (${after.synced_key}::timestamptz, ${after.id}::uuid)` : sql``}
      ORDER BY m.synced_at, m.id
      LIMIT ${BATCH}`.execute(db)
      ).rows;
    let found = await page(undefined);
    await this.#countLate(row.accountId, since, floor);
    if (found.length === 0) return;

    const own = await ownAddresses(db, row.accountId);
    let reached: Date | null = null;
    let account: Awaited<ReturnType<SendStore['account']>> | undefined;
    const until = Date.now() + ACCOUNT_LOOK_MS;
    for (let i = 0; ; i++) {
      if (i === found.length) {
        // A burst fills the ten minutes looked at again: page after page, or the mail behind it is never reached.
        if (found.length < BATCH) break;
        found = await page(found.at(-1));
        i = 0;
      }
      const m = found[i];
      if (!m || this.#stopping || this.#dead || Date.now() > until) break;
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
      if (this.#stopping) break;
      const claim = await claimReply(
        db,
        row.accountId,
        [verdict.sender, verdict.from],
        row.intervalDays,
        this.#deps.maxPerHour ?? MAX_REPLIES_PER_HOUR,
      );
      if (!claim.claimed && claim.why === 'stopped') return; // turned off or moved to Sieve meanwhile
      if (!claim.claimed && claim.why === 'capped') {
        log.warn({ accountId: row.accountId }, 'autoreply: hourly cap reached, the rest waits');
        break;
      }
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
        // The server had the whole reply and did not answer: perhaps sent. The sender's turn is used, or the next mail
        // would bring them a second one.
        if (mayHaveBeenDelivered(err)) {
          report.sent++;
          log.warn({ accountId: row.accountId }, 'autoreply: no answer from the server, reply perhaps sent');
          continue;
        }
        report.failed++;
        if (!this.#dead) await releaseReply(db, row.accountId, claim.previous).catch(() => {});
        log.warn(
          { accountId: row.accountId, code: (err as { code?: unknown }).code },
          'autoreply: reply not sent',
        );
      }
    }
    if (reached && !this.#dead) await setCursor(db, row.accountId, reached);
  }

  /**
   * Mail that arrived in the period but reached INBOX more than ARRIVAL_LAG_MS later gets no reply (moved in, or
   * synced late): counted and logged once per message, so a sync that runs late shows up in the logs.
   */
  async #countLate(accountId: string, since: Date, floor: Date): Promise<void> {
    const { rows } = await sql<{ id: string }>`
      SELECT m.id FROM messages m
      WHERE m.account_id = ${accountId} AND m.folder = 'INBOX' AND m.is_deleted = false
        AND m.synced_at > ${since} AND m.date IS NOT NULL AND m.date >= ${floor}
        AND m.synced_at > m.date + make_interval(secs => ${ARRIVAL_LAG_MS / 1000})
      LIMIT ${BATCH}`.execute(this.#deps.db);
    const fresh = rows.filter((r) => !this.#late.has(r.id));
    if (fresh.length === 0) return;
    if (this.#late.size >= SEEN_MAX) this.#late.clear();
    for (const r of fresh) this.#late.add(r.id);
    this.lateCount += fresh.length;
    this.#deps.log.warn(
      { accountId, count: fresh.length, total: this.lateCount },
      'autoreply: mail reached INBOX more than 30 minutes after it arrived, not answered',
    );
  }

  /** Messages skipped as too late since start (logged with each warning). */
  lateCount = 0;
  readonly #late = new Set<string>();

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
