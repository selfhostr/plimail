// scripts/inline-images-restore.sql: conversion, then restore, gives back the bodies byte for byte.
import { readFileSync } from 'node:fs';
import { INLINE_MARKER } from '@plimail/mime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BACKFILL_KEY, runInlineImagesBackfill } from '../src/mail/inlineImagesBackfill.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { addMessage, bodyOf, bodyWith, dataUri, seedAccount, silentLog } from './inlineImages.fixtures.ts';

const script = readFileSync(new URL('../scripts/inline-images-restore.sql', import.meta.url), 'utf8');
/** The statements of the script, each alone: a COMMIT inside DO needs a statement of its own, as psql sends it. */
const doBlock = /DO \$\$[\s\S]*?END \$\$;/.exec(script)?.[0] ?? '';
const blocks = script.match(/DO \$\$[\s\S]*?END \$\$;/g) ?? [];
const check = blocks[1] ?? '';
const after = /END \$\$;\s*(DELETE[\s\S]*;)\s*$/.exec(script)?.[1] ?? '';
const FAST = { pauseMs: 0, pausePerMbMs: 0 };

describe.skipIf(!testDatabaseUrl())('inline-images-restore.sql (postgres)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb({ backend: 'postgres' });
    await seedAccount(t);
  }, 60_000);
  afterAll(() => t?.close());

  const rows = async () =>
    new Map<string, { html: string | null; text: string | null }>(
      (await t.pool.query('SELECT id, body_html AS html, body_text AS text FROM messages')).rows.map((r) => [
        r.id,
        r,
      ]),
    );
  const restore = async () => {
    await t.pool.query(doBlock);
    await t.pool.query(check); // as psql with ON_ERROR_STOP: an error here stops before the next statement
    await t.pool.query(after);
  };

  it('puts every image back, in every batch, byte for byte, and a second run changes nothing', async () => {
    expect(doBlock).toContain('LIMIT 200');
    expect(doBlock).toContain(INLINE_MARKER);
    expect(after).toContain('DELETE FROM system_settings');
    const originals = new Map<string, string>();
    // 450 bodies: three batches; two image types, an image used twice, a small image the conversion leaves, and
    // bodies without image.
    for (let i = 0; i < 450; i++) {
      const html =
        i % 5 === 0
          ? `<p>no image ${i}</p>`
          : `<p>${i}</p><img src="${dataUri(i % 40, 2100 + (i % 7) * 13)}"><img src="${dataUri(900, 4000, 'image/jpeg')}">${
              i % 11 === 0 ? `<img src="${dataUri(1, 100)}">` : ''
            }<b>x</b>`;
      originals.set(await addMessage(t, html), html);
    }
    // text a sender wrote next to real references: the store keeps it with one `~` more, the restore takes it off
    const nasty = `<p>plimail-inline:${'a'.repeat(64)} plimail-inline:~${'b'.repeat(64)}</p>${bodyWith(3)}\n${bodyWith(3)}\r\n`;
    originals.set(await addMessage(t, nasty), nasty);

    const res = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(res.state).toBe('done');
    expect(res.converted).toBeGreaterThan(300);
    const compact = await rows();
    expect([...compact.values()].filter((r) => r.html?.startsWith(INLINE_MARKER)).length).toBe(res.converted);

    await restore();
    const restored = await rows();
    let wrong = 0;
    for (const [id, html] of originals) if (restored.get(id)?.html !== html) wrong++;
    expect(wrong).toBe(0);
    expect(
      (await t.pool.query('SELECT 1 FROM system_settings WHERE key = $1', [BACKFILL_KEY])).rows,
    ).toHaveLength(0);

    // a second run finds no marked body and changes nothing
    await restore();
    expect([...(await rows()).entries()]).toEqual([...restored.entries()]);

    // re-upgrade: the conversion runs again on the restored bodies, and a restore gives them back again
    const again = await runInlineImagesBackfill(t.db, silentLog(), FAST);
    expect(again.converted).toBe(res.converted);
    await restore();
    let wrong2 = 0;
    for (const [id, html] of originals) if ((await rows()).get(id)?.html !== html) wrong2++;
    expect(wrong2).toBe(0);
  });

  it('resumes after an interruption: the bodies already restored are not touched again', async () => {
    await t.pool.query('DELETE FROM messages');
    const originals = new Map<string, string>();
    for (let i = 0; i < 6; i++) {
      const html = bodyWith(100 + i);
      originals.set(await addMessage(t, html), html);
    }
    await runInlineImagesBackfill(t.db, silentLog(), FAST);
    // an interrupted run: the first three were restored (as the script would have), the rest still marked
    const ids = [...originals.keys()];
    await t.pool.query(`UPDATE messages SET body_html = 'RESTORED-BY-HAND' WHERE id = ANY($1::uuid[])`, [
      ids.slice(0, 3),
    ]);
    await restore();
    const now = await rows();
    for (const id of ids.slice(0, 3)) expect(now.get(id)?.html).toBe('RESTORED-BY-HAND');
    for (const id of ids.slice(3)) expect(now.get(id)?.html).toBe(originals.get(id));
  });

  it('has the old app fetch a body again when its image is gone, and keeps one the server cannot give back', async () => {
    await t.pool.query('DELETE FROM messages');
    const lost = await addMessage(t, bodyWith(200, 201), { uid: 3001 });
    const stuck = await addMessage(t, bodyWith(202), { uid: 3002 });
    await runInlineImagesBackfill(t.db, silentLog(), FAST);
    await t.pool.query('DELETE FROM system_settings WHERE key = $1', [BACKFILL_KEY]);
    // one of the two images of `lost`, and the one of `stuck`, are gone
    const hash = (id: string, n: number) =>
      t.pool
        .query('SELECT body_html FROM messages WHERE id = $1', [id])
        .then((r) => [...(r.rows[0].body_html as string).matchAll(/plimail-inline:([0-9a-f]{64})/g)][n]?.[1]);
    await t.pool.query("DELETE FROM mail_inline_images WHERE hash = decode($1, 'hex')", [
      await hash(lost, 0),
    ]);
    await t.pool.query("DELETE FROM mail_inline_images WHERE hash = decode($1, 'hex')", [
      await hash(stuck, 0),
    ]);
    await t.pool.query(
      `INSERT INTO unfetchable_uids (account_id, folder, uid) SELECT account_id, folder, uid FROM messages WHERE id = $1`,
      [stuck],
    );

    await restore();
    const now = await rows();
    expect([now.get(lost)?.html, now.get(lost)?.text]).toEqual([null, null]); // never fetched, for the old app: fetched again
    expect(now.get(stuck)?.html).toContain('data:,');
    expect(now.get(stuck)?.html).not.toContain('plimail-inline');
    expect(now.get(stuck)?.html?.startsWith(INLINE_MARKER)).toBe(false);
  });

  it('restores the drafts first, and the check counts what is left', async () => {
    await t.pool.query('DELETE FROM messages');
    const draft = await addMessage(t, bodyWith(400), { uid: 3200 });
    await t.pool.query(`UPDATE messages SET flags = '["\\\\Draft"]'::jsonb WHERE id = $1`, [draft]);
    const mail = await addMessage(t, bodyWith(401), { uid: 3201 });
    await runInlineImagesBackfill(t.db, silentLog(), FAST);
    // the body of the mail fails; the draft, restored in the first phase, does not wait for it
    await t.pool.query(
      `CREATE OR REPLACE FUNCTION public.test_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$`,
    );
    await t.pool.query(
      `CREATE TRIGGER test_boom BEFORE UPDATE ON messages FOR EACH ROW WHEN (OLD.uid = 3201) EXECUTE FUNCTION public.test_boom()`,
    );
    try {
      await expect(restore()).rejects.toThrow(/still marked/);
    } finally {
      await t.pool.query('DROP TRIGGER test_boom ON messages');
    }
    const now = await rows();
    expect(now.get(draft)?.html).toContain('data:image');
    expect(now.get(mail)?.html?.startsWith(INLINE_MARKER)).toBe(true);
    await restore();
  });

  it('takes exactly one marker off a body in one run, even a draft that starts with the marker itself', async () => {
    await t.pool.query('DELETE FROM messages');
    // a draft the user wrote with our comment at its start is stored with a second one
    const stored = `${INLINE_MARKER}${INLINE_MARKER}<p>mine</p>`;
    const draft = await addMessage(t, stored, { uid: 3300 });
    await t.pool.query(`UPDATE messages SET flags = '["\\\\Draft"]'::jsonb WHERE id = $1`, [draft]);
    await t.pool.query(doBlock);
    expect((await rows()).get(draft)?.html).toBe(`${INLINE_MARKER}<p>mine</p>`);
  });

  it('goes on after a body that fails, and leaves it marked', async () => {
    await t.pool.query('DELETE FROM messages');
    const ids = [
      await addMessage(t, bodyWith(300), { uid: 3100 }),
      await addMessage(t, bodyWith(301), { uid: 3101 }),
    ];
    await runInlineImagesBackfill(t.db, silentLog(), FAST);
    await t.pool.query(
      `CREATE OR REPLACE FUNCTION public.test_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$`,
    );
    await t.pool.query(
      `CREATE TRIGGER test_boom BEFORE UPDATE ON messages FOR EACH ROW WHEN (OLD.uid = 3100) EXECUTE FUNCTION public.test_boom()`,
    );
    try {
      await expect(restore()).rejects.toThrow(/1 bodies are still marked/);
    } finally {
      await t.pool.query('DROP TRIGGER test_boom ON messages');
    }
    const now = await rows();
    // the check failed loudly, so the marker row of the conversion is still there
    expect(
      (await t.pool.query('SELECT 1 FROM system_settings WHERE key = $1', [BACKFILL_KEY])).rows,
    ).toHaveLength(1);
    expect(now.get(ids[0] as string)?.html?.startsWith(INLINE_MARKER)).toBe(true);
    expect(now.get(ids[1] as string)?.html).toContain('data:image');
    await restore(); // the cause fixed, the second run finishes it
    expect((await rows()).get(ids[0] as string)?.html).toContain('data:image');
  });
});
