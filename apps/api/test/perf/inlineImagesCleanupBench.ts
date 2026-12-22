// How long the daily removal of unused images takes at a given number of bodies (about 15 KB each, three
// references each, 2 200 images of which 200 are named by no body).
//   PLIMAIL_TEST_DATABASE_URL=postgres://... node test/perf/inlineImagesCleanupBench.ts 12000 16000 60000
// One throwaway database per size, dropped at the end.

import { BACKFILL_KEY } from '../../src/mail/inlineImagesBackfill.ts';
import { removeUnusedInlineImages } from '../../src/mail/inlineImagesCleanup.ts';
import { createTestDb } from '../../src/testing/db.ts';

const sizes = process.argv.slice(2).map(Number);
const log = { info: () => {}, warn: console.warn, error: console.error };
for (const n of sizes) {
  const t = await createTestDb({ backend: 'postgres' });
  await t.pool.query("INSERT INTO users (id, username) VALUES ('00000000-0000-4000-8000-000000000001','u1')");
  await t.pool.query(
    "INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ('00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-000000000001','A','a@x.org')",
  );
  await t.pool.query(
    `INSERT INTO mail_inline_images (hash, type, content, used_at)
     SELECT decode(md5(i::text) || md5(i::text || 'x'), 'hex'), 'image/png', decode(md5(i::text), 'hex'), now() - interval '30 days'
       FROM generate_series(1, 2200) i`,
  );
  await t.pool.query(
    `INSERT INTO messages (account_id, uid, folder, message_id, body_html, body_text)
     SELECT '00000000-0000-4000-8000-0000000000a1', g, 'INBOX', '<b' || g || '@x>',
            '<!--plimail-inline:1--><p>' || md5(g::text) || repeat('lorem ipsum dolor ', 850) || '</p>' ||
            '<img src="plimail-inline:' || md5((g % 2000 + 1)::text) || md5((g % 2000 + 1)::text || 'x') || '">' ||
            '<img src="plimail-inline:' || md5(((g * 7) % 2000 + 1)::text) || md5(((g * 7) % 2000 + 1)::text || 'x') || '">' ||
            '<img src="plimail-inline:' || md5(((g * 13) % 2000 + 1)::text) || md5(((g * 13) % 2000 + 1)::text || 'x') || '">',
            't'
       FROM generate_series(1, ${n}) g`,
  );
  await t.pool.query('VACUUM ANALYZE messages');
  await t.pool.query(
    `INSERT INTO system_settings (key, value) VALUES ($1, '{"cursor":null,"done_at":"2026-01-01T00:00:00Z"}')`,
    [BACKFILL_KEY],
  );
  let t1 = 0;
  const t0 = Date.now();
  const res = await removeUnusedInlineImages(t.db, log, {
    pauseMs: 0,
    beforeDelete: async () => {
      t1 = Date.now();
    },
  });
  const end = Date.now();
  console.log(
    JSON.stringify({
      bodies: n,
      ...res,
      scan_s: (t1 - t0) / 1000,
      delete_s: (end - t1) / 1000,
      total_s: (end - t0) / 1000,
    }),
  );
  await t.close();
}
