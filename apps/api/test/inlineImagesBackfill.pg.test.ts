// The conversion of the stored bodies (src/mail/inlineImagesBackfill.ts) on a real PostgreSQL: the hooks run other
// queries while a row's transaction is open, which a single-connection PGlite cannot do.
import { expandInlineImages, inlineHashesOf, keepBodySettled, loadInlineImages } from '@plimail/mime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKFILL_KEY,
  BACKFILL_LOCK_KEY,
  backfillDone,
  runInlineImagesBackfill,
  startInlineImagesBackfill,
} from '../src/mail/inlineImagesBackfill.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import {
  addMessage,
  bodyOf,
  bodyWith,
  dataUri,
  seedAccount,
  silentLog,
} from './inlineImages.fixtures.ts';

const FAST = { pauseMs: 0, pausePerMbMs: 0 };

describe.skipIf(!testDatabaseUrl())('inline images backfill (postgres)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb({ backend: 'postgres' });
    await seedAccount(t);
  }, 60_000);
  afterAll(() => t?.close());
  beforeEach(async () => {
    await t.pool.query('DELETE FROM messages');
    await t.pool.query('DELETE FROM mail_inline_images');
    await t.pool.query('DELETE FROM system_settings WHERE key = $1', [BACKFILL_KEY]);
  });

  const changes = async () =>
    (await t.pool.query('SELECT count(*)::int AS n, coalesce(max(seq), 0)::text AS seq FROM sync_changes'))
      .rows[0];

  it('converts a body, keeps every other column, and tells no client', async () => {
    const original = bodyWith(1, 2);
    const id = await addMessage(t, original);
    const before = (await t.pool.query('SELECT * FROM messages WHERE id = $1', [id])).rows[0];
    const syncBefore = await changes();
    const log = silentLog();

    const res = await runInlineImagesBackfill(t.db, log, FAST);

    expect(res).toMatchObject({ state: 'done', converted: 1, images: 2, errors: 0 });
    expect(res.bytesAfter).toBeLessThan(res.bytesBefore / 5);
    const after = (await t.pool.query('SELECT * FROM messages WHERE id = $1', [id])).rows[0];
    expect({ ...after, body_html: null }).toEqual({ ...before, body_html: null });
    expect(after.body_html).not.toContain('data:image');
    const images = await loadInlineImages(t.db, inlineHashesOf(after.body_html));
    expect(images.size).toBe(2);
    expect(expandInlineImages(after.body_html, images)).toEqual({ html: original, missing: [] });
    expect(await changes()).toEqual(syncBefore); // plimail_sync_messages_upd did not fire
    expect(await backfillDone(t.db)).toBe(true);
    const summary = log.lines.filter((l) => l.level === 'info');
    expect(summary).toHaveLength(1);
    expect(summary[0]?.obj).toMatchObject({ converted: 1, images: 2, left: 0 });
  });

  it('stores an image used by several bodies once', async () => {
    for (let i = 0; i < 3; i++) await addMessage(t, bodyWith(7, 10 + i));
    await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM mail_inline_images')).rows[0].n).toBe(4);
  });

  it('leaves what it cannot or need not convert, and says why', async () => {
    const tiny = `<img src="${dataUri(1, 200)}">`.padEnd(3000, ' ');
    const plain = `<p>${'x'.repeat(5000)}</p>`;
    const small = '<p>short</p>';
    const [a, b, c] = await Promise.all([tiny, plain, small].map((h) => addMessage(t, h)));
    const log = silentLog();
    const res = await runInlineImagesBackfill(t.db, log, FAST);
    expect(res).toMatchObject({ state: 'done', converted: 0, noImages: 2, hasReference: 0 });
    expect(await bodyOf(t, a as string)).toBe(tiny);
    expect(await bodyOf(t, b as string)).toBe(plain);
    expect(await bodyOf(t, c as string)).toBe(small);
    expect(log.lines.filter((l) => l.level === 'warn')).toHaveLength(0);
  });

  it('escapes a reference a sender wrote in an old body, exactly once', async () => {
    const unknown = `plimail-inline:${'a'.repeat(64)} plimail-inline:~${'b'.repeat(64)}`;
    const old = `<p>${unknown}</p>${bodyWith(5)}`;
    const id = await addMessage(t, old);
    const res = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(res).toMatchObject({ converted: 1, hasReference: 0, unverified: 0 });
    const stored = (await bodyOf(t, id)) as string;
    expect(stored).toContain(`plimail-inline:~${'a'.repeat(64)}`);
    expect(stored).toContain(`plimail-inline:~~${'b'.repeat(64)}`);
    expect(inlineHashesOf(stored)).toHaveLength(1); // only the image we took out is named
    const images = await loadInlineImages(t.db, inlineHashesOf(stored));
    expect(expandInlineImages(stored, images)).toEqual({ html: old, missing: [] });
  });

  it('does not touch, nor escape, a body that already names an image of the table', async () => {
    const first = await addMessage(t, bodyWith(5));
    await runInlineImagesBackfill(t.db, silentLog(), FAST);
    const compact = (await bodyOf(t, first)) as string;
    const [hash] = inlineHashesOf(compact);
    await t.pool.query('DELETE FROM system_settings WHERE key = $1', [BACKFILL_KEY]);
    // stored the new way, and still holding an image the old way (what a reader accepts): ours to leave alone
    const mixed = `<i>plimail-inline:${hash}</i>${dataUri(6)}`;
    const id = await addMessage(t, mixed);
    const res = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(res).toMatchObject({ converted: 0, hasReference: 1 });
    expect(await bodyOf(t, id)).toBe(mixed);
    expect(await bodyOf(t, first)).toBe(compact);
  });

  it('cannot fight keepBodySettled over a row: whoever writes second finds the body changed', async () => {
    const original = bodyWith(8);
    const id = await addMessage(t, original, { uid: 900 });
    const guard = { html: original, text: 't', uid: 900, folder: 'INBOX' };
    // theirs first, between our read and our update: ours finds the body changed and leaves it
    const res = await runInlineImagesBackfill(t.db, silentLog(), {
      ...FAST,
      afterRead: async () => {
        expect(await keepBodySettled(t.db, id, guard)).not.toBeNull();
      },
    });
    expect(res).toMatchObject({ converted: 0, changed: 1 });
    const theirs = (await bodyOf(t, id)) as string;
    expect(theirs).not.toBe(original);
    const images = await loadInlineImages(t.db, inlineHashesOf(theirs));
    expect(expandInlineImages(theirs, images).html).toContain(original.slice(0, 40));
    // ours first: theirs, still holding the guard it read before, writes nothing
    await t.pool.query('DELETE FROM system_settings WHERE key = $1', [BACKFILL_KEY]);
    const id2 = await addMessage(t, original, { uid: 901 });
    await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(await keepBodySettled(t.db, id2, { ...guard, uid: 901 })).toBeNull();
    expect(await bodyOf(t, id2)).not.toContain('data:image');
  });
    expect(res2).toMatchObject({ converted: 1, changed: 0 });
    expect(await theirs2).toBeNull();
    expect(await bodyOf(t, id2)).not.toContain('data:image');
  });

  it('never overwrites a body stored between the read and the update', async () => {
    const id = await addMessage(t, bodyWith(1));
    const fresh = '<p>fresh body</p>';
    const res = await runInlineImagesBackfill(t.db, silentLog(), {
      ...FAST,
      afterRead: async () => {
        await t.pool.query('UPDATE messages SET body_html = $1 WHERE id = $2', [fresh, id]);
      },
    });
    expect(res).toMatchObject({ converted: 0, changed: 1 });
    expect(await bodyOf(t, id)).toBe(fresh);
    expect((await t.pool.query('SELECT count(*)::int AS n FROM mail_inline_images')).rows[0].n).toBe(0);
  });

  it('is not run again once finished, and resumes from its place when stopped', async () => {
    const original: Record<string, string> = {};
    for (let i = 0; i < 5; i++) {
      const html = bodyWith(20 + i);
      original[await addMessage(t, html)] = html;
    }
    const controller = new AbortController();
    let seen = 0;
    const first = await runInlineImagesBackfill(t.db, silentLog(), {
      ...FAST,
      signal: controller.signal,
      afterRead: async () => {
        if (++seen === 2) controller.abort();
      },
    });
    expect(first.state).toBe('stopped');
    expect(first.converted).toBe(2);
    expect(await backfillDone(t.db)).toBe(false);
    const marker = JSON.parse(
      (await t.pool.query('SELECT value FROM system_settings WHERE key=$1', [BACKFILL_KEY])).rows[0].value,
    );
    expect(marker.cursor).not.toBeNull();

    const second = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(second).toMatchObject({ state: 'done', converted: 3 });
    for (const [id, html] of Object.entries(original)) {
      const stored = (await bodyOf(t, id)) as string;
      expect(expandInlineImages(stored, await loadInlineImages(t.db, inlineHashesOf(stored))).html).toBe(
        html,
      );
    }

    // Done: a body that still has images (stored by an older app) is left to the next restore/marker reset.
    const late = await addMessage(t, bodyWith(99));
    expect((await runInlineImagesBackfill(t.db, silentLog(), FAST)).state).toBe('skipped-done');
    expect(await bodyOf(t, late)).toContain('data:image');
  });

  it('goes on after a row that fails, and does not mark the walk finished', async () => {
    const ids = [] as string[];
    for (let i = 0; i < 3; i++) ids.push(await addMessage(t, bodyWith(30 + i), { uid: 500 + i }));
    await t.pool.query(
      `CREATE OR REPLACE FUNCTION public.test_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$`,
    );
    await t.pool.query(
      `CREATE TRIGGER test_boom BEFORE UPDATE ON messages FOR EACH ROW WHEN (OLD.uid = 501) EXECUTE FUNCTION public.test_boom()`,
    );
    const log = silentLog();
    try {
      const res = await runInlineImagesBackfill(t.db, log, FAST);
      expect(res).toMatchObject({ state: 'done', converted: 2, errors: 1 });
      expect(await backfillDone(t.db)).toBe(false);
      expect(log.lines.some((l) => l.level === 'warn')).toBe(true);
    } finally {
      await t.pool.query('DROP TRIGGER test_boom ON messages');
    }
    const again = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(again).toMatchObject({ state: 'done', converted: 1, errors: 0 });
    expect(await backfillDone(t.db)).toBe(true);
  });

  it('lets only one process convert at a time', async () => {
    await addMessage(t, bodyWith(1));
    const pg = t.pool as unknown as { connect(): Promise<any> };
    const other = await pg.connect();
    try {
      await other.query('SELECT pg_advisory_lock($1)', [BACKFILL_LOCK_KEY]);
      const res = await runInlineImagesBackfill(t.db, silentLog(), FAST);
      expect(res.state).toBe('skipped-busy');
      expect(await backfillDone(t.db)).toBe(false);
    } finally {
      await other.query('SELECT pg_advisory_unlock($1)', [BACKFILL_LOCK_KEY]);
      other.release();
    }
    expect((await runInlineImagesBackfill(t.db, silentLog(), FAST)).converted).toBe(1);
  });

  it('only reads the bodies above the size where an image can be', async () => {
    await addMessage(t, `<p>${'y'.repeat(1500)}</p>`);
    await addMessage(t, `<p>${'y'.repeat(2500)}</p>`);
    const res = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(res.noImages).toBe(1);
  });

  it('is stopped by the app: start, stop, and the connection is let go', async () => {
    await addMessage(t, bodyWith(1));
    const job = startInlineImagesBackfill(t.db, silentLog(), { delayMs: 60_000, ...FAST });
    await job.stop();
    expect((await job.done).state).toBe('stopped');
    const idle = (await t.pool.query("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory'"))
      .rows[0].n;
    expect(idle).toBe(0);
    const run = startInlineImagesBackfill(t.db, silentLog(), { delayMs: 0, ...FAST });
    expect((await run.done).state).toBe('done');
  });
});
