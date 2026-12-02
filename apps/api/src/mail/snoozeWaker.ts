// The snooze wake-up (specs/api/mail-actions.md#snooze-wake-up, specs/ws.md#snooze_wakeup): once a minute,
// every snoozed message whose time has come goes back to the folder it was snoozed from, unread, and the
// user's tabs get `snooze_wakeup`. Several API processes can share one database: a record is claimed
// (`FOR UPDATE SKIP LOCKED`, then a lease written into `snooze_until`) before its message is moved, so only
// one of them moves it. A process that dies mid-wake leaves a lease that falls due again after LEASE_MS.
import type { MailEngine, WsServerEvent } from '@plimail/contract';
import type { Database, Logger } from '@plimail/core';
import { sql } from 'kysely';
import { MailRuntime } from './context.ts';
import { MailOps } from './engine.ts';
import { wakeSnoozed } from './snooze.ts';
import { LIVE_SNOOZE, ownedMessages } from './store.ts';

/** How often due snoozes are looked for (the old backend's sweep: 60 s). */
export const SNOOZE_TICK_MS = 60_000;
/** How long a claimed record stays out of other processes' sweeps. */
export const SNOOZE_LEASE_MS = 5 * 60_000;
/** Records claimed per query; a tick claims again until nothing is due. */
const BATCH = 50;

export type SnoozeWakerDeps = {
  db: Database;
  engine: MailEngine;
  log: Logger;
  notify(userId: string, event: WsServerEvent): void;
  /** Read at each tick for `IMAP_READ_ONLY`. Default: `process.env`. */
  env?: NodeJS.ProcessEnv;
  intervalMs?: number;
};

export type TickReport = { woken: number; failed: number; skipped: boolean };

type Claimed = {
  id: string;
  user_id: string;
  account_id: string;
  message_id_header: string;
  original_folder: string;
  snoozed_folder: string;
  lease_until: Date;
  due_at: Date;
};

/** IMAP_READ_ONLY, fail-closed as the engine reads it: any value but empty, `0` or `false`. */
export function imapReadOnly(env: NodeJS.ProcessEnv): boolean {
  const v = (env.IMAP_READ_ONLY ?? '').trim().toLowerCase();
  return v !== '' && v !== '0' && v !== 'false';
}

export class SnoozeWaker {
  private readonly deps: SnoozeWakerDeps;
  private readonly ops: MailOps;
  private readonly runtime = new MailRuntime();
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<TickReport> | undefined;
  private stopping = false;

  constructor(deps: SnoozeWakerDeps) {
    this.deps = deps;
    this.ops = new MailOps(deps.engine, deps.log);
  }

  /** Ticks now, then every `intervalMs`. */
  start(): void {
    if (this.timer || this.stopping) return;
    const run = () => {
      this.tick().catch((err: unknown) => this.deps.log.error({ err }, 'snooze wake-up failed'));
    };
    this.timer = setInterval(run, this.deps.intervalMs ?? SNOOZE_TICK_MS);
    this.timer.unref();
    run();
  }

  /** Claims nothing more, lets the message being moved finish, and waits for its follow-up syncs. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.running?.catch(() => {});
    await this.runtime.idle();
  }

  /** One sweep. A tick already running is not doubled: the caller gets that one. */
  tick(): Promise<TickReport> {
    if (this.stopping) return Promise.resolve({ woken: 0, failed: 0, skipped: true });
    if (!this.running) {
      this.running = this.sweep().finally(() => {
        this.running = undefined;
      });
    }
    return this.running;
  }

  /** Resolves once the follow-up work of woken messages (destination syncs) has ended (tests). */
  idle(): Promise<void> {
    return this.runtime.idle();
  }

