// The index on the recipients (`to:`), added to a server that lives without it: what a build that stops, fails or meets
// another one leaves, what the version before makes of it, and what a search finds meanwhile. Each case has a database
// of its own, on a real PostgreSQL.
import { spawn } from 'node:child_process';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createDb } from './db.ts';
import {
  buildConcurrentIndexes,
  CORE_MIGRATIONS,
  type ConcurrentIndex,
  IndexBuildStopped,
  SEARCH_INDEXES,
} from './migrations.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child: () => silent,
} as never;
const NAME = 'idx_messages_search_recipients';
const recipients = SEARCH_INDEXES.find((ix) => ix.name === NAME) as ConcurrentIndex;
/** What the version before builds. */
const before = SEARCH_INDEXES.filter((ix) => ix.name !== NAME);

// No autovacuum: it would hide an ANALYZE that was not made.
const MESSAGES = `CREATE TABLE messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), uid int, subject text,
  from_name text, from_email text, to_addresses jsonb, cc_addresses jsonb, snippet text, body_text text,
  date timestamptz, is_read boolean DEFAULT false, is_deleted boolean NOT NULL DEFAULT false)
  WITH (autovacuum_enabled = false)`;
const FIND = `SELECT uid FROM messages WHERE is_deleted = false AND
  public.plimail_search_recipients(to_addresses, cc_addresses) LIKE '%lea@client%' ORDER BY uid`;

