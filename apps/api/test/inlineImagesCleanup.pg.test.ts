// The daily removal of unused images (src/mail/inlineImagesCleanup.ts), race by race, on a real PostgreSQL.
import { compactHtml, saveInlineImages } from '@plimail/mime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BACKFILL_KEY } from '../src/mail/inlineImagesBackfill.ts';
import { CLEANUP_LOCK_KEY, removeUnusedInlineImages } from '../src/mail/inlineImagesCleanup.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { addMessage, bodyWith, seedAccount, silentLog } from './inlineImages.fixtures.ts';

const LOW = '00000000-0000-4000-8000-000000000000';
const MID = '00000000-0000-4000-8000-000000000005';
const HIGH = 'ffffffff-0000-4000-8000-000000000001';
const KNOWN_BODY_COLUMNS = [
  'chat_messages.body',
  'mail_autoreply_settings.body_html',
  'mail_autoreply_settings.body_text',
  'messages.body_html',
  'messages.body_text',
  'signatures.html',
];
const FAST = { pauseMs: 0, batch: 1 };

describe.skipIf(!testDatabaseUrl())('inline images cleanup (postgres)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb({ backend: 'postgres' });
    await seedAccount(t);
  }, 60_000);
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.pool.query('DELETE FROM messages');
    await t.pool.query('DELETE FROM mail_inline_images');
    await t.pool.query(
      `INSERT INTO system_settings (key, value) VALUES ($1, '{"cursor":null,"done_at":"2026-01-01T00:00:00Z"}')
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [BACKFILL_KEY],
    );
  });

  /** An image stored the way a body does it, `age` ago; returns the body that names it. */
  async function store(seed: number, age: string): Promise<{ hash: string; html: string }> {
    const { html, images } = compactHtml(bodyWith(seed));
    await saveInlineImages(t.db, images);
    const hash = (images[0] as { hash: string }).hash;
    await t.pool.query(
      "UPDATE mail_inline_images SET used_at = now() - $1::interval WHERE hash = decode($2, 'hex')",
      [age, hash],
    );
    return { hash, html };
  }
  const left = async () =>
    (await t.pool.query("SELECT encode(hash, 'hex') AS h FROM mail_inline_images ORDER BY h")).rows.map(
      (r) => r.h as string,
    );
  const run = (opts = {}) => removeUnusedInlineImages(t.db, silentLog(), { ...FAST, ...opts });

  it('deletes the old image no body names and keeps the others', async () => {
    const orphan = await store(1, '8 days');
    const used = await store(2, '30 days');
    const fresh = await store(3, '1 day');
    await addMessage(t, used.html);
    const res = await run();
    expect(res).toMatchObject({ state: 'done', deleted: 1 });
    expect(await left()).toEqual([used.hash, fresh.hash].sort());
    expect(await left()).not.toContain(orphan.hash);
  });

  it('does nothing before the conversion of the old bodies is finished', async () => {
    const orphan = await store(1, '30 days');
    await t.pool.query('DELETE FROM system_settings WHERE key = $1', [BACKFILL_KEY]);
    expect((await run()).state).toBe('skipped-backfill');
    expect(await left()).toEqual([orphan.hash]);
    await t.pool.query(
      `INSERT INTO system_settings (key, value) VALUES ($1, '{"cursor":"x","done_at":null}')`,
      [BACKFILL_KEY],
    );
    expect((await run()).state).toBe('skipped-backfill');
    expect(await left()).toEqual([orphan.hash]);
  });

  it('keeps an image whose body was moved to a part of the scan already read', async () => {
    const img = await store(1, '30 days');
    await addMessage(t, '<p>a</p>', { id: MID, uid: 1 });
    await addMessage(t, img.html, { id: HIGH, uid: 2 });
    const res = await run({
      afterBatch: async (n: number) => {
        if (n !== 1) return;
        // what a move does: the row leaves and comes back under a new id, in one transaction
        await t.pool.query(
          `WITH gone AS (DELETE FROM messages WHERE id = $1 RETURNING *)
           INSERT INTO messages (id, account_id, uid, folder, message_id, body_html)
           SELECT $2, account_id, 3, 'Archive', message_id, body_html FROM gone`,
          [HIGH, LOW],
        );
      },
    });
    expect(res).toMatchObject({ state: 'done', deleted: 0 });
    expect(await left()).toEqual([img.hash]);
  });

  it('keeps an image whose body was copied to a part of the scan already read', async () => {
    const img = await store(1, '30 days');
    await addMessage(t, '<p>a</p>', { id: MID, uid: 1 });
    await addMessage(t, img.html, { id: HIGH, uid: 2 });
    const res = await run({
      afterBatch: async (n: number) => {
        if (n !== 1) return;
        await t.pool.query(
          `INSERT INTO messages (id, account_id, uid, folder, message_id, body_html)
           SELECT $2, account_id, 3, 'Archive', message_id, body_html FROM messages WHERE id = $1`,
          [HIGH, LOW],
        );
        await t.pool.query('DELETE FROM messages WHERE id = $1', [HIGH]); // the original is gone too
      },
    });
    expect(res.deleted).toBe(0);
    expect(await left()).toEqual([img.hash]);
  });

  it('keeps an image a body started to name during the scan, in place', async () => {
    const img = await store(1, '30 days');
    await addMessage(t, '<p>a</p>', { id: LOW, uid: 1 });
    await addMessage(t, '<p>b</p>', { id: MID, uid: 2 });
    const res = await run({
      afterBatch: async (n: number) => {
        if (n === 1) await t.pool.query('UPDATE messages SET body_html = $1 WHERE id = $2', [img.html, LOW]);
      },
    });
    expect(res.deleted).toBe(0);
    expect(await left()).toEqual([img.hash]);
  });

  it('keeps an image stored again between the scan and the delete (used_at is checked in the DELETE)', async () => {
    const img = await store(1, '30 days');
    const res = await run({
      beforeDelete: async () => {
        await saveInlineImages(t.db, compactHtml(bodyWith(1)).images);
      },
    });
    expect(res.deleted).toBe(0);
    expect(await left()).toEqual([img.hash]);
  });

  it('waits for a store in flight and then keeps the image', async () => {
    const img = await store(1, '30 days');
    const pg = t.pool as unknown as { connect(): Promise<any> };
    const writer = await pg.connect();
    try {
      const res = await run({
        beforeDelete: async () => {
          await writer.query('BEGIN');
          await writer.query("UPDATE mail_inline_images SET used_at = now() WHERE hash = decode($1, 'hex')", [
            img.hash,
          ]);
          setTimeout(() => void writer.query('COMMIT'), 400);
        },
      });
      expect(res.deleted).toBe(0);
      expect(await left()).toEqual([img.hash]);
    } finally {
      writer.release();
    }
  });

  it('deletes nothing when a batch of the scan fails', async () => {
    await store(1, '30 days');
    await store(2, '30 days');
    await addMessage(t, '<p>a</p>', { uid: 1 });
    await addMessage(t, '<p>b</p>', { uid: 2 });
    const log = silentLog();
    const res = await removeUnusedInlineImages(t.db, log, {
      ...FAST,
      afterBatch: async (n) => {
        if (n === 2) throw new Error('connection lost');
      },
    });
    expect(res.state).toBe('failed');
    expect(await left()).toHaveLength(2);
    expect(log.lines.some((l) => l.level === 'error')).toBe(true);
  });

  it('deletes nothing when the app stops it during the scan', async () => {
    await store(1, '30 days');
    await addMessage(t, '<p>a</p>', { uid: 1 });
    await addMessage(t, '<p>b</p>', { uid: 2 });
    const controller = new AbortController();
    const res = await run({ signal: controller.signal, afterBatch: async () => controller.abort() });
    expect(res).toMatchObject({ state: 'stopped', deleted: 0 });
    expect(await left()).toHaveLength(1);
  });

  it('lets one pass run at a time', async () => {
    await store(1, '30 days');
    const pg = t.pool as unknown as { connect(): Promise<any> };
    const other = await pg.connect();
    try {
      await other.query('SELECT pg_advisory_lock($1)', [CLEANUP_LOCK_KEY]);
      expect((await run()).state).toBe('skipped-busy');
      expect(await left()).toHaveLength(1);
    } finally {
      await other.query('SELECT pg_advisory_unlock($1)', [CLEANUP_LOCK_KEY]);
      other.release();
    }
  });

  it('knows every column that can hold a stored body (a new one must be scanned or ruled out here)', async () => {
    const { rows } = await t.pool.query(
      `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
        WHERE table_schema = 'public' AND data_type IN ('text', 'character varying', 'jsonb', 'bytea')
          AND (column_name ILIKE '%html%' OR column_name ILIKE '%body%')
        ORDER BY 1`,
    );
    // messages.body_html is the only column the jobs scan. The others are text a person typed or an encrypted payload,
    // never a copy of a stored body (a body leaves `messages` expanded, as whole HTML).
    expect(rows.map((r) => r.c)).toEqual(KNOWN_BODY_COLUMNS);
  });
});
