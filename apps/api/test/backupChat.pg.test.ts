// A backup of the team chat on a real PostgreSQL: people write while it is made, and its files are far larger than what
// it may hold in memory. PGlite has one connection, and lives in the memory measured here.
// Skipped unless PLIMAIL_TEST_DATABASE_URL is set; the Lab workflow sets it. See test/README.md.
import { randomBytes, randomUUID } from 'node:crypto';
import { createLogger } from '@plimail/core';
import { sql } from 'kysely';
import { afterAll, describe, expect, it } from 'vitest';
import { restoreLimits } from '../src/backup/archive.ts';
import { buildBackup } from '../src/backup/export.ts';
import { executeRestore, instanceState, openBackup, planHashOf } from '../src/backup/restore.ts';
import { readStaged, StageWriter } from '../src/backup/stage.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';

const url = testDatabaseUrl();
const [a, b]: TestDb[] = url ? [await createTestDb(), await createTestDb()] : [];
const KEY = 'aa'.repeat(32);
const PASSPHRASE = 'correct horse battery staple';
const MB = 1024 * 1024;
/** The throwaway server is small (its data is in memory): `BACKUP_TEST_FILES=40` for the large one. */
const FILES = Number(process.env.BACKUP_TEST_FILES ?? 4);
const FILE_MB = 10;
/** Files and slices waiting for the garbage collector included: 90 to 190 MB measured, for a file of 122 MB as of 402. */
const MOST_MB = 280;

afterAll(async () => {
  await a?.close();
  await b?.close();
});

async function world(t: TestDb) {
  const [user, org, conv] = [randomUUID(), randomUUID(), randomUUID()];
  const q = (text: string, values: unknown[] = []) => t.pool.query(text, values);
  await q(`INSERT INTO users (id, username, is_admin, password_hash) VALUES ($1, 'rox', true, 'h')`, [user]);
  await q(`INSERT INTO chat_orgs (id, name) VALUES ($1, 'Acme')`, [org]);
  await q(`INSERT INTO chat_org_members (org_id, user_id, role) VALUES ($1, $2, 'admin')`, [org, user]);
  await q(`INSERT INTO chat_conversations (id, org_id, kind, name) VALUES ($1, $2, 'team', 't')`, [
    conv,
    org,
  ]);
  await q(
    `INSERT INTO chat_messages (org_id, conversation_id, author_id, author_name, body)
     SELECT $1, $2, $3, 'rox', 'message ' || n || ' ' || repeat(md5(n::text), 8) FROM generate_series(1, 40000) n`,
    [org, conv, user],
  );
  // Noise: neither PostgreSQL nor gzip makes it smaller.
  for (let n = 1; n <= FILES; n++)
    await q(
      `INSERT INTO chat_attachments (org_id, conversation_id, message_id, filename, content_type, size, data)
       SELECT org_id, conversation_id, id, 'f' || seq, 'application/zip', octet_length($1::bytea), $1::bytea
       FROM chat_messages WHERE seq = $2`,
      [randomBytes(FILE_MB * MB), n],
    );
  return { user, org, conv, q };
}

/** The most memory outside and inside the heap `work` takes beyond what was there, in MB. */
async function peak<T>(work: () => Promise<T>): Promise<{ result: T; mb: number }> {
  const used = () => {
    const m = process.memoryUsage();
    return m.heapUsed + m.external;
  };
  const before = used();
  let most = before;
  const timer = setInterval(() => {
    most = Math.max(most, used());
  }, 5);
  try {
    const result = await work();
    return { result, mb: Math.round((most - before) / MB) };
  } finally {
    clearInterval(timer);
  }
}

describe.skipIf(!url)('a backup of a large team chat, while people write', () => {
  it('is one moment of it, restores whole, and never holds it in memory', async () => {
    const w = await world(a as TestDb);
    let writing = true;
    let written = 0;
    const people = (async () => {
      while (writing) {
        const id = randomUUID();
        const conv = randomUUID();
        // A conversation, its message, a reaction and a reply: a backup of several moments would lack one of them.
        await w.q(`INSERT INTO chat_conversations (id, org_id, kind, name) VALUES ($1, $2, 'team', $3)`, [
          conv,
          w.org,
          `new ${conv}`,
        ]);
        await w.q(
          `INSERT INTO chat_messages (id, org_id, conversation_id, author_id, author_name, body) VALUES ($1, $2, $3, $4, 'rox', 'now')`,
          [id, w.org, conv, w.user],
        );
        await w.q(
          `INSERT INTO chat_reactions (org_id, conversation_id, message_id, user_id, emoji) VALUES ($1, $2, $3, $4, '👍')`,
          [w.org, conv, id, w.user],
        );
        written++;
      }
    })();
    const db = (a as TestDb).db;
    const made = await peak(() =>
      buildBackup(db, {
        encryptionKey: KEY,
        includeSecrets: true,
        passphrase: PASSPHRASE,
        appVersion: '0.0.0',
        log: createLogger({ logLevel: 'silent' }),
        kdfLogN: 10,
      }),
    );
    writing = false;
    await people;
    expect(written).toBeGreaterThan(10);
    const { file, counts } = made.result;
    expect(file.size).toBeGreaterThan(FILES * FILE_MB * MB);
    expect(counts.chatFile).toBe(FILES);
    const total = Number((await w.q('SELECT count(*) AS n FROM chat_messages')).rows[0].n);
    expect(counts.chatMessage).toBeGreaterThanOrEqual(40_000);
    expect(counts.chatMessage).toBeLessThan(total);

    const other = b as TestDb;
    const limits = restoreLimits(512 * MB);
    const back = await peak(async () => {
      const stage = new StageWriter(other.db);
      for await (const chunk of readStaged(db, file)) await stage.write(chunk);
      const staged = await stage.end();
      expect(staged.sha256).toBe(file.sha256);
      const backup = await openBackup(other.db, staged, PASSPHRASE, limits);
      const planHash = planHashOf(backup, await instanceState(other.db));
      return executeRestore(other.db, backup, { encryptionKey: KEY, planHash });
    });
    const sums = async (t: TestDb, where = '') =>
      (
        await sql<{ s: string }>`
          SELECT md5(string_agg(id::text || md5(data), '' ORDER BY id)) AS s FROM chat_attachments ${sql.raw(where)}`.execute(
          t.db,
        )
      ).rows[0]?.s;
    expect(await sums(other)).toBe(await sums(a as TestDb));
    expect(Number((await other.pool.query('SELECT count(*) AS n FROM chat_messages')).rows[0].n)).toBe(
      counts.chatMessage,
    );
    const { rows: alone } = await other.pool.query(
      `SELECT 1 FROM chat_conversations c WHERE name LIKE 'new %' AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id AND m.author_id IS NOT NULL)`,
    );
    expect(alone).toHaveLength(0);
    console.log(
      `file ${Math.round(file.size / MB)} MB, peak of the backup ${made.mb} MB, of the restore ${back.mb} MB`,
    );
    // Says nothing below: a small file held whole would pass.
    expect(made.mb).toBeLessThan(MOST_MB);
    expect(back.mb).toBeLessThan(MOST_MB);
  }, 600_000);
});
