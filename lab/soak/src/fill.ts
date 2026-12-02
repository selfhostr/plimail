// What a user sees of a new account while its big folders fill: how long new mail that arrives during the
// INBOX fill takes to show (and how long a refresh, `syncFolder('INBOX')` as the API calls it, keeps the user
// waiting), and when each folder shows its first header.
import type { ImapMailEngine } from '@plimail/imap';
import type { ImapFlow } from 'imapflow';
import type pg from 'pg';

export type NewMailSample = {
  account: string;
  /** From the APPEND to the row in Postgres (what the API lists). Null: never seen. */
  visibleMs: number | null;
  /** From the APPEND to the `new_messages` event naming it. Null: never announced. */
  announcedMs: number | null;
  /** How long the refresh sent right after the APPEND took. Null: it never returned. */
  refreshMs: number | null;
  refreshError: string | null;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function newMail(user: string, id: string): string {
  return [
    `Message-ID: <${id}>`,
    'From: Fresh <fresh@soak.test>',
    `To: ${user}@soak.test`,
    'Subject: new mail during the fill',
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    'arrived while the INBOX was filling',
    '',
  ].join('\r\n');
}

export class FillWatch {
  readonly newMail: NewMailSample[] = [];
  /** First time each account's folder held a row, in ms from `since`. */
  readonly firstHeader = new Map<string, Map<string, number>>();
  private readonly engine: ImapMailEngine;
  private readonly pool: pg.Pool;
  private readonly since: number;
  private polling = true;
  /** `new_messages` arrival time, by row id. */
  private readonly announced = new Map<string, number>();
  private readonly pending: Promise<void>[] = [];
  private poller: Promise<void> = Promise.resolve();

  constructor(engine: ImapMailEngine, pool: pg.Pool, since: number) {
    this.engine = engine;
    this.pool = pool;
    this.since = since;
    engine.on('new_messages', (e) => {
      for (const m of e.messages) this.announced.set(m.id, Date.now());
    });
  }

  /** Polls every account's folders for their first row. */
  watch(accountIds: string[]): void {
    const pool = this.pool;
    this.poller = (async () => {
      while (this.polling) {
        try {
          const r = await pool.query<{ account_id: string; folder: string }>(
            `SELECT DISTINCT account_id, folder FROM messages WHERE account_id = ANY($1::uuid[])`,
            [accountIds],
          );
          for (const { account_id, folder } of r.rows) {
            const seen = this.firstHeader.get(account_id) ?? new Map<string, number>();
            if (!seen.has(folder)) seen.set(folder, Date.now() - this.since);
            this.firstHeader.set(account_id, seen);
          }
        } catch {
          // the next poll tries again
        }
        await sleep(1000);
      }
    })();
  }

  /** APPENDs one unread message to the INBOX at `at` (epoch ms), refreshes it as the API does, and times both. */
  scheduleNewMail(
    at: number,
    accountId: string,
    user: string,
    client: () => Promise<ImapFlow>,
    boundMs: number,
  ): void {
    this.pending.push(
      (async () => {
        await sleep(Math.max(0, at - Date.now()));
        const id = `fill-probe-${user}-${at}@soak.test`;
        const c = await client();
        try {
          await c.append('INBOX', newMail(user, id), []);
        } finally {
          await c.logout().catch(() => {});
        }
        const t0 = Date.now();
        const sample: NewMailSample = {
          account: user,
          visibleMs: null,
          announcedMs: null,
          refreshMs: null,
          refreshError: null,
        };
        this.newMail.push(sample);
        let rowId: string | null = null;
        const refresh = this.engine.syncFolder(accountId, 'INBOX').then(
          () => {
            sample.refreshMs = Date.now() - t0;
          },
          (err: unknown) => {
            sample.refreshMs = Date.now() - t0;
            sample.refreshError = err instanceof Error ? err.message : String(err);
          },
        );
        while (sample.visibleMs === null && Date.now() - t0 < boundMs) {
          const r = await this.pool.query<{ id: string }>(
            `SELECT id FROM messages WHERE account_id = $1 AND folder = 'INBOX' AND message_id = $2`,
            [accountId, `<${id}>`],
          );
          rowId = r.rows[0]?.id ?? null;
          if (rowId) sample.visibleMs = Date.now() - t0;
          else await sleep(500);
        }
        // a refresh stuck behind the fill is part of the finding: wait for it, within the bound
        await Promise.race([refresh, sleep(Math.max(0, boundMs - (Date.now() - t0)))]);
        const announcedAt = rowId === null ? undefined : this.announced.get(rowId);
        if (announcedAt !== undefined) sample.announcedMs = announcedAt - t0;
      })().catch(() => {}),
    );
  }

  async stop(): Promise<void> {
    await Promise.all(this.pending);
    this.polling = false;
    await this.poller;
  }

  /** First header of `folder` per account, in seconds (null: never). */
  firstHeaderSeconds(accountIds: string[], folder: string): (number | null)[] {
    return accountIds.map((id) => {
      const ms = this.firstHeader.get(id)?.get(folder);
      return ms === undefined ? null : Math.round(ms / 1000);
    });
  }
}