describe.skipIf(!url)('the index on the recipients (postgres)', () => {
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  const names: string[] = [];
  const opened: { destroy(): Promise<void> }[] = [];

  async function server(tag: string, rows = 2_000) {
    const name = `plimail_rcpt_${tag}_${process.pid}_${Date.now()}`;
    await admin.query(`CREATE DATABASE ${name}`);
    names.push(name);
    const u = new URL(url as string);
    u.pathname = `/${name}`;
    const { db, pool } = createDb({ databaseUrl: u.toString() }, silent);
    opened.push(db);
    await pool.query(MESSAGES);
    for (const s of CORE_MIGRATIONS.find((m) => m.name.endsWith('_search_functions'))?.statements ?? [])
      await pool.query(s);
    await pool.query(
      `INSERT INTO messages (uid, subject, to_addresses, cc_addresses, date)
       SELECT g, 'm' || g, jsonb_build_array(jsonb_build_object('name', 'N' || g,
           'email', CASE WHEN g % 500 = 0 THEN 'Léa@Client.test' ELSE 'p' || g || '@x.test' END)),
         CASE WHEN g % 700 = 0 THEN '[{"email":"lea@client.test"}]'::jsonb END, now()
       FROM generate_series(1, $1::int) g`,
      [rows],
    );
    const state = async () => {
      const r = await pool.query(
        `SELECT i.indisvalid AS valid, c.oid::int AS oid, obj_description(c.oid, 'pg_class') IS NOT NULL AS stamped
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname LIKE '${NAME}%'`,
      );
      return r.rows as { valid: boolean; oid: number; stamped: boolean }[];
    };
    const find = async () => (await pool.query(FIND)).rows.map((r) => r.uid as number);
    const uses = async () =>
      (await pool.query(`EXPLAIN ${FIND}`)).rows.some((r) => String(r['QUERY PLAN']).includes(NAME));
    const building = async () =>
      (
        await pool.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
          AND state = 'active' AND query LIKE 'CREATE INDEX CONCURRENTLY%${NAME}%'`)
      ).rows[0].n as number;
    /** Reading the recipients of a mail takes 10 ms: the build lasts, and can be stopped in the middle. */
    const slowly = async () => {
      await pool.query(
        'ALTER FUNCTION public.plimail_search_recipients(jsonb, jsonb) RENAME TO recipients_kept',
      );
      await pool.query(`CREATE FUNCTION public.plimail_search_recipients(to_addresses jsonb, cc_addresses jsonb)
        RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$ BEGIN PERFORM pg_sleep(0.01);
        RETURN public.recipients_kept(to_addresses, cc_addresses); END $$`);
    };
    const asItWas = () =>
      pool.query(`CREATE OR REPLACE FUNCTION public.plimail_search_recipients(to_addresses jsonb, cc_addresses jsonb)
        RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$ BEGIN
        RETURN public.recipients_kept(to_addresses, cc_addresses); END $$`);
    return { url: u, db, pool, state, find, uses, building, slowly, asItWas };
  }
  type Server = Awaited<ReturnType<typeof server>>;

  /** What a server does all day, whatever became of the index: mail in, flags, a deletion, mail of odd shapes. */
  async function works(s: Server) {
    const [uid] = (
      await s.pool.query(`INSERT INTO messages (uid, to_addresses, date)
        VALUES ((SELECT max(uid) + 1 FROM messages), '[{"name":"Lea","email":"lea@client.test"}]', now()) RETURNING uid`)
    ).rows.map((r) => r.uid as number);
    await s.pool.query(`UPDATE messages SET is_read = true WHERE uid = $1`, [uid]);
    expect(await s.find()).toContain(uid);
    await s.pool.query('DELETE FROM messages WHERE uid = $1', [uid]);
    for (const odd of ['null', '{}', '"text"', '[1, null, "x", {"email": null}]'])
      await s.pool.query('INSERT INTO messages (uid, to_addresses, date) VALUES (-1, $1, now())', [odd]);
    await s.pool.query(`INSERT INTO messages (uid, to_addresses, date) SELECT -1, jsonb_agg(jsonb_build_object(
      'name', 'Person ' || n, 'email', md5(n::text) || '@example.org')), now() FROM generate_series(1, 5000) n`);
    await s.pool.query('DELETE FROM messages WHERE uid = -1');
  }

  const until = async (met: () => Promise<boolean>) => {
    for (let i = 0; i < 200; i++) {
      if (await met()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('waited too long');
  };

  afterAll(async () => {
    for (const db of opened) await db.destroy();
    for (const name of names) await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  }, 60_000);

  it('is added to a server that has the others: they stay as they are, the search finds the same, by the index', async () => {
    const s = await server('added', 20_000);
    await buildConcurrentIndexes(s.db, before);
    const others = async () =>
      (
        await s.pool.query(`SELECT string_agg(oid::text, ',' ORDER BY relname) AS o FROM pg_class
        WHERE relname LIKE 'idx_messages_search%' AND relname <> '${NAME}'`)
      ).rows[0].o;
    const kept = await others();
    const found = await s.find();
    expect(found.length).toBeGreaterThan(40);
    expect(await s.uses()).toBe(false);
    expect(await buildConcurrentIndexes(s.db)).toEqual([NAME]);
    expect(await others()).toBe(kept);
    expect(await s.uses()).toBe(true);
    expect(await s.find()).toEqual(found);
    await works(s);
    expect(await buildConcurrentIndexes(s.db)).toEqual([]);
  }, 60_000);

  it('mail comes in and is searched the old way while it is built; a stop leaves it invalid, the next start builds it', async () => {
    const s = await server('stop');
    await buildConcurrentIndexes(s.db, before);
    const found = await s.find();
    await s.slowly();
    const stop = new AbortController();
    const run = buildConcurrentIndexes(s.db, SEARCH_INDEXES, stop.signal).catch((e: unknown) => e);
    await until(async () => (await s.building()) === 1);
    // a write is not held back by the build
    const from = performance.now();
    await s.pool.query(`UPDATE messages SET is_read = true WHERE uid = 1`);
    await s.pool.query(`INSERT INTO messages (uid, to_addresses, date) VALUES (9999, '[]', now())`);
    expect(performance.now() - from).toBeLessThan(2_000);
    expect(await s.uses()).toBe(false);
    stop.abort();
    const err = await run;
    expect(err).toBeInstanceOf(IndexBuildStopped);
    expect(await s.building()).toBe(0);
    expect((await s.state()).map((x) => [x.valid, x.stamped])).toEqual([[false, false]]);
    await s.asItWas();
    // invalid: kept up by the writes, never read
    expect(await s.uses()).toBe(false);
    expect(await s.find()).toEqual(found);
    await works(s);
    expect(await buildConcurrentIndexes(s.db)).toEqual([NAME]);
    expect((await s.state()).map((x) => [x.valid, x.stamped])).toEqual([[true, true]]);
    expect(await s.find()).toEqual(found);
  }, 60_000);

  it('a process killed in the middle: the orphan build ends by itself, and the next start builds the index', async () => {
    const s = await server('kill');
    const found = await s.find();
    await s.slowly();
    const child = spawn(
      process.execPath,
      [
        new URL('./migrations.pg.child.ts', import.meta.url).pathname,
        s.url.toString(),
        recipients.definition,
        NAME,
      ],
      { stdio: 'ignore' },
    );
    await until(async () => (await s.building()) === 1);
    child.kill('SIGKILL');
    await until(async () => (await s.building()) === 0);
    await s.asItWas();
    expect((await s.state()).every((x) => !x.valid)).toBe(true);
    expect(await s.find()).toEqual(found);
    expect(await buildConcurrentIndexes(s.db, [recipients])).toEqual([NAME]);
    expect((await s.state()).map((x) => [x.valid, x.stamped])).toEqual([[true, true]]);
    expect(await s.find()).toEqual(found);
  }, 60_000);

  it('two processes start together: one builds, the other goes on without waiting', async () => {
    const s = await server('two', 300);
    await s.slowly();
    const other = createDb({ databaseUrl: s.url.toString() }, silent).db;
    opened.push(other);
    const first = buildConcurrentIndexes(s.db, [recipients]);
    await until(async () => (await s.building()) === 1);
    const from = performance.now();
    expect(await buildConcurrentIndexes(other, [recipients])).toBeNull();
    expect(performance.now() - from).toBeLessThan(1_000);
    expect(await first).toEqual([NAME]);
    expect((await s.state()).map((x) => x.valid)).toEqual([true]);
    expect(await buildConcurrentIndexes(other, [recipients])).toEqual([]);
  }, 60_000);

  it('a disk that is full: the others are kept, mail goes on, and the next start with room builds it', async () => {
    const s = await server('full');
    const found = await s.find();
    // what PostgreSQL answers when a file cannot grow, met half way through the build
    await s.pool.query(
      'ALTER FUNCTION public.plimail_search_recipients(jsonb, jsonb) RENAME TO recipients_kept',
    );
    const full = (raise: boolean) =>
      s.pool.query(`CREATE OR REPLACE FUNCTION public.plimail_search_recipients(to_addresses jsonb, cc_addresses jsonb)
        RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$ BEGIN
        IF ${raise} AND to_addresses->0->>'name' = 'N1500' THEN
          RAISE EXCEPTION 'could not extend file: No space left on device' USING ERRCODE = 'disk_full'; END IF;
        RETURN public.recipients_kept(to_addresses, cc_addresses); END $$`);
    await full(true);
    await expect(buildConcurrentIndexes(s.db)).rejects.toMatchObject({ code: '53100' });
    const valid = await s.pool.query(`SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE c.relname LIKE 'idx_messages_search%' AND i.indisvalid`);
    expect(valid.rows.map((r) => r.relname).sort()).toEqual(before.map((ix) => ix.name).sort());
    await full(false);
    expect(await s.uses()).toBe(false);
    expect(await s.find()).toEqual(found);
    await works(s);
    expect(await buildConcurrentIndexes(s.db)).toEqual([NAME]);
    expect(await s.find()).toEqual(found);
  }, 60_000);

  it.each(['finished', 'left invalid'])(
    'back to the version before with the index %s: it starts, works, touches nothing, and the way forward is open',
    async (kind) => {
      const s = await server(kind === 'finished' ? 'back' : 'backinvalid');
      const found = await s.find();
      if (kind === 'finished') await buildConcurrentIndexes(s.db);
      else {
        await buildConcurrentIndexes(s.db, before);
        await s.slowly();
        const stop = new AbortController();
        const run = buildConcurrentIndexes(s.db, SEARCH_INDEXES, stop.signal).catch(() => {});
        await until(async () => (await s.building()) === 1);
        stop.abort();
        await run;
        await s.asItWas();
      }
      const left = await s.state();
      expect(left.map((x) => x.valid)).toEqual([kind === 'finished']);
      expect(await buildConcurrentIndexes(s.db, before)).toEqual([]);
      await works(s);
      expect(await s.find()).toEqual(found);
      expect(await s.state()).toEqual(left);
      // and forward again: a finished index was kept up meanwhile, one that was not is built
      expect(await buildConcurrentIndexes(s.db)).toEqual(kind === 'finished' ? [] : [NAME]);
      expect(await s.find()).toEqual(found);
    },
    60_000,
  );
});
