import { randomUUID } from 'node:crypto';
import type { DB } from '@plimail/core';
import { type Kysely, type Selectable, sql } from 'kysely';
import type { OutgoingAttachment } from '../compose.ts';
import { renderRaw } from '../compose.ts';
import { type DeliverDeps, type Delivery, deliverAndRecord, withTimeout } from '../deliver.ts';
import { isSmtpDisabledError, smtpDisabled } from '../guard.ts';
import { type SendInput, validateSendInput } from '../input.ts';
import type { Log } from '../ports.ts';
import { silentLog } from '../ports.ts';
import {
  afterFailure,
  CLAIM_CAP_MS,
  classify,
  HEARTBEAT_MS,
  LATE_MS,
  LEASE_MS,
  lateness,
  MAX_ATTEMPTS,
  MAX_TICK_MS,
  nextTickDelay,
  type Outcome,
  type PushPayload,
  pushFor,
  RETRY_CODES,
  recoveryAction,
  ScheduledFailure,
} from './rules.ts';
import { aad, DecryptFailed, open, type ScheduledPayload, type ScheduledSummary, seal } from './sealed.ts';
import { readAttachments } from './store.ts';

// The scheduled sender (specs/api/mail-send.md, "The scheduled sender"). At most once, never silently
// zero: a claim is a row in `sending` with this process's claim_token, and every later write names
// the token, so a claim taken over by recovery can change nothing. smtp_started_at is written before
// SMTP, smtp_accepted_at the moment SMTP accepted: recovery reads them to tell "send again", "may have
// gone out" (uncertain, for the user) and "only the bookkeeping is left".
// With sending switched off (SMTP_DISABLED) the sender holds still: it claims nothing and recovers
// nothing, so no message is sent, failed or marked uncertain until the switch is turned back on.

const SENT_PURGE = '7 days';
const SENT_LOOKUP_DELAYS_MS = [3_000, 10_000, 20_000];
const LOOKUP_TIMEOUT_MS = 20_000;
const APPEND_TIMEOUT_MS = 20_000;
const QUIESCE_MS = 150_000;
const MAX_RECOVERING = 5;
/** How long stop() waits for the notifications still going out, once the sends are done. */
const PUSH_STOP_MS = 5_000;
/** Sends at once, one for each user (claimOne): a slow server holds the place of its own user only. */
const MAX_IN_FLIGHT = 6;
/**
 * Sends that only wait for their server's last answer, minutes at times, beside those: they give their place back, so
 * a few slow servers do not hold everybody's messages. Each keeps its message in memory: past this many they count.
 */
const MAX_AWAITING = 24;

type Row = Selectable<DB['scheduled_messages']>;
type Claimed = Row & { late: boolean; lateReason: string | null; overdue: boolean };

/** What the sender hands to apps/api to build and deliver one attempt. */
export type ScheduledJob = {
  id: string;
  userId: string;
  accountId: string;
  input: SendInput;
  payload: ScheduledPayload;
  /** Stored at schedule time: the sender never fetches forwarded content again. */
  attachments: OutgoingAttachment[];
  messageId: string;
  /** The Date of the message: this attempt's start, or smtp_started_at when recovery rebuilds it. */
  date: Date;
};

export interface ScheduledMailer {
  /**
   * Resolves the identity (From read now, `ScheduledFailure('alias_missing')` for an alias gone),
   * the transport and the Sent rules, and builds the message. Throws for anything before SMTP.
   */
  prepare(job: ScheduledJob): Promise<Delivery>;
}

export type SenderDeps = DeliverDeps & {
  db: Kysely<DB>;
  /** The instance ENCRYPTION_KEY. */
  key: string;
  mailer: ScheduledMailer;
  /** `scheduled_changed` to the user's tabs. */
  changed(userId: string, id: string, status: string): void;
  push(userId: string, payload: PushPayload): Promise<unknown>;
  log?: Log;
  maxInFlight?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Sending switched off: `smtpDisabled()` (SMTP_DISABLED) by default. */
  sendingOff?: () => boolean;
};

const interval = (ms: number) => sql`${`${Math.round(ms)} milliseconds`}::interval`;

