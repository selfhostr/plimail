import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Config } from './config.ts';
import type { DB } from './db.types.ts';
import type { Logger } from './logger.ts';

export type { DB } from './db.types.ts';
export type Database = Kysely<DB>;

/** How long a request waits for a free connection before it fails, instead of queueing without bound. */
export const CONNECT_TIMEOUT_MS = 10_000;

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

export function createDb(config: PoolConfig, log: Logger): { db: Database; pool: pg.Pool } {
  const pool = createPool(config, log);
  return { db: new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }), pool };
}
