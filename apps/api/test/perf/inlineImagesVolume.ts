// The conversion of the stored bodies on a volume shaped like a production instance: 20 653 messages, 12 233 with
// html, 6 584 with images (28 500 uses of about 2 200 distinct images, 2 GB as base64, the biggest 17 MB).
//   PLIMAIL_TEST_DATABASE_URL=postgres://... node test/perf/inlineImagesVolume.ts seed|run|vacuum|drop
// Four separate processes, so that the memory of `run` is the conversion's alone. The database is
// `plimail_volume` on that server; `drop` removes it. Memory of Postgres: sample `docker stats` on the side.
import { randomBytes } from 'node:crypto';
import type { DB } from '@plimail/core';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { ensureBaseSchema } from '../../src/baseline.ts';
import { runInlineImagesBackfill } from '../../src/mail/inlineImagesBackfill.ts';
import { applyMigrations } from '../../src/migrations.ts';

const base = process.env.PLIMAIL_TEST_DATABASE_URL;
if (!base) throw new Error('PLIMAIL_TEST_DATABASE_URL is not set');
const NAME = 'plimail_volume';
const url = new URL(base);
url.pathname = `/${NAME}`;
const mode = process.argv[2];
const MB = 1024 * 1024;

async function admin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: base });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
const open = () => {
  const pool = new pg.Pool({ connectionString: url.toString(), max: 3 });
  return { pool, db: new Kysely<DB>({ dialect: new PostgresDialect({ pool }) }) };
};
const q = async (pool: pg.Pool, text: string) => (await pool.query(text)).rows;
const stat = async (pool: pg.Pool, label: string) => {
  const [r] = await q(
    pool,
    `SELECT pg_database_size(current_database()) AS db, pg_total_relation_size('messages') AS messages,
            pg_relation_size('messages') AS heap, pg_total_relation_size('messages') - pg_relation_size('messages') - pg_indexes_size('messages') AS toast,
            pg_total_relation_size('mail_inline_images') AS images, pg_current_wal_lsn() AS lsn`,
  );
  console.log(
    label,
    JSON.stringify({
      ...r,
      db_mb: Math.round(r.db / MB),
      messages_mb: Math.round(r.messages / MB),
      toast_mb: Math.round(r.toast / MB),
      images_mb: Math.round(r.images / MB),
    }),
  );
  return r as { lsn: string };
};