export class ScheduledSender {
  private readonly d: SenderDeps;
  private readonly log: Log;
  private readonly maxInFlight: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly sendingOff: () => boolean;
  /** Logged once each time sending goes off. */
  private holding = false;
  /** Timers armed (start). */
  private running = false;
  /** Set by stop(): no new claim, whoever calls tick(). */
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private tickAgain = false;
  private startedAt: Date | null = null;
  /** claim token -> the send or recovery in flight */
  private readonly inFlight = new Map<string, Promise<unknown>>();
  /** claim tokens of the sends in flight that only wait for the last answer of their server */
  private readonly awaiting = new Set<string>();
  private readonly recovering = new Map<string, Promise<unknown>>();
  /** user -> their notifications going out, one after the other. */
  private readonly pushes = new Map<string, Promise<void>>();
  /** claim token -> when it was claimed, for the heartbeat */
  private readonly leases = new Map<string, { id: string; at: number }>();

  constructor(deps: SenderDeps) {
    this.d = deps;
    this.log = deps.log ?? silentLog;
    this.maxInFlight = deps.maxInFlight ?? MAX_IN_FLIGHT;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.sendingOff = deps.sendingOff ?? (() => smtpDisabled());
  }

  /** Places taken: see MAX_AWAITING. */
  private busy(): number {
    return this.inFlight.size - Math.min(this.awaiting.size, MAX_AWAITING);
  }

  /** Starts ticking. The first tick recovers what a previous process left behind before it claims. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopped = false;
    this.startedAt = null;
    this.heartbeatTimer = setInterval(() => void this.heartbeat(), HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
    this.arm(0);
  }

  /** Stops claiming at once and waits for sends in flight, at most `timeoutMs`; later ones are left to recovery. */
  async stop(timeoutMs = QUIESCE_MS): Promise<void> {
    this.running = false;
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    let t: NodeJS.Timeout | undefined;
    await Promise.race([
      (async () => {
        await this.ticking;
        await this.idle();
        let late: NodeJS.Timeout | undefined;
        await Promise.race([
          Promise.all(this.pushes.values()),
          new Promise<void>((r) => {
            late = setTimeout(r, PUSH_STOP_MS);
          }),
        ]);
        clearTimeout(late);
      })(),
      new Promise<void>((r) => {
        t = setTimeout(r, timeoutMs);
      }),
    ]);
    clearTimeout(t);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  /** A route made something due: look now. */
  nudge(): void {
    if (this.running) this.arm(0);
  }

  async idle(): Promise<void> {
    while (this.inFlight.size || this.recovering.size) {
      await Promise.allSettled([...this.inFlight.values(), ...this.recovering.values()]);
    }
  }

  private arm(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, ms);
    this.timer.unref?.();
  }

  /** One pass; concurrent calls fold into one more pass. Exposed for tests. */
  tick(): Promise<void> {
    if (this.ticking) {
      this.tickAgain = true;
      return this.ticking;
    }
    this.ticking = this.runTick()
      .catch((err) => {
        this.log.error({ err }, 'scheduled send tick failed');
        return MAX_TICK_MS;
      })
      .then((delay) => {
        this.ticking = null;
        if (!this.running) return;
        const again = this.tickAgain;
        this.tickAgain = false;
        this.arm(again ? 0 : delay);
      });
    return this.ticking;
  }

