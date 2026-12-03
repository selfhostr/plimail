import { createDb } from '@plimail/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CIDS_SETTLED, getStoredBody, keepBodySettled, storeBody } from './bodyStore.ts';

const url = process.env.PLIMAIL_TEST_DATABASE_URL;
const silent = {
  debug() {},
  info() {},
  warn() {},
  error() {},
  fatal() {},
  trace() {},
  child() {
    return silent;
  },
} as never;

describe.skipIf(!url)('body store (postgres)', () => {
  const { db, pool } = createDb({ databaseUrl: url ?? 'postgres://x' }, silent);
  let accountId = '';
  let n = 0;

  const insert = async (extra: Record<string, unknown> = {}) => {
    const cols = Object.keys(extra)
      .map((k) => `, ${k}`)
      .join('');
    const params = Object.keys(extra)
      .map((_, i) => `, $${i + 3}`)
      .join('');
    const res = await pool.query(
      `INSERT INTO messages (account_id, uid, folder, subject, snippet${cols})
       VALUES ($1, $2, 'INBOX', 's', 'old snippet'${params}) RETURNING id`,
      [accountId, ++n, ...Object.values(extra)],
    );
    return res.rows[0].id as string;
  };

  let userId = '';

  beforeAll(async () => {
    const u = await pool.query(
      `INSERT INTO users (username, password_hash) VALUES ('store-test-' || gen_random_uuid(), 'x') RETURNING id`,
    );
    userId = u.rows[0].id;
    const a = await pool.query(
      `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 't', 't@example.org') RETURNING id`,
      [u.rows[0].id],
    );
    accountId = a.rows[0].id;
  });
  afterAll(async () => {
    await pool.query('DELETE FROM users WHERE id = $1', [userId]); // cascades to accounts, folders, messages
    await db.destroy();
  });

  it('round-trips and settles', async () => {
    const id = await insert();
    const att = [{ part: '2', filename: 'a.pdf', size: 3 }];
    const written = await storeBody(db, id, {
      html: '<p>hi\u0000</p>',
      text: 'hi\u0000',
      attachments: att,
      snippet: 'hi',
      cidsComplete: true,
    });
    expect(written).toBe(true);
    expect(await getStoredBody(db, id)).toEqual({
      // Sanitized HTML holds no NUL; one that got there anyway is replaced, never deleted.
      html: `<p>hi\uFFFD</p>${CIDS_SETTLED}`,
      text: 'hi',
      attachments: att,
      snippet: 'hi',
    });
  });

  it('keeps the old snippet when the new one is empty, and ignores empty fetches', async () => {
    const id = await insert({ body_html: '<p>kept</p>', body_text: 'kept' });
    expect(await storeBody(db, id, { html: null, text: null, attachments: [] })).toBe(false);
    expect((await getStoredBody(db, id))?.html).toBe('<p>kept</p>');
    await storeBody(db, id, { html: '<p>new</p>', text: 'new', snippet: '' });
    expect((await getStoredBody(db, id))?.snippet).toBe('old snippet');
  });

  it('stores whitespace-only html as null', async () => {
    const id = await insert();
    await storeBody(db, id, { html: '  \n', text: 'only text' });
    expect((await getStoredBody(db, id))?.html).toBeNull();
  });

  it('returns null for a missing message', async () => {
    expect(await getStoredBody(db, '00000000-0000-0000-0000-000000000000')).toBeNull();
  });

  it('guarded write refuses a row that changed or whose UID was reused', async () => {
    const id = await insert({ body_html: '<p>a</p>', body_text: 'a' });
    const over = { html: '<p>a</p>', text: 'a', uid: n, folder: 'INBOX' };
    const next = { html: '<p>b</p>', text: 'b' };
    expect(await storeBody(db, id, next, { over: { ...over, uid: n + 99 } })).toBe(false);
    expect(await storeBody(db, id, next, { over: { ...over, html: '<p>zzz</p>' } })).toBe(false);
    expect((await getStoredBody(db, id))?.html).toBe('<p>a</p>');
    expect(await storeBody(db, id, next, { over })).toBe(true);
    expect((await getStoredBody(db, id))?.html).toBe('<p>b</p>');
  });

  it('keepBodySettled marks the stored body, only if unchanged', async () => {
    const id = await insert({ body_html: '<img src="cid:x">' });
    const over = { html: '<img src="cid:x">', text: null, uid: n, folder: 'INBOX' };
    expect(await keepBodySettled(db, id, { ...over, html: 'other' })).toBeNull();
    expect(await keepBodySettled(db, id, over)).toBe(`<img src="cid:x">${CIDS_SETTLED}`);
  });

  it('reads a row written the way the old backend wrote it (plain columns, attachments jsonb)', async () => {
    const html = `<p>old</p>${CIDS_SETTLED}`;
    const att = [{ part: '1', filename: 'x.png', type: 'image/png' }];
    const id = await insert({ body_html: html, body_text: 'old', attachments: JSON.stringify(att) });
    const got = await getStoredBody(db, id);
    expect(got?.html).toBe(html);
    expect(got?.attachments).toEqual(att);
  });

  it('writes attachments as a jsonb array, as the old reader expects', async () => {
    const id = await insert();
    await storeBody(db, id, { html: '<p>n</p>', attachments: [{ part: '1' }] });
    const r = await pool.query('SELECT jsonb_typeof(attachments) t FROM messages WHERE id=$1', [id]);
    expect(r.rows[0].t).toBe('array');
  });
});
