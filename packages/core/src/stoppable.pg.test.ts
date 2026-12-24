// Stopping a query in PostgreSQL, and never the one that comes next on the same connection.
import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { asUser, createDb, type Database } from './db.ts';
import { createLogger } from './logger.ts';
import { QueryStoppedError, setCanceller, stoppable } from './stoppable.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const log = createLogger({ logLevel: 'silent' });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!url)('stoppable (postgres)', () => {
  const opened: Database[] = [];
  const open = (max: number) => {
    const made = createDb({ databaseUrl: url as string, dbPoolMax: max }, log);
    opened.push(made.db);
    return made;
  };
  afterAll(async () => {
    for (const db of opened) await db.destroy().catch(() => {});
  });
  const sleeping = async (db: Database, mark: string) =>
    (
      await sql<{ n: number }>`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE state = 'active' AND pid <> pg_backend_pid() AND query LIKE ${`%${mark}%`}`.execute(db)
    ).rows[0]?.n;

  it('ends a long query at once in PostgreSQL, even with the pool full of them', async () => {
    const { db } = open(4);
    const look = open(1).db;
    const stops = Array.from({ length: 4 }, () => new AbortController());
    const runs = stops.map((s) =>
      stoppable(db, { signal: s.signal, timeoutMs: 20_000 }, (trx) =>
        sql`SELECT pg_sleep(15) /* longone */`.execute(trx),
      ).catch((e) => e),
    );
    await expect.poll(() => sleeping(look, 'longone')).toBe(4);
    const from = performance.now();
    for (const s of stops) s.abort();
    for (const r of await Promise.all(runs)) expect(r).toBeInstanceOf(QueryStoppedError);
    expect(performance.now() - from).toBeLessThan(1_000);
    expect(await sleeping(look, 'longone')).toBe(0);
    // the connections are good: nothing is left of the transactions
    await Promise.all(stops.map(() => sql`SELECT pg_sleep(0.01)`.execute(db)));
  });

  it('never cancels the query that follows on the same connection, whenever the stop comes', async () => {
    // one connection: what follows a stopped query always runs where it ran
    const { db } = open(1);
    const seen = { stopped: 0, finished: 0 };
    // At least so many, and on until both ends were seen often enough: on a busy machine few queries end in time.
    const enough = () => seen.stopped > 200 && seen.finished > 50;
    for (let i = 0; i < 1_500 || (!enough() && i < 20_000); i++) {
      const stop = new AbortController();
      const run = stoppable(db, { signal: stop.signal, timeoutMs: 5_000 }, (trx) =>
        sql`SELECT pg_sleep(0.001)`.execute(trx),
      ).then(
        () => seen.finished++,
        (err) => {
          if (!(err instanceof QueryStoppedError)) throw err;
          seen.stopped++;
        },
      );
      // in line for the connection already
      const innocent = sql<{ i: number }>`SELECT ${i}::int AS i, pg_sleep(0.0005)`.execute(db);
      const at = Math.random() * (i % 4 === 0 ? 30 : 3);
      if (at < 1) setImmediate(() => stop.abort());
      else setTimeout(() => stop.abort(), at);
      await run;
      expect((await innocent).rows[0]?.i).toBe(i);
    }
    // the stop came before, during and after the query, or this proves nothing
    expect(seen.stopped).toBeGreaterThan(200);
    expect(seen.finished).toBeGreaterThan(50);
  }, 60_000);

  it('gives up the connection when nobody knows whether the cancel was sent', async () => {
    const { db } = open(1);
    const pid = async () =>
      (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db)).rows[0]?.pid;
    const before = await pid();
    setCanceller(db, async () => {
      throw new Error('lost');
    });
    const stop = new AbortController();
    const run = stoppable(db, { signal: stop.signal, timeoutMs: 300 }, (trx) =>
      sql`SELECT pg_sleep(5)`.execute(trx),
    ).catch((e) => e);
    await pause(100);
    stop.abort();
    // the timeout is the net
    expect(await run).toBeInstanceOf(QueryStoppedError);
    expect(await pid()).not.toBe(before);
  });

  it('a stop while it waits for its connection runs nothing, and its place goes on', async () => {
    const { db } = open(10);
    const stop = new AbortController();
    const three = Array.from({ length: 3 }, () => asUser('u', () => sql`SELECT pg_sleep(0.3)`.execute(db)));
    let ran = false;
    const waiting = asUser('u', () =>
      stoppable(db, { signal: stop.signal, timeoutMs: 5_000 }, async () => {
        ran = true;
      }),
    ).catch((e) => e);
    await pause(50);
    stop.abort();
    expect(await waiting).toBeInstanceOf(QueryStoppedError);
    expect(ran).toBe(false);
    await Promise.all(three);
    await asUser('u', () => sql`SELECT 1`.execute(db));
  });

  it('a timeout is not a stop', async () => {
    const { db } = open(1);
    const never = new AbortController();
    const err = await stoppable(db, { signal: never.signal, timeoutMs: 50 }, (trx) =>
      sql`SELECT pg_sleep(5)`.execute(trx),
    ).catch((e) => e);
    expect(err).toMatchObject({ code: '57014' });
    expect(err).not.toBeInstanceOf(QueryStoppedError);
  });

  it('has one time for all its statements, and looks for a stop before each', async () => {
    const { db } = open(1);
    const nap = (trx: Database) => sql`SELECT pg_sleep(0.12)`.execute(trx);
    const from = performance.now();
    const err = await stoppable(db, { timeoutMs: 300 }, async (trx, next) => {
      for (let i = 0; i < 20; i++) {
        await next();
        await nap(trx);
      }
    }).catch((e) => e);
    expect(err).toMatchObject({ code: '57014' });
    expect(performance.now() - from).toBeLessThan(600);

    // stopped between two statements, when there is no query to cancel
    const stop = new AbortController();
    let steps = 0;
    const stopped = await stoppable(db, { signal: stop.signal, timeoutMs: 5_000 }, async (_trx, next) => {
      await next();
      steps++;
      stop.abort();
      await next();
      steps++;
    }).catch((e) => e);
    expect(stopped).toBeInstanceOf(QueryStoppedError);
    expect(steps).toBe(1);
    await sql`SELECT 1`.execute(db);
  });
});