  private async runTick(): Promise<number> {
    const own = [...this.leases.keys()];
    const state = (
      await sql<{ now: Date; next_due: Date | null; stale: boolean; lapsed: boolean; purgeable: boolean }>`
        SELECT now() AS now,
          (SELECT min(due_at) FROM scheduled_messages WHERE status = 'scheduled') AS next_due,
          EXISTS (SELECT 1 FROM scheduled_messages WHERE status = 'sending'
                    AND (claimed_at IS NULL OR claimed_at < now() - ${interval(LEASE_MS)})
                    AND (claim_token IS NULL OR NOT claim_token = ANY(${own}::uuid[]))) AS stale,
          EXISTS (SELECT 1 FROM scheduled_messages WHERE status = 'editing' AND edit_lease_until < now()) AS lapsed,
          EXISTS (SELECT 1 FROM scheduled_messages WHERE purge_after < now()) AS purgeable`.execute(this.d.db)
    ).rows[0];
    if (!state) return MAX_TICK_MS;
    this.startedAt ??= new Date(state.now);
    const now = new Date(state.now).getTime();
    let nextDue = state.next_due ? new Date(state.next_due).getTime() : null;
    if (this.sendingOff()) {
      // Neither claims nor recovery: both can end in SMTP, or in `failed` / `uncertain`.
      if (!this.holding) this.log.warn({}, 'scheduled sending is on hold: SMTP_DISABLED');
      this.holding = true;
      if (state.lapsed) await this.releaseLapsedEdits();
      if (state.purgeable) await this.purge();
      return MAX_TICK_MS;
    }
    if (this.holding) this.log.info({}, 'scheduled sending resumed');
    this.holding = false;
    if (state.stale && (await this.recoverStale())) nextDue = now;
    if (state.lapsed && (await this.releaseLapsedEdits())) nextDue = now;
    if (state.purgeable) await this.purge();
    if (nextDue === null || nextDue > now) return nextTickDelay(nextDue, now);

    let conflicts = 0;
    let claimed = 0;
    while (!this.stopped && this.busy() < this.maxInFlight && conflicts < 5) {
      const row = await this.claimOne();
      if (row === 'conflict') {
        conflicts++;
        continue;
      }
      if (!row) break;
      claimed++;
      this.track(row.claim_token as string, row.id, this.send(row), this.inFlight);
    }
    if (nextDue < now - LATE_MS)
      this.log.warn({ lagMs: now - nextDue }, 'scheduled messages are due and not sent yet');
    if (!claimed) return nextTickDelay(nextDue, now);
    const next = (
      await sql<{ now: Date; next_due: Date | null }>`
        SELECT now() AS now, min(due_at) AS next_due FROM scheduled_messages WHERE status = 'scheduled'`.execute(
        this.d.db,
      )
    ).rows[0];
    return nextTickDelay(
      next?.next_due ? new Date(next.next_due).getTime() : null,
      new Date(next?.now ?? now).getTime(),
    );
  }

  private track(
    token: string,
    id: string,
    work: Promise<unknown>,
    slots: Map<string, Promise<unknown>>,
  ): void {
    const tracked = work
      .catch((err) => this.log.error({ err, id }, 'scheduled send failed unexpectedly'))
      .finally(() => {
        slots.delete(token);
        this.awaiting.delete(token);
        this.leases.delete(token);
        this.nudge();
      });
    slots.set(token, tracked);
    this.leases.set(token, { id, at: Date.now() });
  }

  /** Refreshes the claims in flight; one older than the cap is left to lapse (a hung connection). */
  async heartbeat(): Promise<void> {
    const now = Date.now();
    for (const [token, lease] of this.leases) {
      if (now - lease.at <= CLAIM_CAP_MS) continue;
      this.leases.delete(token);
      this.inFlight.delete(token);
      this.awaiting.delete(token);
      this.recovering.delete(token);
      this.log.error({ id: lease.id }, 'scheduled send in flight past the claim cap; left to recovery');
    }
    const tokens = [...this.leases.keys()];
    if (!tokens.length) return;
    try {
      const kept = await this.d.db
        .updateTable('scheduled_messages')
        .set({ claimed_at: sql<Date>`now()` })
        .where('claim_token', 'in', tokens)
        .where('status', '=', 'sending')
        .returning('claim_token')
        .execute();
      const alive = new Set(kept.map((r) => r.claim_token));
      for (const t of tokens) {
        if (!alive.has(t))
          this.log.error({ id: this.leases.get(t)?.id }, 'scheduled send lost its claim while in flight');
      }
    } catch (err) {
      this.log.error({ err }, 'could not refresh scheduled send claims');
    }
  }