if (mode === 'seed' || mode === 'seedbig') {
  await admin(async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`);
    await c.query(`CREATE DATABASE ${NAME}`);
  });
  const { pool, db } = open();
  await ensureBaseSchema(db);
  await applyMigrations(db);
  await pool.query("INSERT INTO users (id, username) VALUES ('00000000-0000-4000-8000-000000000001','u1')");
  await pool.query(
    "INSERT INTO email_accounts (id, user_id, name, email_address) VALUES ('00000000-0000-4000-8000-0000000000a1','00000000-0000-4000-8000-000000000001','A','a@x.org')",
  );
  if (mode === 'seedbig') {
    // Two bodies at the limits: one of 17 MB (one image of 13 MB), one of 31.6 MB (three of 7.9 MB).
    const big = (bytes: number) => `data:image/png;base64,${randomBytes(bytes).toString('base64')}`;
    const bodies = [
      `<p>a</p><img src="${big(13 * MB)}">`,
      `<p>b</p>${[1, 2, 3].map(() => `<img src="${big(7.9 * MB)}">`).join('')}`,
    ];
    for (const [i, html] of bodies.entries())
      await pool.query(
        `INSERT INTO messages (account_id, uid, folder, message_id, subject, body_html, body_text) VALUES ('00000000-0000-4000-8000-0000000000a1', $1, 'INBOX', $2, 's', $3, 't')`,
        [i + 1, `<big${i}@x>`, html],
      );
    console.log(
      'seeded big bodies (MB)',
      bodies.map((b) => Math.round(b.length / MB)),
    );
    await db.destroy();
    process.exit(0);
  }
  // 2 200 distinct images, the small ones the most used (logos, icons), one of 13 MB (17 MB of base64).
  let rng = 12345;
  const rand = () => {
    rng = (rng * 1103515245 + 12345) & 0x7fffffff;
    return rng / 0x7fffffff;
  };
  const images: string[] = [];
  for (let i = 0; i < 2200; i++) {
    const r = rand();
    const kb =
      i === 2199
        ? 13 * 1024
        : r < 0.7
          ? 8 + rand() * 32
          : r < 0.95
            ? 100 + rand() * 200
            : 500 + rand() * 1500;
    images.push(`data:image/png;base64,${randomBytes(Math.round(kb * 1024)).toString('base64')}`);
  }
  images.sort((a, b) => a.length - b.length);
  const text = (n: number) => `<p>${'lorem ipsum dolor sit amet '.repeat(Math.round(n / 27))}</p>`;
  let uses = 0;
  let withImages = 0;
  let b64 = 0;
  const total = 20653;
  const imgBodies = 6584;
  for (let i = 0; i < total; i++) {
    let html: string | null = null;
    if (i % total < imgBodies) {
      const n = Math.max(1, Math.round(28500 / imgBodies + (rand() - 0.5) * 6));
      const parts = [text(3000 + rand() * 20000)];
      for (let k = 0; k < n; k++) {
        const img = images[Math.min(2198, Math.floor(2199 * rand() ** 3.2))] as string;
        parts.push(`<img src="${img}" alt="x">`, text(500));
        b64 += img.length;
        uses++;
      }
      html = parts.join('');
      withImages++;
    } else if (i < imgBodies + 5649) html = text(2500 + rand() * 30000);
    await pool.query(
      `INSERT INTO messages (account_id, uid, folder, message_id, subject, body_html, body_text) VALUES ('00000000-0000-4000-8000-0000000000a1', $1, 'INBOX', $2, 's', $3, $4)`,
      [i + 1, `<v${i}@x>`, html, html ? 't' : null],
    );
  }
  console.log('seeded', {
    rows: total,
    withImages,
    uses,
    base64_mb: Math.round(b64 / MB),
    distinct_mb: Math.round(images.reduce((a, s) => a + s.length, 0) / MB),
  });
  await q(pool, 'VACUUM ANALYZE messages');
  await q(pool, 'CHECKPOINT').catch(() => {});
  await stat(pool, 'after seed');
  await db.destroy();
} else if (mode === 'run') {
  const { pool, db } = open();
  const before = await stat(pool, 'before conversion');
  let peak = 0;
  const sample = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 100);
  const t0 = Date.now();
  const log = {
    info: (o: unknown, m?: string) => console.log('INFO', m ?? '', JSON.stringify(o)),
    warn: (o: unknown, m?: string) => console.log('WARN', m ?? '', JSON.stringify(o)),
    error: (o: unknown, m?: string) => console.log('ERROR', m ?? '', String(o)),
  };
  const res = await runInlineImagesBackfill(db, log);
  clearInterval(sample);
  console.log('conversion', {
    state: res.state,
    seconds: Math.round((Date.now() - t0) / 1000),
    node_rss_peak_mb: Math.round(peak / MB),
    node_rss_end_mb: Math.round(process.memoryUsage().rss / MB),
  });
  const after = await stat(pool, 'after conversion');
  const [w] = await q(pool, `SELECT pg_wal_lsn_diff('${after.lsn}', '${before.lsn}') AS wal`);
  console.log('wal written during conversion (MB)', Math.round(Number(w.wal) / MB));
  await db.destroy();
} else if (mode === 'vacuum') {
  const { pool, db } = open();
  await stat(pool, 'before vacuum');
  let t = Date.now();
  await q(pool, 'VACUUM messages');
  console.log('plain VACUUM seconds', (Date.now() - t) / 1000);
  await stat(pool, 'after plain VACUUM');
  // A probe reading `messages` meanwhile waits for the ACCESS EXCLUSIVE lock of VACUUM FULL: its wait is the lock time.
  t = Date.now();
  const full = q(pool, 'VACUUM FULL messages');
  await new Promise((r) => setTimeout(r, 300));
  const probeStart = Date.now();
  const probe = q(pool, 'SELECT 1 FROM messages LIMIT 1').then(() => (Date.now() - probeStart) / 1000);
  await full;
  console.log(
    'VACUUM FULL seconds',
    (Date.now() - t) / 1000,
    'a SELECT started 0.3 s after it waited (s):',
    await probe,
  );
  await stat(pool, 'after VACUUM FULL');
  await db.destroy();
} else if (mode === 'drop') {
  await admin((c) => c.query(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`));
  console.log('dropped');
} else throw new Error('seed|run|vacuum|drop');
