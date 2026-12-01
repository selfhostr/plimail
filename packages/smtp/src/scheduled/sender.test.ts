import type { DB } from '@plimail/core';
import {
  type DatabaseConnection,
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult,
} from 'kysely';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScheduledSender } from './sender.ts';

// The sender with SMTP_DISABLED, without Postgres: a driver answers the tick's state query (a message
// due, a dead claim to recover) and records every other statement. With sending off, the tick must stop
// right there: a claim or a recovery could send, or mark a message failed or uncertain. The full
// behaviour against Postgres and Mailpit is in test/scheduled.test.ts (lab).

afterEach(() => vi.unstubAllEnvs());

function recordingDb() {
  const statements: string[] = [];
  const connection: DatabaseConnection = {
    async executeQuery<R>(q: { sql: string }): Promise<QueryResult<R>> {
      if (/SELECT now\(\) AS now,\s+\(SELECT min\(due_at\)/.test(q.sql)) {
        const row = { now: new Date(), next_due: new Date(Date.now() - 60_000), stale: true, lapsed: false };
        return { rows: [{ ...row, purgeable: false } as R] };
      }
      statements.push(q.sql.replace(/\s+/g, ' ').trim());
      return { rows: [] };
    },
    // biome-ignore lint/correctness/useYield: never streamed
    async *streamQuery() {
      throw new Error('not streamed');
    },
  };
  const driver: Driver = {
    async init() {},
    async acquireConnection() {
      return connection;
    },
    async beginTransaction() {},
    async commitTransaction() {},
    async rollbackTransaction() {},
    async releaseConnection() {},
    async destroy() {},
  };
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (k) => new PostgresIntrospector(k),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  return { db, statements };
}

function sender(db: Kysely<DB>, sendingOff?: () => boolean) {
  const prepare = vi.fn(async () => {
    throw new Error('prepare must not be called');
  });
  const s = new ScheduledSender({
    db,
    key: '00'.repeat(32),
    mailbox: {
      append: async () => 1,
      findUidByMessageId: async () => null,
      removeIfMessageId: async () => 'removed',
      syncFolder: async () => {},
    },
    bookkeeping: {
      sentFolder: async () => 'Sent',
      writeSentRow: async () => {},
      deleteSentDraft: async () => {},
      learnRecipients: async () => {},
    },
    mailer: { prepare },
    changed: () => {},
    push: async () => {},
    later: () => {},
    ...(sendingOff ? { sendingOff } : {}),
  });
  return { s, prepare };
}

describe('ScheduledSender while sending is off', () => {
  it('neither claims nor recovers (SMTP_DISABLED read at each tick)', async () => {
    vi.stubEnv('SMTP_DISABLED', '1');
    const { db, statements } = recordingDb();
    const { s, prepare } = sender(db);
    await s.tick();
    await s.idle();
    expect(statements).toEqual([]);
    expect(prepare).not.toHaveBeenCalled();
  });

  it('claims and recovers again once switched on', async () => {
    const { db, statements } = recordingDb();
    const { s } = sender(db, () => false);
    await s.tick();
    await s.idle();
    expect(statements.some((q) => /^SELECT id, claim_token FROM scheduled_messages/.test(q))).toBe(true);
    expect(statements.some((q) => /UPDATE scheduled_messages s SET status = 'sending'/.test(q))).toBe(true);
  });
});
