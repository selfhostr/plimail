// scripts/inline-images-restore.sql: conversion, then restore, gives back the bodies byte for byte.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BACKFILL_KEY, runInlineImagesBackfill } from '../src/mail/inlineImagesBackfill.ts';
import { createTestDb, type TestDb, testDatabaseUrl } from '../src/testing/db.ts';
import { addMessage, bodyOf, bodyWith, dataUri, seedAccount, silentLog } from './inlineImages.fixtures.ts';

const script = readFileSync(new URL('../scripts/inline-images-restore.sql', import.meta.url), 'utf8');
/** The statements of the script, each alone: a COMMIT inside DO needs a statement of its own, as psql sends it. */
const doBlock = /DO \$\$[\s\S]*?END \$\$;/.exec(script)?.[0] ?? '';
const after = /END \$\$;\s*([\s\S]*;)\s*$/.exec(script)?.[1] ?? '';

describe.skipIf(!testDatabaseUrl())('inline-images-restore.sql (postgres)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb({ backend: 'postgres' });
    await seedAccount(t);
  }, 60_000);
  afterAll(() => t?.close());

  it('puts every image back, in every batch, byte for byte', async () => {
    expect(doBlock).toContain('LIMIT 200');
    expect(after).toContain('DELETE FROM system_settings');
    const originals = new Map<string, string>();
    // 450 bodies: three batches. Sizes that give base64 lines of different lengths, one image used twice,
    // another type, one body mixing a small inline image the conversion leaves with converted ones, and some without.
    for (let i = 0; i < 450; i++) {
      const html =
        i % 5 === 0
          ? `<p>no image ${i}</p>`
          : `<p>${i}</p><img src="${dataUri(i % 40, 2100 + (i % 7) * 13)}"><img src="${dataUri(900, 4000, 'image/jpeg')}">${
              i % 11 === 0 ? `<img src="${dataUri(1, 100)}">` : ''
            }<b>x</b>`;
      originals.set(await addMessage(t, html), html);
    }
    const nasty =
      bodyWith(3) + '\n' + bodyWith(3) + '\r\n<style>a{background:url(plimail-inline:abc)}</style>';
    originals.set(await addMessage(t, nasty), nasty);
    // A reference a sender wrote, as the store keeps it (one `~` more): the restore takes it off, as the readers do.
    const escaped = `<p>plimail-inline:~${'a'.repeat(64)} plimail-inline:~~${'b'.repeat(64)}</p>`;
    const sent = `<p>plimail-inline:${'a'.repeat(64)} plimail-inline:~${'b'.repeat(64)}</p>`;
    const escapedId = await addMessage(t, escaped);

    const res = await runInlineImagesBackfill(t.db, silentLog(), { pauseMs: 0, pausePerMbMs: 0 });
    expect(res.state).toBe('done');
    expect(res.converted).toBeGreaterThan(300);
    expect(await bodyOf(t, [...originals.keys()][1] as string)).toContain('plimail-inline:');

    await t.pool.query(doBlock);
    await t.pool.query(after);

    let wrong = 0;
    for (const [id, html] of originals) if ((await bodyOf(t, id)) !== html) wrong++;
    expect(wrong).toBe(0);
    expect(await bodyOf(t, escapedId)).toBe(sent);
    const marker = await t.pool.query('SELECT 1 FROM system_settings WHERE key = $1', [BACKFILL_KEY]);
    expect(marker.rows).toHaveLength(0);
  });

  it('keeps a reference whose image is gone, and goes on', async () => {
    const id = await addMessage(t, bodyWith(77));
    await runInlineImagesBackfill(t.db, silentLog(), { pauseMs: 0, pausePerMbMs: 0 });
    await t.pool.query('DELETE FROM system_settings WHERE key = $1', [BACKFILL_KEY]);
    const converted = (await bodyOf(t, id)) as string;
    expect(converted).toContain('plimail-inline:');
    await t.pool.query('DELETE FROM mail_inline_images');
    await t.pool.query(doBlock);
    expect(await bodyOf(t, id)).toBe(converted);
  });
});