  private async sweep(): Promise<TickReport> {
    const { db, log } = this.deps;
    if (imapReadOnly(this.deps.env ?? process.env)) {
      // The shadow run: nothing may change a mailbox, so due snoozes stay where they are.
      const { rows } = await sql<{ n: string }>`
        SELECT count(*) AS n FROM snoozed_messages sm WHERE sm.snooze_until <= now() AND ${LIVE_SNOOZE}`.execute(
        db,
      );
      const due = Number(rows[0]?.n ?? 0);
      if (due > 0) log.warn({ due }, 'IMAP_READ_ONLY: snoozed messages due, left in Snoozed');
      return { woken: 0, failed: 0, skipped: true };
    }
    const report: TickReport = { woken: 0, failed: 0, skipped: false };
    // A record this tick already tried (and released) is not claimed again before the next tick.
    const tried: string[] = [];
    while (!this.stopping) {
      const claimed = await this.claim(tried);
      for (const rec of claimed) tried.push(rec.id);
      for (const rec of claimed) {
        if (this.stopping) {
          await this.release(rec);
          continue;
        }
        if (await this.wakeOne(rec)) report.woken++;
        else report.failed++;
      }
      if (claimed.length < BATCH) break;
    }
    // Records whose message left the snooze folder some other way (moved by hand, deleted, another client)
    // and are past due by 5 minutes: nothing will ever wake them.
    await sql`DELETE FROM snoozed_messages sm
      WHERE sm.snooze_until <= now() - interval '5 minutes' AND NOT ${LIVE_SNOOZE}`.execute(db);
    return report;
  }

  /** Due live records, taken out of every other sweep for SNOOZE_LEASE_MS. */
  private async claim(tried: string[]): Promise<Claimed[]> {
    const { rows } = await sql<Claimed>`
      WITH due AS (
        SELECT sm.id, sm.snooze_until FROM snoozed_messages sm
        WHERE sm.snooze_until <= now() AND ${LIVE_SNOOZE} AND NOT (sm.id = ANY(${tried}::uuid[]))
        ORDER BY sm.snooze_until, sm.id
        LIMIT ${BATCH}
        FOR UPDATE OF sm SKIP LOCKED)
      UPDATE snoozed_messages s
      SET snooze_until = date_trunc('milliseconds', now() + ${SNOOZE_LEASE_MS} * interval '1 millisecond')
      FROM due WHERE s.id = due.id
      RETURNING s.id, s.user_id, s.account_id, s.message_id_header, s.original_folder, s.snoozed_folder,
        s.snooze_until AS lease_until, due.snooze_until AS due_at`.execute(this.deps.db);
    return rows;
  }

  /** Gives a record its time back, unless someone changed it meanwhile (a new snooze time). */
  private async release(rec: Claimed): Promise<void> {
    await this.deps.db
      .updateTable('snoozed_messages')
      .set({ snooze_until: rec.due_at })
      .where('id', '=', rec.id)
      .where('snooze_until', '=', rec.lease_until)
      .execute();
  }

  /** Wakes one record; any failure is logged and the record released for the next tick. */
  private async wakeOne(rec: Claimed): Promise<boolean> {
    const { db, log } = this.deps;
    const ctx = { db, ops: this.ops, log, runtime: this.runtime };
    try {
      const found = await db
        .selectFrom('messages')
        .select('id')
        .where('account_id', '=', rec.account_id)
        .where('message_id', '=', rec.message_id_header)
        .where('folder', '=', rec.snoozed_folder)
        .where('is_deleted', '=', false)
        .orderBy('id')
        .executeTakeFirst();
      const [msg] = found ? await ownedMessages(db, rec.user_id, [found.id]) : [];
      if (!msg) {
        // Gone from the snooze folder since the claim: the orphan cleanup deletes the record.
        await this.release(rec);
        return false;
      }
      if (!(await wakeSnoozed(ctx, rec.user_id, rec, msg, { markUnread: true }))) {
        log.warn(
          { snoozeId: rec.id, folder: rec.original_folder },
          'snooze wake-up: move not done, retried next tick',
        );
        await this.release(rec);
        return false;
      }
      this.deps.notify(rec.user_id, { type: 'snooze_wakeup', accountId: rec.account_id });
      log.info({ snoozeId: rec.id, accountId: rec.account_id }, 'snooze wake-up: message restored');
      return true;
    } catch (err) {
      log.error({ err, snoozeId: rec.id }, 'snooze wake-up failed for one message');
      await this.release(rec).catch((e: unknown) =>
        log.error({ err: e, snoozeId: rec.id }, 'snooze lease not released'),
      );
      return false;
    }
  }
}

/** Starts the snooze wake-up of this process; `stop()` it on shutdown. */
export function startSnoozeWaker(deps: SnoozeWakerDeps): SnoozeWaker {
  const waker = new SnoozeWaker(deps);
  waker.start();
  return waker;
}
