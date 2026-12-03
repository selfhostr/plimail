import { createServer, type Server, type Socket } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import type { DB } from '@plimail/core';
import { Kysely, sql } from 'kysely';
import { PGliteDialect } from 'kysely-pglite-dialect';
import { afterEach, describe, expect, it } from 'vitest';
import {
  openSchemaCheckDb,
  readOnly,
  runSchemaCheck,
  SCHEMA_CHECK_CONNECT_TIMEOUT_MS,
  schemaCheckPoolConfig,
} from './baseline.ts';

// `--check-config=schema` (main.ts) opens the production database before the cutover: it must not be able to
// write, and an unreachable database must fail fast.

let client: PGlite | undefined;
afterEach(async () => {
  await client?.close();
  client = undefined;
});

function pglite(log?: (sql: string) => void) {
  client = new PGlite();
  return new Kysely<DB>({
    dialect: new PGliteDialect(client),
    log: log ? (event) => log(event.query.sql) : undefined,
  });
}

const silent = { stdout: () => {}, stderr: () => {} };

describe('readOnly', () => {
  it('lets reads through and makes Postgres refuse any write inside', async () => {
    const db = pglite();
    await sql`CREATE TABLE t (x int)`.execute(db);
    expect(await readOnly(db, async (trx) => (await sql`SELECT 1 AS one`.execute(trx)).rows)).toEqual([
      { one: 1 },
    ]);
    await expect(readOnly(db, (trx) => sql`INSERT INTO t VALUES (1)`.execute(trx))).rejects.toThrow(
      /read-only transaction/,
    );
    await expect(readOnly(db, (trx) => sql`CREATE TABLE u (x int)`.execute(trx))).rejects.toThrow(
      /read-only transaction/,
    );
    expect((await sql<{ n: number }>`SELECT count(*)::int AS n FROM t`.execute(db)).rows[0]?.n).toBe(0);
  });
});

describe('runSchemaCheck', () => {
  it('runs every query inside one read-only transaction', async () => {
    const queries: string[] = [];
    const db = pglite((q) => queries.push(q.trim()));
    await sql`CREATE TABLE users (id int)`.execute(db);
    queries.length = 0;
    expect(await runSchemaCheck(db, silent)).toBe(0);
    expect(queries[0]).toMatch(/^(begin|start transaction)/i);
    expect(queries[1]).toBe('SET TRANSACTION READ ONLY');
    expect(queries.at(-1)).toBe('commit');
    expect(queries.slice(2, -1).filter((q) => /^(begin|start transaction|commit)/i.test(q))).toEqual([]);
    expect(queries.length).toBeGreaterThan(3);
  });
});

describe('the check-mode pool', () => {
  it('opens read-only sessions with a 10 s connect timeout', () => {
    expect(SCHEMA_CHECK_CONNECT_TIMEOUT_MS).toBe(10_000);
    expect(schemaCheckPoolConfig('postgres://u:p@db/x', SCHEMA_CHECK_CONNECT_TIMEOUT_MS)).toEqual({
      connectionString: 'postgres://u:p@db/x',
      max: 1,
      connectionTimeoutMillis: 10_000,
      options: '-c default_transaction_read_only=on',
    });
  });

  async function listen(onSocket: (s: Socket) => void): Promise<{ server: Server; port: number }> {
    const server = createServer(onSocket);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('no port');
    return { server, port: address.port };
  }

  it('fails at once on a closed port', async () => {
    const { server, port } = await listen(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const { db, pool } = openSchemaCheckDb(`postgres://u:p@127.0.0.1:${port}/x`, 2_000);
    const started = Date.now();
    await expect(runSchemaCheck(db, silent)).rejects.toThrow(/ECONNREFUSED/);
    expect(Date.now() - started).toBeLessThan(2_000);
    await pool.end();
  });

  it('gives up after the connect timeout on a database that never answers', async () => {
    const sockets: Socket[] = [];
    const { server, port } = await listen((s) => {
      sockets.push(s); // accepts the TCP connection, never answers the startup message
    });
    const { db, pool } = openSchemaCheckDb(`postgres://u:p@127.0.0.1:${port}/x`, 300);
    const started = Date.now();
    await expect(runSchemaCheck(db, silent)).rejects.toThrow(/timeout/i);
    expect(Date.now() - started).toBeLessThan(3_000);
    await pool.end();
    for (const s of sockets) s.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
