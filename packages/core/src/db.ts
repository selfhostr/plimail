import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Config } from './config.ts';
import type { DB } from './db.types.ts';
import type { Logger } from './logger.ts';

export type { DB } from './db.types.ts';
export type Database = Kysely<DB>;

/** Builds the pool and attaches the error listener: an idle client dying must be logged, not crash the process. */
export function createPool(config: Pick<Config, 'databaseUrl'>, log: Logger, max = 10): pg.Pool {
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max });
  pool.on('error', (err) => {
    log.error({ err }, 'postgres pool error');
  });
  return pool;
}

export function createDb(config: Pick<Config, 'databaseUrl'>, log: Logger): { db: Database; pool: pg.Pool } {
  const pool = createPool(config, log);
  return { db: new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }), pool };
}