  /**
   * Claims the earliest due message of a user with no send in flight. SKIP LOCKED keeps two senders
   * off one row; the unique partial index on (account_id) WHERE status = 'sending' makes the loser of a
   * same-account race get a conflict.
   */
  private async claimOne(): Promise<Claimed | 'conflict' | null> {
    const token = randomUUID();
    try {
      const res = await sql<Row & { lag_ms: string; first_attempt: boolean; due_before_start: boolean }>`
        WITH due AS (
          SELECT s.id FROM scheduled_messages s
           WHERE s.status = 'scheduled' AND s.due_at <= now()
             AND NOT EXISTS (SELECT 1 FROM scheduled_messages x WHERE x.user_id = s.user_id AND x.status = 'sending')
             AND NOT EXISTS (SELECT 1 FROM scheduled_messages e
                              WHERE e.account_id = s.account_id AND e.status = 'scheduled'
                                AND (e.due_at, e.id) < (s.due_at, s.id))
           ORDER BY s.due_at, s.id
           LIMIT 1
           FOR UPDATE SKIP LOCKED)
        UPDATE scheduled_messages s
           SET status = 'sending', claim_token = ${token}, claimed_at = now(), attempts = s.attempts + 1,
               smtp_started_at = NULL, updated_at = now()
          FROM due WHERE s.id = due.id
        RETURNING s.*, extract(epoch FROM now() - s.send_at) * 1000 AS lag_ms,
                  (s.attempts = 1 AND s.due_at = s.send_at) AS first_attempt,
                  s.send_at < ${this.startedAt ?? new Date()}::timestamptz AS due_before_start`.execute(
        this.d.db,
      );
      const row = res.rows[0];
      if (!row) return null;
      const late = lateness(
        Number(row.lag_ms),
        !row.first_attempt && RETRY_CODES.has(row.failure_code ?? ''),
        row.due_before_start,
      );
      this.d.changed(row.user_id, row.id, 'sending');
      return { ...row, ...late };
    } catch (err) {
      if ((err as { code?: string }).code === '23505') return 'conflict';
      throw err;
    }
  }

  /** Updates the row only while the claim is still ours, and releases it. */
  private async settle(row: Row, set: Record<string, unknown>): Promise<boolean> {
    const res = await this.d.db
      .updateTable('scheduled_messages')
      .set({ ...set, claim_token: null, claimed_at: null, updated_at: sql<Date>`now()` })
      .where('id', '=', row.id)
      .where('claim_token', '=', row.claim_token as string)
      .where('status', '=', 'sending')
      .executeTakeFirst();
    const ok = Number(res.numUpdatedRows) > 0;
    if (ok) this.leases.delete(row.claim_token as string);
    return ok;
  }

  private async account(row: Row) {
    return this.d.db
      .selectFrom('email_accounts')
      .select(['id', 'enabled'])
      .where('id', '=', row.account_id)
      .where('user_id', '=', row.user_id)
      .executeTakeFirst();
  }

  /** The job of a row: payload and stored attachments decrypted, checked again as send input. */
  private async job(row: Row, date: Date): Promise<ScheduledJob> {
    const key = { id: row.id, user_id: row.user_id, version: row.version };
    const payload = open<ScheduledPayload>(row.payload_enc, this.d.key, aad.payload(key));
    if (payload?.v !== 1 || payload.pgp === true) throw new ScheduledFailure('decrypt_failed');
    let stored: Awaited<ReturnType<typeof readAttachments>>;
    try {
      stored = await readAttachments(this.d.db, this.d.key, key);
    } catch (err) {
      if (err instanceof DecryptFailed) throw new ScheduledFailure('decrypt_failed');
      throw err;
    }
    if (stored.some((a) => a.meta.kind === 'pgp')) throw new ScheduledFailure('decrypt_failed');
    const input = validateSendInput({
      accountId: row.account_id,
      to: payload.to,
      cc: payload.cc ?? [],
      bcc: payload.bcc ?? [],
      subject: payload.subject,
      body: payload.body ?? '',
      bodyIsHtml: payload.bodyIsHtml === true,
      quotedBody: payload.quotedBody ?? undefined,
      quotedBodyHtml: payload.quotedBodyHtml ?? undefined,
      inReplyTo: payload.inReplyTo ?? undefined,
      references: payload.references ?? undefined,
      priority: payload.priority,
      readReceipt: payload.readReceipt,
      composeFont: payload.composeFont,
      ...(payload.aliasId ? { aliasId: payload.aliasId } : {}),
      ...(payload.handled ? { handled: payload.handled } : {}),
      // The signature was fixed at schedule time.
      editedSignature: payload.signature ?? null,
    });
    const clean = (s: string) => s.replace(/[\r\n\0]/g, '').trim();
    const attachments: OutgoingAttachment[] = stored.map(({ meta, content }) => ({
      filename: clean(meta.filename) || 'attachment',
      content,
      contentType: clean(meta.contentType) || 'application/octet-stream',
      ...(meta.disposition
        ? { contentDisposition: meta.disposition === 'inline' ? 'inline' : 'attachment' }
        : {}),
      ...(meta.cid && meta.disposition === 'inline' ? { cid: clean(meta.cid) } : {}),
    }));
    return {
      id: row.id,
      userId: row.user_id,
      accountId: row.account_id,
      input,
      payload,
      attachments,
      messageId: payload.messageId,
      date,
    };
  }

