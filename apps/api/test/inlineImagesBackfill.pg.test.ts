// The conversion of the stored bodies (src/mail/inlineImagesBackfill.ts) on a real PostgreSQL: the hooks run other
// queries while a row's transaction is open, which a single-connection PGlite cannot do.

import { createDb } from '@plimail/core';
import {
  compactHtml,
  expandInlineImages,
  INLINE_MARKER,
  inlineHashesOf,
  keepBodySettled,
  loadInlineImages,
  saveInlineImages,
} from '@plimail/mime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  BACKFILL_KEY,
  BACKFILL_LOCK_KEY,
  backfillDone,
  readBackfillMarker,
  runInlineImagesBackfill,
  startInlineImagesBackfill,
} from '../src/mail/inlineImagesBackfill.ts';
import { removeUnusedInlineImages } from '../src/mail/inlineImagesCleanup.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { addMessage, bodyOf, bodyWith, dataUri, seedAccount, silentLog } from './inlineImages.fixtures.ts';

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
    expect(res).toMatchObject({ state: 'done', converted: 0, noImages: 2 });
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
    expect(res).toMatchObject({ converted: 1, unverified: 0 });
    const stored = (await bodyOf(t, id)) as string;
    expect(stored).toContain(`plimail-inline:~${'a'.repeat(64)}`);
    expect(stored).toContain(`plimail-inline:~~${'b'.repeat(64)}`);
    expect(inlineHashesOf(stored)).toHaveLength(1); // only the image we took out is named
    const images = await loadInlineImages(t.db, inlineHashesOf(stored));
    expect(expandInlineImages(stored, images)).toEqual({ html: old, missing: [] });
  });

  it('does not touch a compact body (it starts with the marker), whatever it holds', async () => {
    const compact = `${INLINE_MARKER}<p>plimail-inline:${'c'.repeat(64)}</p>${'x'.repeat(3000)}`;
    const id = await addMessage(t, compact);
    const res = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(res).toMatchObject({ state: 'done', converted: 0, noImages: 0 });
    expect(await bodyOf(t, id)).toBe(compact);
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

  it('runs against concurrent stores and a concurrent cleanup without losing an image', async () => {
    const bodies: string[] = [];
    for (let i = 0; i < 60; i++)
      bodies.push(await addMessage(t, bodyWith(1 + (i % 4), 100 + i), { uid: 5000 + i }));
    // every image is old, so the cleanup may take any that no body names: the conversion saves each before its body
    await t.pool.query(`INSERT INTO system_settings (key, value) VALUES ($1, $2)`, [
      BACKFILL_KEY,
      JSON.stringify({ cursor: null, done_at: '2026-01-01T00:00:00Z', retry: bodies }),
    ]);
    let stop = false;
    const cleaner = (async () => {
      while (!stop) {
        await removeUnusedInlineImages(t.db, silentLog(), { pauseMs: 0, batch: 10 });
        await new Promise((r) => setTimeout(r, 5));
      }
    })();
    const writer = (async () => {
      for (let i = 0; i < 40 && !stop; i++) {
        const { html, images } = compactHtml(bodyWith(1 + (i % 4), 500 + i));
        await t.pool.query(
          "UPDATE mail_inline_images SET used_at = now() - interval '30 days' WHERE hash = ANY(SELECT decode(h,'hex') FROM unnest($1::text[]) h)",
          [images.map((x) => x.hash)],
        );
        await saveInlineImages(t.db, images);
        await addMessage(t, html, { uid: 6000 + i });
      }
    })();
    const res = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    await writer;
    stop = true;
    await cleaner;
    expect(res).toMatchObject({ state: 'done', converted: 60 });
    const all = (await t.pool.query('SELECT id, body_html FROM messages')).rows as {
      id: string;
      body_html: string;
    }[];
    expect(all).toHaveLength(100);
    const have = new Set(
      (await t.pool.query("SELECT encode(hash,'hex') AS h FROM mail_inline_images")).rows.map(
        (r) => r.h as string,
      ),
    );
    const missing = all.flatMap((r) => inlineHashesOf(r.body_html)).filter((h) => !have.has(h));
    expect(missing).toEqual([]);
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
    // its images were saved first and stay, named by no body: the daily pass removes them after 7 days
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

  it('goes on after a row that fails, and marks the walk done with the failed ids', async () => {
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
      // done all the same: one bad row must not switch the cleanup off for ever
      expect(await backfillDone(t.db)).toBe(true);
      expect((await readBackfillMarker(t.db))?.retry).toEqual([ids[1]]);
      expect(log.lines.filter((l) => l.level === 'warn').length).toBeGreaterThanOrEqual(2);
      expect(JSON.stringify(log.lines)).toContain(ids[1] as string);
    } finally {
      await t.pool.query('DROP TRIGGER test_boom ON messages');
    }
    // the next start tries it again, and only it: the walk is not run again
    const again = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(again).toMatchObject({ state: 'done', converted: 1 });
    expect(await bodyOf(t, ids[1] as string)).toContain(INLINE_MARKER);
    expect((await readBackfillMarker(t.db))?.retry).toEqual([]);
    expect((await runInlineImagesBackfill(t.db, silentLog(), FAST)).state).toBe('skipped-done');
  });

  it('writes a big body down before trying it, and skips one a process died on', async () => {
    const big = `<p>big</p><img src="${dataUri(40, 1_100_000)}">`;
    const idBig = await addMessage(t, big, { uid: 700 });
    let seen: unknown;
    await runInlineImagesBackfill(t.db, silentLog(), {
      ...FAST,
      afterRead: async () => {
        seen = (await readBackfillMarker(t.db))?.trying;
      },
    });
    expect(seen).toBe(idBig);
    expect((await readBackfillMarker(t.db))?.trying).toBeNull();

    // a process killed while it was on a body: the marker still says `trying`
    await t.pool.query('DELETE FROM system_settings WHERE key = $1', [BACKFILL_KEY]);
    const died = await addMessage(t, big, { uid: 701 });
    const other = await addMessage(t, bodyWith(41), { uid: 702 });
    await t.pool.query('INSERT INTO system_settings (key, value) VALUES ($1, $2)', [
      BACKFILL_KEY,
      JSON.stringify({ cursor: null, done_at: null, trying: died, attempts: { [died]: 3 } }),
    ]);
    const log = silentLog();
    const res = await runInlineImagesBackfill(t.db, log, FAST);
    expect(res.skippedAfterCrash).toBe(1);
    expect(await bodyOf(t, died)).toBe(big);
    expect(await bodyOf(t, other)).not.toContain('data:image');
    expect((await readBackfillMarker(t.db))?.skipped).toEqual([died]);
    expect(log.lines.some((l) => l.level === 'warn' && JSON.stringify(l.obj).includes(died))).toBe(true);
  });

  it('tries a big body a process died on again, three times, before it skips it', async () => {
    const big = `<p>big</p><img src="${dataUri(40, 1_100_000)}">`;
    const id = await addMessage(t, big, { uid: 720 });
    await t.pool.query('INSERT INTO system_settings (key, value) VALUES ($1, $2)', [
      BACKFILL_KEY,
      JSON.stringify({ cursor: null, done_at: null, trying: id, attempts: { [id]: 2 } }),
    ]);
    const res = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(res).toMatchObject({ converted: 1, skippedAfterCrash: 0 });
    expect(await bodyOf(t, id)).not.toContain('data:image');
    expect((await readBackfillMarker(t.db))?.attempts).toEqual({});
  });

  it('reads the marker again under the lock: a walk another process finished is not run again', async () => {
    const id = await addMessage(t, bodyWith(80), { uid: 830 });
    const res = await runInlineImagesBackfill(t.db, silentLog(), {
      ...FAST,
      afterMarkerRead: async () => {
        // the other process finishes now, after our first read and before our lock
        await t.pool.query('INSERT INTO system_settings (key, value) VALUES ($1, $2)', [
          BACKFILL_KEY,
          JSON.stringify({ cursor: id, done_at: '2026-01-01T00:00:00Z', retry: [] }),
        ]);
      },
    });
    expect(res).toMatchObject({ state: 'skipped-done', converted: 0 });
    expect((await readBackfillMarker(t.db))?.cursor).toBe(id);
  });

  it('keeps a row it could not take in the marker at once: an app that stops before the end loses nothing', async () => {
    const first = await addMessage(t, bodyWith(81), { id: '00000000-0000-4000-8000-0000000000b1', uid: 840 });
    await addMessage(t, bodyWith(82), { id: '00000000-0000-4000-8000-0000000000b2', uid: 841 });
    const pg = t.pool as unknown as { connect(): Promise<any> };
    const holder = await pg.connect();
    const controller = new AbortController();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM messages WHERE id = $1 FOR UPDATE', [first]);
      let calls = 0;
      const res = await runInlineImagesBackfill(t.db, silentLog(), {
        ...FAST,
        lockWaitMs: 100,
        signal: controller.signal,
        afterRead: async () => {
          if (++calls === 2) controller.abort(); // the second row: the app stops before the walk ends
        },
      });
      expect(res.state).toBe('stopped');
    } finally {
      await holder.query('ROLLBACK');
      holder.release();
    }
    expect((await readBackfillMarker(t.db))?.retry).toEqual([first]);
    // the next start finishes it
    const again = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(again.state).toBe('done');
    expect(await bodyOf(t, first)).not.toContain('data:image');
  });

  describe('when the connection of the job is cut (Postgres restarts)', () => {
    /** A pool as the app builds it (client errors logged), on the same database. */
    const appDb = () => {
      const url = (t.pool as unknown as { options: { connectionString: string } }).options.connectionString;
      return createDb({ databaseUrl: url, dbPoolMax: 4 }, silentLog() as never);
    };
    const cut = () =>
      t.pool.query(
        `SELECT pg_terminate_backend(l.pid) FROM pg_locks l
          WHERE l.locktype = 'advisory' AND ((l.classid::bigint << 32) | l.objid::bigint) = ${BACKFILL_LOCK_KEY}`,
      );

    it('ends cleanly between two rows, goes on by itself, and converts everything', async () => {
      for (let i = 0; i < 3; i++) await addMessage(t, bodyWith(90 + i), { uid: 850 + i });
      const { db, pool } = appDb();
      let cuts = 0;
      const job = startInlineImagesBackfill(db, silentLog(), {
        ...FAST,
        delayMs: 0,
        retryMs: 50,
        afterRead: async () => {
          if (cuts++ === 1) await cut(); // during the second row
        },
      });
      const res = await job.done;
      expect(res.state).toBe('done');
      expect(
        (
          await t.pool.query(
            "SELECT count(*)::int AS n FROM messages WHERE body_html NOT LIKE '<!--plimail-inline:1-->%'",
          )
        ).rows[0].n,
      ).toBe(0);
      await pool.end();
    });

    it('does not take a big body it was on for one a process died on', async () => {
      const big = `<p>big</p><img src="${dataUri(40, 1_100_000)}">`;
      const id = await addMessage(t, big, { uid: 860 });
      const { db, pool } = appDb();
      const log = silentLog();
      const res = await runInlineImagesBackfill(db, log, {
        ...FAST,
        afterRead: async () => {
          await cut();
        },
      });
      expect(res.state).toBe('failed');
      const marker = await readBackfillMarker(t.db);
      expect(marker?.trying).toBeNull();
      expect(marker?.skipped ?? []).toEqual([]);
      expect(marker?.attempts?.[id] ?? 0).toBe(0);
      // and it is converted at the next run
      expect((await runInlineImagesBackfill(t.db, silentLog(), FAST)).converted).toBe(1);
      await pool.end();
    });
  });

  it('leaves a body above the size limit', async () => {
    const id = await addMessage(t, bodyWith(50));
    const res = await runInlineImagesBackfill(t.db, silentLog(), { ...FAST, maxBytes: 1000 });
    expect(res).toMatchObject({ converted: 0, tooBig: 1 });
    expect(await bodyOf(t, id)).toContain('data:image');
  });

  it('tries a row someone holds again at the end, and gives up on it with its id in the marker', async () => {
    const id = await addMessage(t, bodyWith(60), { uid: 800 });
    const pg = t.pool as unknown as { connect(): Promise<any> };
    const holder = await pg.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM messages WHERE id = $1 FOR UPDATE', [id]);
      let calls = 0;
      const res = await runInlineImagesBackfill(t.db, silentLog(), {
        ...FAST,
        lockWaitMs: 150,
        afterRead: async () => {
          if (++calls === 2) await holder.query('COMMIT'); // the second try, at the end: the row is free
        },
      });
      expect(res).toMatchObject({ state: 'done', converted: 1, locked: 0 });
      expect(await bodyOf(t, id)).not.toContain('data:image');
    } finally {
      holder.release();
    }
    const id2 = await addMessage(t, bodyWith(61), { uid: 801 });
    const holder2 = await pg.connect();
    try {
      await holder2.query('BEGIN');
      await holder2.query('SELECT 1 FROM messages WHERE id = $1 FOR UPDATE', [id2]);
      await t.pool.query('DELETE FROM system_settings WHERE key = $1', [BACKFILL_KEY]);
      const res = await runInlineImagesBackfill(t.db, silentLog(), { ...FAST, lockWaitMs: 100 });
      expect(res).toMatchObject({ state: 'done', locked: 1 });
      expect((await readBackfillMarker(t.db))?.retry).toEqual([id2]);
      await holder2.query('ROLLBACK');
    } finally {
      holder2.release();
    }
  });

  it('saves the images outside the row transaction: a live store of the same image is not held up', async () => {
    const original = bodyWith(70);
    const id = await addMessage(t, original, { uid: 810 });
    const { images } = compactHtml(original);
    const pg = t.pool as unknown as { connect(): Promise<any> };
    const holder = await pg.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM messages WHERE id = $1 FOR UPDATE', [id]);
      const running = runInlineImagesBackfill(t.db, silentLog(), { ...FAST, lockWaitMs: 2500 });
      await new Promise((r) => setTimeout(r, 400)); // the job saved its images and waits for the row
      const t0 = Date.now();
      await saveInlineImages(t.db, images);
      expect(Date.now() - t0).toBeLessThan(300);
      await holder.query('COMMIT');
      expect(await running).toMatchObject({ converted: 1 });
    } finally {
      holder.release();
    }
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
