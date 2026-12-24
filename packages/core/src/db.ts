import { AsyncLocalStorage } from 'node:async_hooks';
import { Kysely, PostgresDialect, type PostgresPool } from 'kysely';
import pg from 'pg';
import { FairSlots, ServerBusyError, SlotTimeoutError } from './budget.ts';
import type { Config } from './config.ts';
import type { DB } from './db.types.ts';
import type { Logger } from './logger.ts';
import { type CancelBackend, setCanceller } from './stoppable.ts';

export type { DB } from './db.types.ts';
export type Database = Kysely<DB>;

/** How long a request waits for a free connection before it fails, instead of queueing without bound. */
export const CONNECT_TIMEOUT_MS = 10_000;

/** What pg-pool says when no connection came free in CONNECT_TIMEOUT_MS. */
const POOL_TIMEOUT = 'timeout exceeded when trying to connect';

export type PoolConfig = Pick<Config, 'databaseUrl'> &
  Partial<Pick<Config, 'dbPoolMax' | 'dbStatementTimeoutMs'>>;

/** The options given to `pg.Pool`: exported for the test. */
export function poolOptions(config: PoolConfig): pg.PoolConfig {
  return {
    connectionString: config.databaseUrl,
    max: config.dbPoolMax ?? 10,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    // Set on each connection at start. Migrations lift it for their transaction (`SET LOCAL`), the search
    // index build for its connection (buildConcurrentIndexes puts it back); a query
    // that needs a shorter one (search) sets its own with `set_config(..., true)`.
    ...(config.dbStatementTimeoutMs ? { statement_timeout: config.dbStatementTimeoutMs } : {}),
  };
}

/** Builds the pool and attaches the error listener: an idle client dying must be logged, not crash the process. */
export function createPool(config: PoolConfig, log: Logger): pg.Pool {
  const pool = new pg.Pool(poolOptions(config));
  pool.on('error', (err) => {
    log.error({ err }, 'postgres pool error');
  });
  // A client in use has no 'error' listener of the pool (it is taken off at checkout): the connection of a job
  // that holds one (a restart of Postgres) would be an uncaught exception. One listener per client, for its whole
  // life. While it is idle the pool's own listener logs, so this one stays silent then (two listeners).
  pool.on('connect', (client) => {
    client.on('error', (err) => {
      if (client.listenerCount('error') > 1) return;
      log.error({ err }, 'postgres client error');
    });
  });
  return pool;
}

/** A request of a signed-in user, while it runs. */
type UserWork = { owner: string; held: number; over: boolean; refused: boolean };
const userWork = new AsyncLocalStorage<UserWork>();

/**
 * Runs `work` (one request) for a user: the connections it takes count as his until it ends (see shareConnections).
 * What it leaves running afterwards (a timer it armed, a job it started) counts for nobody, like the process's own work.
 * `onBusy` is called once at the end when one of its queries was refused a connection (ServerBusyError), whatever
 * the request made of it.
 */
export async function asUser<T>(owner: string, work: () => Promise<T>, onBusy?: () => void): Promise<T> {
  const mine: UserWork = { owner, held: 0, over: false, refused: false };
  try {
    return await userWork.run(mine, work);
  } finally {
    mine.over = true;
    if (mine.refused) onBusy?.();
  }
}

/**
 * The pool, with a place in line per user: slow queries of one user (a large mailbox, a deep page) hold at most a few
 * connections, and the requests of the others, the sync and the background jobs keep the rest. A request that holds a
 * connection and needs a second one (a query inside a transaction) takes it from places of their own, so requests that
 * wait for each other's connection cannot happen. A request that waited `waitMs` gets ServerBusyError.
 */
export function shareConnections(
  pool: Pick<pg.Pool, 'connect' | 'end' | 'options'>,
  max: number,
  waitMs = CONNECT_TIMEOUT_MS,
): PostgresPool & { connect(): Promise<pg.PoolClient> } {
  const part = (share: number) => Math.max(1, Math.floor(max * share));
  const first = new FairSlots({ total: Math.max(1, max - part(0.3)), perOwner: part(0.3) });
  const second = new FairSlots({ total: part(0.2), perOwner: part(0.1) });
  return {
    async connect() {
      const work = userWork.getStore();
      if (!work || work.over) return pool.connect();
      const busy = (err: unknown) => {
        work.refused = true;
        return new ServerBusyError({ cause: err });
      };
      const free = await (work.held > 0 ? second : first).acquire(work.owner, waitMs).catch((err) => {
        throw err instanceof SlotTimeoutError ? busy(err) : err;
      });
      let client: pg.PoolClient;
      try {
        client = await pool.connect();
      } catch (err) {
        free();
        // The pool's own wait (connectionTimeoutMillis) has no code, only this text. A database that is down does not
        // come here: it stays an error.
        throw err instanceof Error && err.message === POOL_TIMEOUT ? busy(err) : err;
      }
      work.held++;
      // Set anew by the pool at every checkout.
      const release = client.release;
      client.release = (err) => {
        work.held--;
        free();
        client.release = release;
        release.call(client, err);
      };
      return client;
    },
    end: () => pool.end(),
    // kysely opens a connection of its own with these to cancel a query
    options: pool.options,
    Client: (pool as { Client?: PostgresPool['Client'] }).Client,
  };
}

export function createDb(config: PoolConfig, log: Logger): { db: Database; pool: pg.Pool } {
  const pool = createPool(config, log);
  const shared = shareConnections(pool, poolOptions(config).max ?? 10);
  const canceller = createCanceller(config, log);
  const ends = { ...shared, end: () => Promise.all([shared.end(), canceller.end()]).then(() => {}) };
  const db = new Kysely<DB>({ dialect: new PostgresDialect({ pool: ends }) });
  setCanceller(db, canceller.cancel);
  return { db, pool };
}

/**
 * The connection that cancels queries (stoppable.ts): one of its own, opened when needed and closed after 10 quiet
 * seconds, because the pool may be full of the very queries to cancel. When it fails the query meets its timeout.
 */
function createCanceller(config: PoolConfig, log: Logger): { cancel: CancelBackend; end(): Promise<void> } {
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    max: 1,
    connectionTimeoutMillis: 2_000,
    query_timeout: 2_000,
    idleTimeoutMillis: 10_000,
    allowExitOnIdle: true,
  });
  pool.on('error', (err) => log.warn({ err }, 'postgres: the connection that cancels queries was lost'));
  return {
    cancel: async (pid) => {
      try {
        await pool.query('SELECT pg_cancel_backend($1)', [pid]);
      } catch (err) {
        log.warn({ err }, 'postgres: a query was not cancelled, its timeout will end it');
        throw err;
      }
    },
    end: () => pool.end(),
  };
}