  private async send(row: Claimed): Promise<unknown> {
    // Switched off between the tick and the claim.
    if (this.sendingOff()) return this.putBack(row);
    if (row.overdue) {
      return this.end(
        row,
        { outcome: 'paused', pauseReason: 'overdue', code: 'overdue' },
        { offline: row.lateReason === 'offline' },
      );
    }
    const account = await this.account(row);
    if (!account) return this.end(row, { outcome: 'failed', code: 'account_missing' });
    if (account.enabled === false) {
      return this.end(row, { outcome: 'paused', pauseReason: 'account_disabled', code: 'account_disabled' });
    }
    const date = new Date();
    let delivery: Delivery;
    try {
      delivery = await this.d.mailer.prepare(await this.job(row, date));
    } catch (err) {
      return this.afterError(row, err, 'prepare');
    }
    const started = await this.d.db
      .updateTable('scheduled_messages')
      .set({ smtp_started_at: date, updated_at: sql<Date>`now()` })
      .where('id', '=', row.id)
      .where('claim_token', '=', row.claim_token as string)
      .where('status', '=', 'sending')
      .executeTakeFirst();
    // The claim was taken away: never send.
    if (Number(started.numUpdatedRows) === 0) return false;

    let deferred: string[] = [];
    let result: Awaited<ReturnType<typeof deliverAndRecord>>;
    try {
      result = await deliverAndRecord(delivery, this.d, {
        onAwaitingAnswer: () => {
          const token = row.claim_token as string;
          if (!this.inFlight.has(token)) return;
          this.awaiting.add(token);
          this.nudge();
        },
        onAccepted: async (refusals) => {
          deferred = refusals
            .filter((r) => r.responseCode !== null && r.responseCode < 500)
            .map((r) => r.recipient);
          const acc = await this.d.db
            .updateTable('scheduled_messages')
            .set({ smtp_accepted_at: sql<Date>`now()`, updated_at: sql<Date>`now()` })
            .where('id', '=', row.id)
            .where('claim_token', '=', row.claim_token as string)
            .executeTakeFirst();
          if (Number(acc.numUpdatedRows) === 0)
            this.log.error({ id: row.id }, 'scheduled message delivered after its claim was taken over');
        },
      });
    } catch (err) {
      return this.afterError(row, err, 'send');
    }
    const rejected = (result.rejected ?? []).filter((r) => !deferred.includes(r));
    return this.markSent(
      row,
      {
        sentFolder: result.sentFolder ?? null,
        messageId: result.messageId ?? delivery.built.messageId,
        sentCopySaved: result.sentCopySaved === false ? false : Boolean(result.sentFolder),
        rejected,
        deferred,
        ...(row.lateReason ? { lateReason: row.lateReason } : {}),
      },
      row.late,
    );
  }

  /**
   * Sending is off: the claim is undone as if it never happened (status, due time and attempt count
   * as before), nothing is recorded as a failure, and the sender picks it up once sending is back on.
   */
  private async putBack(row: Row): Promise<boolean> {
    const ok = await this.settle(row, {
      status: 'scheduled',
      attempts: sql<number>`greatest(attempts - 1, 0)`,
      smtp_started_at: null,
    });
    if (ok) this.d.changed(row.user_id, row.id, 'scheduled');
    return ok;
  }

