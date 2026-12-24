// A reading that ends when nobody waits for it any more: its query is cancelled in PostgreSQL, not only forgotten here.
//
// `pg_cancel_backend(pid)` stops whatever that connection is running WHEN THE SIGNAL ARRIVES, not a query of our
// choice. A query may end by itself just before, and its connection go to somebody else. So the connection is not let
// go, nor given its next statement (COMMIT and ROLLBACK included), while a cancel is on its way: once
// pg_cancel_backend has answered, the signal has been sent, and PostgreSQL drops one that finds the connection idle.
import { type Kysely, sql } from 'kysely';
import type { DB } from './db.types.ts';

/** Asks PostgreSQL, over another connection, to stop what `pid` is running. Resolves once the signal was sent. */
export type CancelBackend = (pid: number) => Promise<void>;

const cancellers = new WeakMap<object, CancelBackend>();

/** createDb registers how to cancel on its database; one without (an in-process test database) only times out. */
export function setCanceller(db: Kysely<DB>, cancel: CancelBackend): void {
  cancellers.set(db, cancel);
}

/** The reader is gone (or a newer request took its place): no result, and no failure either. */
export class QueryStoppedError extends Error {
  override name = 'QueryStoppedError';
  constructor(options?: ErrorOptions) {
    super('the query was stopped: nobody waits for it', options);
  }
}

export const throwIfStopped = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted) throw new QueryStoppedError();
};

/** The time is over: the error PostgreSQL gives a statement past its timeout, for a step that had none left. */
export class NoTimeLeftError extends Error {
  override name = 'NoTimeLeftError';
  readonly code = '57014';
  constructor() {
    super('no time left for the next query');
  }
}

/**
 * Called before each statement of a reading made of several: gives it what is left of the time, and throws when there is
 * none (NoTimeLeftError) or when nobody waits any more (QueryStoppedError).
 */
export type NextStep = () => Promise<void>;

/**
 * Runs `work` in a transaction that `signal` ends at once with QueryStoppedError. It has `timeoutMs` in all when it
 * calls its second argument before each statement; without that each statement has them for itself. For readings: what
 * it wrote is rolled back.
 */
export async function stoppable<T>(
  db: Kysely<DB>,
  opts: { signal?: AbortSignal | undefined; timeoutMs: number },
  work: (trx: Kysely<DB>, next: NextStep) => Promise<T>,
): Promise<T> {
  const { signal } = opts;
  const until = performance.now() + opts.timeoutMs;
  const cancel = cancellers.get(db);
  throwIfStopped(signal);
  try {
    return await db.transaction().execute(async (trx) => {
      // it may have waited for the connection
      throwIfStopped(signal);
      const { rows } = await sql<{ pid: number }>`
        SELECT pg_backend_pid() AS pid, set_config('statement_timeout', ${String(opts.timeoutMs)}, true)`.execute(
        trx,
      );
      throwIfStopped(signal);
      const pid = Number(rows[0]?.pid);
      let cancelling: Promise<void> | undefined;
      const stop = () => {
        if (cancel && pid) cancelling ??= cancel(pid);
        // refused or not, it is waited for below
        cancelling?.catch(() => {});
      };
      const next: NextStep = async () => {
        throwIfStopped(signal);
        const left = Math.floor(until - performance.now());
        if (left < 1) throw new NoTimeLeftError();
        await sql`SELECT set_config('statement_timeout', ${String(left)}, true)`.execute(trx);
        // a stop during that round trip found nothing to cancel
        throwIfStopped(signal);
      };
      signal?.addEventListener('abort', stop, { once: true });
      try {
        return await work(trx, next);
      } finally {
        signal?.removeEventListener('abort', stop);
        if (cancelling) {
          await cancelling.catch(async () => {
            // Sent or not? Nobody knows: this connection must not serve anybody else.
            // (ROLLBACK first: a failed transaction refuses everything else.)
            await sql`ROLLBACK`.execute(trx).catch(() => {});
            await sql`SELECT pg_terminate_backend(pg_backend_pid())`.execute(trx).catch(() => {});
          });
        }
        throwIfStopped(signal);
      }
    });
  } catch (err) {
    if (signal?.aborted) throw err instanceof QueryStoppedError ? err : new QueryStoppedError({ cause: err });
    throw err;
  }
}
