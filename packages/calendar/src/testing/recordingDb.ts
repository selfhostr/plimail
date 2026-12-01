// Test helper: a Kysely instance on the Postgres dialect whose driver records every compiled query
// and answers with rows chosen by the test, so the SQL the package sends can be checked without a
// database.

import type { Database, DB } from '@plimail/core';
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type QueryResult,
} from 'kysely';

export type Recorded = { sql: string; parameters: readonly unknown[] };

export function recordingDb(answer: (q: Recorded) => unknown[] = () => []): {
  db: Database;
  queries: Recorded[];
} {
  const queries: Recorded[] = [];
  const connection: DatabaseConnection = {
    async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
      const q = { sql: compiled.sql, parameters: compiled.parameters };
      queries.push(q);
      return { rows: answer(q) as R[] };
    },
    // biome-ignore lint/correctness/useYield: streaming is never used by the package
    async *streamQuery() {
      throw new Error('not supported');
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
  return { db, queries };
}