  private afterError(row: Row, err: unknown, phase: 'prepare' | 'send'): Promise<boolean> {
    const cause = (err as { cause?: unknown })?.cause;
    if (isSmtpDisabledError(err) || isSmtpDisabledError(cause)) return this.putBack(row);
    const decision = afterFailure(classify(err, phase), row.attempts);
    const e = err as {
      publicMessage?: string;
      message?: string;
      cause?: { response?: unknown; command?: unknown };
    };
    const smtp = e?.cause ?? (err as { response?: unknown; command?: unknown });
    const detail = {
      code: decision.code,
      ...('lastCode' in decision && decision.lastCode ? { lastCode: decision.lastCode } : {}),
      error:
        e?.publicMessage ??
        (err instanceof ScheduledFailure ? err.failureCode : 'Failed to send message. Please try again.'),
      ...(typeof smtp?.response === 'string' ? { smtpResponse: smtp.response.slice(0, 500) } : {}),
      ...(smtp?.command ? { command: String(smtp.command) } : {}),
    };
    this.log.warn(
      { id: row.id, attempt: row.attempts, outcome: decision.outcome, code: decision.code },
      'scheduled send attempt ended',
    );
    return this.end(row, decision, detail);
  }

  /** Ends the attempt as decided: a retry later, or failed, paused or uncertain (with a push). */
  private async end(row: Row, decision: Outcome, detail: Record<string, unknown> = {}): Promise<boolean> {
    const result = seal({ code: decision.code, ...detail }, this.d.key, aad.result(row));
    if (decision.outcome === 'retry') {
      const ok = await this.settle(row, {
        status: 'scheduled',
        due_at: sql<Date>`now() + ${interval(decision.delayMs ?? 0)}`,
        smtp_started_at: null,
        failure_code: decision.code,
        result_enc: result,
      });
      if (ok) this.d.changed(row.user_id, row.id, 'scheduled');
      return ok;
    }
    const set =
      decision.outcome === 'failed'
        ? { status: 'failed', failure_code: decision.code, result_enc: result, smtp_started_at: null }
        : decision.outcome === 'paused'
          ? {
              status: 'paused',
              pause_reason: decision.pauseReason,
              failure_code: decision.code,
              result_enc: result,
              smtp_started_at: null,
            }
          : // smtp_started_at stays: it is the evidence that the message may have gone out.
            { status: 'uncertain', failure_code: decision.code, result_enc: result };
    const ok = await this.settle(row, set);
    if (ok) {
      this.d.changed(row.user_id, row.id, set.status);
      this.notify(row, set.status as 'failed' | 'paused' | 'uncertain', {
        failureCode: decision.code,
        pauseReason: decision.outcome === 'paused' ? decision.pauseReason : null,
        offline: detail.offline === true,
      });
    }
    return ok;
  }

  /** Sent: the content and attachments are deleted in the same transaction; the result stays, sealed. */
  private async markSent(row: Row, result: Record<string, unknown>, late: boolean): Promise<boolean> {
    const ok = await this.d.db.transaction().execute(async (trx) => {
      const res = await trx
        .updateTable('scheduled_messages')
        .set({
          status: 'sent',
          sent_at: sql<Date>`now()`,
          sent_late: late,
          result_enc: seal({ ok: true, ...result }, this.d.key, aad.result(row)),
          payload_enc: null,
          summary_enc: null,
          failure_code: null,
          purge_after: sql<Date>`now() + ${SENT_PURGE}::interval`,
          claim_token: null,
          claimed_at: null,
          updated_at: sql<Date>`now()`,
        })
        .where('id', '=', row.id)
        .where('claim_token', '=', row.claim_token as string)
        .where('status', '=', 'sending')
        .executeTakeFirst();
      const done = Number(res.numUpdatedRows) > 0;
      if (done)
        await trx.deleteFrom('scheduled_message_attachments').where('scheduled_id', '=', row.id).execute();
      return done;
    });
    if (ok) {
      this.leases.delete(row.claim_token as string);
      await this.freeUploads(row);
      this.d.changed(row.user_id, row.id, 'sent');
    }
    return ok;
  }

  private async freeUploads(row: Row): Promise<void> {
    try {
      const uploads = open<ScheduledPayload>(row.payload_enc, this.d.key, aad.payload(row))?.uploads;
      if (uploads?.length) await this.d.bookkeeping.freeUploads?.(row.user_id, uploads);
    } catch (err) {
      this.log.warn({ err, id: row.id }, 'uploads of a sent message not freed');
    }
  }

  /** Sends whose process stopped refreshing their claim: each taken over with a new token first. */
  private async recoverStale(): Promise<number> {
    const own = [...this.leases.keys()];
    const stale = await sql<{ id: string; claim_token: string | null }>`
      SELECT id, claim_token FROM scheduled_messages
       WHERE status = 'sending' AND (claimed_at IS NULL OR claimed_at < now() - ${interval(LEASE_MS)})
         AND (claim_token IS NULL OR NOT claim_token = ANY(${own}::uuid[]))
       ORDER BY claimed_at NULLS FIRST LIMIT 20`.execute(this.d.db);
    let rescheduled = 0;
    for (const s of stale.rows) {
      if (this.recovering.size >= MAX_RECOVERING) break;
      const token = randomUUID();
      const taken = await sql<Row>`
        UPDATE scheduled_messages SET claim_token = ${token}, claimed_at = now(), updated_at = now()
         WHERE id = ${s.id} AND status = 'sending' AND claim_token IS NOT DISTINCT FROM ${s.claim_token}::uuid
           AND (claimed_at IS NULL OR claimed_at < now() - ${interval(LEASE_MS)})
        RETURNING *`.execute(this.d.db);
      const row = taken.rows[0];
      if (!row) continue;
      const action = recoveryAction(row);
      this.log.warn({ id: row.id, action }, 'recovering a scheduled send');
      if (action === 'reschedule') {
        if (row.attempts >= MAX_ATTEMPTS) {
          await this.end(row, { outcome: 'failed', code: 'gave_up', lastCode: 'interrupted' });
        } else if (
          await this.settle(row, { status: 'scheduled', due_at: sql<Date>`now()`, smtp_started_at: null })
        ) {
          this.d.changed(row.user_id, row.id, 'scheduled');
          rescheduled++;
        }
      } else {
        this.track(
          token,
          row.id,
          action === 'finish_accepted' ? this.finishAccepted(row) : this.checkSent(row),
          this.recovering,
        );
      }
    }
    return rescheduled;
  }

  private async findInSent(accountId: string, folder: string, messageId: string): Promise<number | null> {
    for (const ms of this.d.sentLookupDelaysMs ?? SENT_LOOKUP_DELAYS_MS) {
      await this.sleep(ms);
      const uid = await withTimeout(
        this.d.mailbox.findUidByMessageId(accountId, folder, messageId),
        LOOKUP_TIMEOUT_MS,
        'Sent lookup timed out',
      );
      if (uid !== null) return uid;
    }
    return null;
  }

  /** SMTP accepted it and the process stopped during the bookkeeping: always ends `sent`, never resent. */
  private async finishAccepted(row: Row): Promise<boolean> {
    const result: Record<string, unknown> = {
      sentFolder: null,
      messageId: null,
      sentCopySaved: false,
      recovered: true,
    };
    try {
      const account = await this.account(row);
      if (!account) throw new ScheduledFailure('account_missing');
      if (account.enabled === false) throw new ScheduledFailure('account_disabled');
      const delivery = await this.d.mailer.prepare(
        await this.job(row, new Date(row.smtp_started_at as Date)),
      );
      result.messageId = delivery.built.messageId;
      const folder = await this.d.bookkeeping.sentFolder(row.account_id);
      if (!folder) throw new ScheduledFailure('no_sent_folder');
      result.sentFolder = folder;
      if (await this.findInSent(row.account_id, folder, delivery.built.messageId)) {
        result.sentCopySaved = true;
      } else if (delivery.serverAutoSaves) {
        throw new ScheduledFailure('not_in_sent');
      } else {
        const raw = await renderRaw(delivery.built.mail);
        if (!(await this.stillClaimed(row))) return false;
        // Exactly once, as for any send.
        await withTimeout(
          this.d.mailbox.append(row.account_id, folder, raw, ['\\Seen']),
          APPEND_TIMEOUT_MS,
          'Sent APPEND timed out',
        );
        result.sentCopySaved = true;
      }
    } catch (err) {
      result.sentCopyReason = err instanceof ScheduledFailure ? err.failureCode : 'sent_lookup_failed';
      this.log.warn(
        { id: row.id, reason: result.sentCopyReason },
        'recovered scheduled message was delivered; Sent copy not confirmed',
      );
    }
    const accepted = row.smtp_accepted_at ? new Date(row.smtp_accepted_at).getTime() : 0;
    const late = accepted - new Date(row.send_at).getTime() > LATE_MS;
    if (late) result.lateReason = 'delayed';
    return this.markSent(row, result, late);
  }

  /** Handed to SMTP without a recorded answer: sent if its copy is in Sent, otherwise uncertain. */
  private async checkSent(row: Row): Promise<boolean> {
    let found: { sentFolder: string; messageId: string } | null = null;
    try {
      const payload = open<ScheduledPayload>(row.payload_enc, this.d.key, aad.payload(row));
      const account = await this.account(row);
      if (payload?.messageId && account && account.enabled !== false) {
        const folder = await this.d.bookkeeping.sentFolder(row.account_id);
        if (folder && (await this.findInSent(row.account_id, folder, payload.messageId))) {
          found = { sentFolder: folder, messageId: payload.messageId };
        }
      }
    } catch (err) {
      this.log.warn({ err, id: row.id }, 'Sent lookup during recovery failed');
    }
    if (found)
      return this.markSent(
        row,
        { ...found, sentCopySaved: true, recovered: true, rejected: [], deferred: [] },
        false,
      );
    return this.end(row, { outcome: 'uncertain', code: 'interrupted' });
  }

  private async stillClaimed(row: Row): Promise<boolean> {
    const r = await this.d.db
      .selectFrom('scheduled_messages')
      .select('id')
      .where('id', '=', row.id)
      .where('claim_token', '=', row.claim_token as string)
      .where('status', '=', 'sending')
      .executeTakeFirst();
    return r !== undefined;
  }

  /** Edit holds whose composer went away: back to what they were, or paused when they fell due meanwhile. */
  private async releaseLapsedEdits(): Promise<boolean> {
    const res = await sql<Row>`
      UPDATE scheduled_messages
         SET status = CASE WHEN status_before IN ('paused','failed','uncertain') THEN status_before
                           WHEN send_at > now() THEN 'scheduled' ELSE 'paused' END,
             pause_reason = CASE WHEN status_before IN ('paused','failed','uncertain') THEN pause_reason
                                 WHEN send_at > now() THEN NULL ELSE 'edit_abandoned' END,
             due_at = CASE WHEN status_before IN ('paused','failed','uncertain') THEN due_at ELSE send_at END,
             edit_token = NULL, edit_lease_until = NULL, status_before = NULL, updated_at = now()
       WHERE status = 'editing' AND edit_lease_until < now()
      RETURNING *`.execute(this.d.db);
    for (const row of res.rows) {
      this.d.changed(row.user_id, row.id, row.status);
      if (row.pause_reason === 'edit_abandoned')
        this.notify(row, 'paused', { pauseReason: 'edit_abandoned' });
    }
    return res.rows.some((r) => r.status === 'scheduled');
  }

  /** Sent rows after 7 days, cancelled ones after their window. The condition is checked again per row. */
  private async purge(): Promise<void> {
    await sql`
      DELETE FROM scheduled_messages WHERE id IN (
        SELECT id FROM scheduled_messages WHERE purge_after < now() LIMIT 100) AND purge_after < now()`.execute(
      this.d.db,
    );
  }

  /**
   * Never awaited by a tick or a send: the user chooses the push service, and a slow one must not hold the messages
   * of the whole instance. One at a time per user, so it delays only that user's own notifications.
   */
  private notify(
    row: Row,
    status: 'failed' | 'paused' | 'uncertain',
    p: { failureCode?: string | null; pauseReason?: string | null; offline?: boolean },
  ): void {
    const run = async () => {
      try {
        const summary = open<ScheduledSummary>(row.summary_enc, this.d.key, aad.summary(row));
        await this.d.push(
          row.user_id,
          pushFor({
            id: row.id,
            status,
            ...p,
            subject: typeof summary?.subject === 'string' ? summary.subject : null,
            sendAt: new Date(row.send_at),
            timeZone: row.time_zone,
          }),
        );
      } catch (err) {
        this.log.warn({ err }, 'scheduled send push failed');
      }
    };
    const before = this.pushes.get(row.user_id);
    const last: Promise<void> = (before ? before.then(run) : run()).finally(() => {
      if (this.pushes.get(row.user_id) === last) this.pushes.delete(row.user_id);
    });
    this.pushes.set(row.user_id, last);
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }
}
