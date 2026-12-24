// Bodies on a real schema (PGlite, or PLIMAIL_TEST_DATABASE_URL): every writer keeps the images apart, every
// reader gets them back, and a lost image is fetched again.
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type { Database } from '@plimail/core';
import { createBodyService } from '@plimail/imap';
import {
  compactHtml,
  getStoredBody,
  inlineImageChars,
  keepBodySettled,
  saveInlineImages,
  storeBody,
  withInlineImages,
} from '@plimail/mime';
import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mailRoutes } from '../routes/mail.ts';
import { PgSendStore } from '../send/pgStore.ts';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';
import { relocate, relocateMany } from './actions.ts';
import { MailRuntime } from './context.ts';
import { fakeOutbound } from './fakeOutbound.ts';
import { ownedMessages } from './store.ts';

const SETTLED = '<!--mf-cids-settled:4-->';
const bytes = (seed: string, size = 3000) => {
  const chunks: Buffer[] = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])];
  for (let i = 0; i * 32 < size; i++) chunks.push(createHash('sha256').update(`${seed}.${i}`).digest());
  return Buffer.concat(chunks).subarray(0, size);
};
const uri = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;

let t: TestDb;
let deps: TestDeps;
let runtime: MailRuntime;
let app: ReturnType<typeof createTestApp>['app'];
let cookie = '';
let userId = '';
let acc = '';
let n = 0;
let warnings: Array<[Record<string, unknown>, string]> = [];

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;
const raw = async (id: string) =>
  (await q('SELECT body_html FROM messages WHERE id = $1', [id]))[0]?.body_html;
const imageCount = async () => Number((await q('SELECT count(*) AS n FROM mail_inline_images'))[0].n);
const fetches = () => deps.engine.calls.filter((c) => c.method === 'fetchBody').length;

async function msg(fields: Record<string, unknown> = {}, folder = 'INBOX', html: string | null = null) {
  const messageId = `m${++n}@example.org`;
  const uid = deps.engine.seed(acc, folder, {
    messageId,
    body: { html, text: 'body text', attachments: [] },
    raw: new TextEncoder().encode('Subject: x\r\n\r\nbody'),
  });
  const row = { account_id: acc, folder, uid, message_id: messageId, subject: 's', ...fields };
  const cols = Object.keys(row);
  const [r] = await q(
    `INSERT INTO messages (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(row),
  );
  return { id: r.id as string, uid, messageId };
}

const get = async (id: string, query = '') => {
  const res = await app.request(`/api/mail/messages/${id}/body${query}`, { headers: { cookie } });
  const data = res.status === 200 ? await jsonOf(res) : null;
  return { status: res.status, prefetch: res.headers.get('x-prefetch'), data };
};

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

beforeEach(async () => {
  await q('DELETE FROM mail_inline_images');
  deps = createTestDeps();
  deps.db = t.db;
  warnings = [];
  vi.spyOn(deps.log, 'warn').mockImplementation(((...a: [Record<string, unknown>, string]) => {
    warnings.push(a);
  }) as never);
  vi.spyOn(deps.log, 'child').mockReturnValue(deps.log as never);
  runtime = new MailRuntime();
  ({ app } = createTestApp(deps, { routes: [mailRoutes(runtime, fakeOutbound().outbound)] }));
  userId = (
    await q(`INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`, [`inline-${++n}`])
  )[0].id;
  deps.users.add(userId);
  cookie = await loginCookie(deps, { userId });
  acc = (
    await q(`INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'w', $2) RETURNING id`, [
      userId,
      `w${n}@example.org`,
    ])
  )[0].id;
  for (const path of ['INBOX', 'Drafts', 'Archive']) {
    await q(`INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, $2, $2, '/')`, [acc, path]);
    deps.engine.addFolder(acc, path);
  }
});

const at = (m: { uid: number }) => ({ uid: m.uid, folder: 'INBOX' });

describe('storeBody and keepBodySettled', () => {
  it('store the images apart, each once, under a guard that is the raw column', async () => {
    const m = await msg();
    const [a, b] = [uri(bytes('a')), uri(bytes('b'))];
    const first = `<img src="${a}"><img src="${a}"><img src="${b}">`;
    expect(await storeBody(t.db, m.id, { html: first, cidsComplete: true })).toBe(true);
    const stored = await getStoredBody(t.db, m.id);
    expect(stored?.html).toBe(compactHtml(first).html + SETTLED);
    expect(await imageCount()).toBe(2);

    // The guard is the row as read: the shown HTML names no row.
    const next = { html: `<p>new</p><img src="${b}">` };
    expect(await storeBody(t.db, m.id, next, { over: { html: first + SETTLED, text: null, ...at(m) } })).toBe(
      false,
    );
    expect(
      await storeBody(t.db, m.id, next, { over: { html: stored?.html ?? null, text: null, ...at(m) } }),
    ).toBe(true);
    expect(await raw(m.id)).toBe(compactHtml(next.html).html);
  });

  it('settle a body stored either way, and take the images of an old one out', async () => {
    const whole = `<img src="cid:x"><img src="${uri(bytes('a'))}">`;
    const compact = compactHtml(whole).html;
    for (const html of [whole, compact]) {
      const m = await msg({ body_html: html });
      const kept = await keepBodySettled(t.db, m.id, { html, text: null, ...at(m) });
      expect(kept).toBe(compact + SETTLED);
      expect(await raw(m.id)).toBe(kept);
    }
    expect(await imageCount()).toBe(1);
  });

  it('write in the transaction of the caller when there is one', async () => {
    const m = await msg();
    await expect(
      t.db.transaction().execute(async (trx) => {
        expect(await storeBody(trx, m.id, { html: `<img src="${uri(bytes('a'))}">` })).toBe(true);
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await raw(m.id)).toBeNull();
    expect(await imageCount()).toBe(0);
  });
});

describe('saving the images of a body', () => {
  const imagesOf = (...seeds: string[]) =>
    compactHtml(seeds.map((s) => `<img src="${uri(bytes(s))}">`).join('')).images;
  const age = (days: number) => q(`UPDATE mail_inline_images SET used_at = now() - interval '${days} days'`);
  const oldest = async () =>
    Number((await q('SELECT extract(epoch FROM now() - min(used_at)) AS s FROM mail_inline_images'))[0].s);
  it('writes nothing for an image used in the last day, and marks an older one', async () => {
    const images = imagesOf('a', 'b');
    const rows = () => q('SELECT hash, xmin::text AS version FROM mail_inline_images ORDER BY hash');
    await saveInlineImages(t.db, images);
    const before = await rows();
    await saveInlineImages(t.db, images);
    expect(await rows()).toEqual(before);
    await age(3);
    await saveInlineImages(t.db, images);
    expect(await oldest()).toBeLessThan(60);
  });

  it('stores thousands of small images in a few statements', async () => {
    const html = Array.from({ length: 4000 }, (_, i) => `<img src="${uri(bytes(`s${i}`, 1600))}">`).join('');
    const { images } = compactHtml(html);
    for (let round = 0; round < 2; round++) {
      let statements = 0;
      const db = t.db.withPlugin({
        transformQuery: ({ node }) => {
          statements++;
          return node;
        },
        transformResult: async ({ result }) => result,
      });
      await saveInlineImages(db, images);
      expect(statements).toBeLessThanOrEqual(10);
      expect(await imageCount()).toBe(4000);
      expect(await oldest()).toBeLessThan(60);
      await age(3);
    }
    const m = await msg({ body_html: compactHtml(html).html, body_text: 'x' });
    expect((await get(m.id)).data.html).toBe(html);
  });

  it('does not store a body whose images could not be stored', async () => {
    const m = await msg();
    await q('ALTER TABLE mail_inline_images ADD CONSTRAINT refused CHECK (false) NOT VALID');
    try {
      await expect(storeBody(t.db, m.id, { html: `<img src="${uri(bytes('a'))}">` })).rejects.toThrow(
        'refused',
      );
      expect(await raw(m.id)).toBeNull();
    } finally {
      await q('ALTER TABLE mail_inline_images DROP CONSTRAINT refused');
    }
  });

  const concurrent = it.runIf(process.env.PLIMAIL_TEST_DATABASE_URL);

  concurrent('does not make one locked message hold up the others with the same logo', async () => {
    const html = `<img src="${uri(bytes('logo'))}">`;
    const [locked, free] = [await msg(), await msg()];
    let stuck: Promise<boolean> | undefined;
    await t.db.transaction().execute(async (trx) => {
      await sql`SELECT 1 FROM messages WHERE id = ${locked.id} FOR UPDATE`.execute(trx);
      stuck = storeBody(t.db, locked.id, { html });
      await new Promise((r) => setTimeout(r, 200));
      const start = Date.now();
      expect(await storeBody(t.db, free.id, { html })).toBe(true);
      expect(Date.now() - start).toBeLessThan(1000);
      expect(await raw(locked.id)).toBeNull();
    });
    expect(await stuck).toBe(true);
  });

  concurrent('waits for a cleanup that is deleting the image, then stores it again', async () => {
    const images = imagesOf('a');
    await saveInlineImages(t.db, images);
    await age(8);
    let saved: Promise<void> | undefined;
    await t.db.transaction().execute(async (trx) => {
      await sql`DELETE FROM mail_inline_images`.execute(trx);
      saved = saveInlineImages(t.db, images);
      await new Promise((r) => setTimeout(r, 200));
    });
    await saved;
    expect(await imageCount()).toBe(1);
    expect(await oldest()).toBeLessThan(60);
  });

  concurrent('stores again after a cleanup that locked the same images in another order', async () => {
    const images = imagesOf('a', 'b').sort((x, y) => (x.hash < y.hash ? -1 : 1));
    await saveInlineImages(t.db, images);
    await age(8);
    const drop = (trx: Database, i: number) =>
      sql`DELETE FROM mail_inline_images WHERE hash = ${Buffer.from(images[i]?.hash ?? '', 'hex')}`.execute(
        trx,
      );
    let saved: Promise<void> | undefined;
    await t.db.transaction().execute(async (trx) => {
      // Postgres stops the one whose timer ends first: the store.
      await sql`SET LOCAL deadlock_timeout = '30s'`.execute(trx);
      await drop(trx, 1);
      saved = saveInlineImages(t.db, images);
      saved.catch(() => {});
      await new Promise((r) => setTimeout(r, 200));
      await drop(trx, 0);
    });
    await saved;
    expect(await imageCount()).toBe(2);
    expect(await oldest()).toBeLessThan(60);
  });

  concurrent('many stores of the same images at once all succeed, during cleanups', async () => {
    const seeds = Array.from({ length: 40 }, (_, i) => `x${i}`);
    for (let round = 0; round < 5; round++) {
      await age(8);
      await Promise.all([
        ...Array.from({ length: 8 }, (_, i) =>
          saveInlineImages(t.db, i % 2 ? imagesOf(...seeds) : imagesOf(...[...seeds].reverse())),
        ),
        q("DELETE FROM mail_inline_images WHERE used_at < now() - interval '7 days'").catch((err) => {
          expect((err as { code?: string }).code).toBe('40P01');
        }),
      ]);
      expect(await imageCount()).toBeGreaterThanOrEqual(40);
      expect(await oldest()).toBeLessThan(60);
      await q('DELETE FROM mail_inline_images WHERE random() < 0.5');
    }
  });
});

describe('the body route', () => {
  it('stores a fetched body without its images, and the first open shows what the next ones show', async () => {
    const html = `<p style="color:#111">Hi</p><img src="${uri(bytes('a'))}"><img src="https://cdn.example/a.png">`;
    const m = await msg({}, 'INBOX', html);
    const first = await get(m.id);
    expect(first.data.html).toContain(uri(bytes('a')));
    expect(await raw(m.id)).toMatch(
      /^<!--plimail-inline:1--><p style="color:#111">Hi<\/p><img src="plimail-inline:[0-9a-f]{64}"/,
    );
    expect(await get(m.id)).toEqual(first);
    expect(fetches()).toBe(1);
    expect(warnings).toEqual([]);
  });

  it('serves a first open whole even when its body could not be stored', async () => {
    const m = await msg({}, 'INBOX', `<img src="${uri(bytes('a'))}">`);
    const fetchBody = deps.engine.fetchBody.bind(deps.engine);
    deps.engine.fetchBody = async (ref, opts) => {
      const body = await fetchBody(ref, opts);
      // The row moves during the fetch: the guard refuses the write.
      await q("UPDATE messages SET folder = 'Archive' WHERE id = $1", [m.id]);
      return body;
    };
    expect((await get(m.id)).data.html).toContain(uri(bytes('a')));
    expect(await raw(m.id)).toBeNull();
  });

  it('serves a body stored before (images inside), one stored now and a mix alike', async () => {
    const [a, b] = [uri(bytes('a')), uri(bytes('b'))];
    const whole = `<img src="${a}"><img src="${b}">`;
    const now = await msg();
    await storeBody(t.db, now.id, { html: whole, text: 'x', cidsComplete: true });
    const compact = (await raw(now.id)) as string;
    const mixed = compact.replace(/plimail-inline:[0-9a-f]{64}/, a);
    const answers = [];
    for (const html of [compact, whole + SETTLED, mixed])
      answers.push((await get((await msg({ body_html: html, body_text: 'x' })).id)).data);
    expect(answers[0].html).toBe(whole);
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(fetches()).toBe(0);
  });

  it('gives the text of a sender who writes a reference back as written, without a fetch', async () => {
    const text = `<p>plimail-inline:${'a'.repeat(64)}</p>`;
    const m = await msg({}, 'INBOX', text);
    expect((await get(m.id)).data.html).toBe(text);
    expect((await get(m.id)).data.html).toBe(text);
    expect(fetches()).toBe(1);
    expect(warnings).toEqual([]);
  });

  it('reads no reference in a body stored before, whatever the table holds', async () => {
    const { images } = compactHtml(`<img src="${uri(bytes('a'))}">`);
    await saveInlineImages(t.db, images);
    const text = `<p>plimail-inline:${images[0]?.hash}</p>`;
    const m = await msg({
      body_html: `${text}<img src="plimail-inline:${images[0]?.hash}">`,
      body_text: 'x',
    });
    expect((await get(m.id)).data.html).toBe(`${text}<img>`);
    expect(await inlineImageChars(t.db, m.id)).toBe(0);
    expect((await withInlineImages(t.db, `${text}x`)).html).toBe(`${text}x`);
    expect(fetches()).toBe(0);
  });

  it('takes a body whose images are far too much for one that lost them', async () => {
    const good = `<p>good</p><img src="${uri(bytes('b'))}">`;
    const big = compactHtml(`<img src="${uri(bytes('big', 3_000_000))}">`);
    await saveInlineImages(t.db, big.images);
    const m = await msg(
      { body_html: big.html + `<img src="plimail-inline:${big.images[0]?.hash}">`.repeat(20) },
      'INBOX',
      good,
    );
    expect((await withInlineImages(t.db, await raw(m.id))).missing).toHaveLength(1);
    expect((await get(m.id)).data.html).toContain(`<p>good</p><img src="${uri(bytes('b'))}"`);
    expect(warnings).toHaveLength(1);
    // The fetch fails: the mail still opens.
    const lost = await msg({
      body_html: big.html + `<img src="plimail-inline:${big.images[0]?.hash}">`.repeat(20),
    });
    deps.engine.failNext('fetchBody');
    expect((await get(lost.id)).data.html).toBe('<img src="data:,">'.repeat(21));
  });

  it('fetches a body again when an image is lost, says so, and declines a prefetch', async () => {
    const html = `<img src="${uri(bytes('a'))}">`;
    for (const folder of ['INBOX', 'Drafts']) {
      const m = await msg({}, folder, html);
      const first = await get(m.id);
      const before = fetches();
      await q('DELETE FROM mail_inline_images');
      expect(await get(m.id, '?prefetch=1')).toMatchObject({ status: 204, prefetch: 'repair' });
      expect(fetches()).toBe(before);
      warnings = [];
      expect(await get(m.id)).toEqual(first);
      expect(fetches()).toBe(before + 1);
      expect(warnings).toEqual([
        [{ messageId: m.id, missing: 1 }, expect.stringContaining('without its images')],
      ]);
      expect(await imageCount()).toBe(1);
      await get(m.id);
      expect(fetches()).toBe(before + 1);
    }
  });

  it('keeps what the engine stored when it restores the images of an unchanged row', async () => {
    const html = `<img src="${uri(bytes('a'))}">`;
    const attachments = [
      { part: '2', filename: 'a.pdf', type: 'application/pdf', size: 3, encoding: 'base64' },
    ];
    const m = await msg({}, 'INBOX', html);
    await storeBody(t.db, m.id, { html, text: 'x', attachments, cidsComplete: true });
    await q('DELETE FROM mail_inline_images');
    const fetchBody = deps.engine.fetchBody.bind(deps.engine);
    deps.engine.fetchBody = async (ref, opts) => {
      await storeBody(t.db, m.id, { html, text: 'x', attachments, cidsComplete: true });
      return fetchBody(ref, opts);
    };
    const { data } = await get(m.id);
    expect(data.html).toBe(html);
    expect(data.attachments).toEqual(attachments);
  });

  it('still opens the mail when the fetch fails or brings nothing, and does not retry at once', async () => {
    const compact = compactHtml(`<p>Hi</p><img src="${uri(bytes('a'))}">`).html;
    const failing = await msg({ body_html: compact });
    deps.engine.failNext('fetchBody');
    const empty = await msg({ body_html: compact });
    const found = deps.engine.messages(acc, 'INBOX').find((x) => x.uid === empty.uid);
    if (found) found.body = { html: null, text: null, attachments: [] };
    for (const m of [failing, empty]) {
      const before = fetches();
      expect((await get(m.id)).data.html).toBe('<p>Hi</p><img src="data:,">');
      expect((await get(m.id)).data.html).toBe('<p>Hi</p><img src="data:,">');
      expect(fetches()).toBe(before + 1);
      // The reference stays: the image comes back with a later fetch.
      expect(await raw(m.id)).toContain(compact);
    }
  });

  it('repairs a stale body that has references: the guard is the raw row', async () => {
    const stale = compactHtml(`<img src="cid:gone@x"><img src="${uri(bytes('a'))}">`);
    const m = await msg({ body_html: stale.html }, 'INBOX', `<p>fresh</p><img src="${uri(bytes('b'))}">`);
    await storeBody(t.db, (await msg()).id, { html: `<img src="${uri(bytes('a'))}">` });
    const { data } = await get(m.id);
    expect(data.html).toContain('fresh');
    expect(await raw(m.id)).toMatch(/^<!--plimail-inline:1--><p>fresh<\/p><img src="plimail-inline:/);
  });

  it('prints the images', async () => {
    const m = await msg();
    await storeBody(t.db, m.id, { html: `<img src="${uri(bytes('a'))}">`, cidsComplete: true });
    const res = await app.request(`/api/mail/messages/${m.id}/render`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain(uri(bytes('a')));
    expect(page).not.toContain('plimail-inline');
  });
});

describe('the IMAP body service', () => {
  const LOGO = bytes('logo');
  const HTML = '<p>Hello</p><img src="cid:logo@x">';
  const structure = {
    type: 'multipart/related',
    childNodes: [
      { part: '1', type: 'text/html', parameters: { charset: 'utf-8' }, size: HTML.length },
      { part: '2', type: 'image/png', id: '<logo@x>', disposition: 'inline', size: LOGO.length },
    ],
  };
  function service() {
    const calls: string[] = [];
    let mode: 'ok' | 'gone' | 'down' = 'ok';
    const client = {
      mailbox: false,
      getMailboxLock: async () => ({ release() {} }),
      async fetchOne() {
        calls.push('fetchOne');
        if (mode === 'down') throw new Error('Mailbox does not exist');
        return mode === 'gone' ? false : { uid: 1, bodyStructure: structure, envelope: {} };
      },
      async download(_uid: string, part: string) {
        return { meta: {}, content: Readable.from([part === '1' ? Buffer.from(HTML) : LOGO]) };
      },
    };
    const warn = vi.fn();
    const svc = createBodyService({
      db: t.db,
      withClient: async (_a, fn) => fn(client as never),
      log: { warn },
    });
    const read = (m: { id: string; uid: number }) =>
      svc.fetchBody({ id: m.id, accountId: acc, folder: 'INBOX', uid: m.uid });
    return { read, calls, warn, set: (m: typeof mode) => (mode = m) };
  }

  it('stores the images apart and gives them back, from the server and from the row', async () => {
    const s = service();
    const m = await msg();
    const first = await s.read(m);
    expect(first.html).toContain(uri(LOGO));
    expect(await raw(m.id)).toMatch(/plimail-inline:[0-9a-f]{64}/);
    expect(await raw(m.id)).not.toContain('base64');
    expect((await s.read(m)).html).toBe(first.html);
    expect(s.calls).toHaveLength(1);
    expect(s.warn).not.toHaveBeenCalled();
  });

  it('downloads again when an image is lost, over the raw row', async () => {
    const s = service();
    const m = await msg();
    const first = await s.read(m);
    await q('DELETE FROM mail_inline_images');
    expect((await s.read(m)).html).toBe(first.html);
    expect(s.warn).toHaveBeenCalledTimes(1);
    expect(s.warn).toHaveBeenCalledWith({ id: m.id, missing: 1 }, expect.any(String));
    expect(await imageCount()).toBe(1);
    // Neither an unreachable server nor a message gone from it gives a body with a hole a caller could store.
    await q('DELETE FROM mail_inline_images');
    for (const mode of ['down', 'gone'] as const) {
      s.set(mode);
      await expect(s.read(m)).rejects.toThrow();
      expect(await raw(m.id)).toMatch(/plimail-inline:[0-9a-f]{64}/);
    }
  });

  it('replaces a stale body that holds references', async () => {
    const s = service();
    const m = await msg();
    await storeBody(t.db, m.id, { html: `<img src="cid:logo@x"><img src="${uri(bytes('a'))}">` });
    expect((await s.read(m)).html).toContain('Hello');
    expect(await raw(m.id)).toContain('Hello');
    expect(s.warn).not.toHaveBeenCalled();
  });
});

describe('the other writers and copies', () => {
  it('a saved draft keeps its images apart and opens with them', async () => {
    const raws = (html: string) =>
      Buffer.from(
        `From: me@example.org\r\nTo: you@example.org\r\nSubject: d\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}`,
      );
    const store = new PgSendStore(t.db);
    const html = `<p>Draft</p><img src="${uri(bytes('a'))}">`;
    const write = (body: string) =>
      store.writeDraftRow(acc, 'Drafts', 900, { messageId: '<d@x>', raw: raws(body), keepBody: true });
    await write(html);
    const [{ id }] = await q("SELECT id FROM messages WHERE account_id = $1 AND folder = 'Drafts'", [acc]);
    expect(await raw(id)).toMatch(/plimail-inline:[0-9a-f]{64}/);
    expect(await raw(id)).not.toContain('base64');
    expect((await get(id)).data.html).toContain(html);
    await write(`${html}<img src="${uri(bytes('b'))}">`);
    expect((await get(id)).data.html).toContain(uri(bytes('b')));
    expect(await imageCount()).toBe(2);
  });

  it('an encrypted draft is known by its row, which keeps nothing of it', async () => {
    const store = new PgSendStore(t.db);
    const armored = '-----BEGIN PGP MESSAGE-----\r\n\r\nwcBMA0\r\n=abcd\r\n-----END PGP MESSAGE-----';
    const mail = `From: me@example.org\r\nSubject: d\r\nContent-Type: multipart/encrypted; protocol="application/pgp-encrypted"; boundary="b"\r\n\r\n--b\r\nContent-Type: application/pgp-encrypted\r\n\r\nVersion: 1\r\n\r\n--b\r\nContent-Type: application/octet-stream\r\n\r\n${armored}\r\n--b--\r\n`;
    await store.writeDraftRow(acc, 'Drafts', 902, {
      messageId: '<s@x>',
      raw: Buffer.from(mail),
      keepBody: false,
    });
    expect(await store.rowSnippet(acc, 'Drafts', 902)).toBe('-----BEGIN PGP MESSAGE-----');
    expect(await store.rowSnippet(acc, 'Drafts', 999)).toBeUndefined();
    const [row] = await q(
      "SELECT body_html, body_text, has_attachments FROM messages WHERE account_id = $1 AND uid = '902'",
      [acc],
    );
    expect(row).toEqual({ body_html: null, body_text: null, has_attachments: false });
  });

  it('a draft that writes our marker itself comes back as written', async () => {
    const store = new PgSendStore(t.db);
    const { images } = compactHtml(`<img src="${uri(bytes('a'))}">`);
    await saveInlineImages(t.db, images);
    const plain = `<!--plimail-inline:1--><p>plimail-inline:${images[0]?.hash}</p>`;
    for (const html of [plain, `${plain}<img src="${uri(bytes('b'))}">`]) {
      const mail = `From: me@example.org\r\nSubject: d\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}`;
      await store.writeDraftRow(acc, 'Drafts', 901, {
        messageId: '<f@x>',
        raw: Buffer.from(mail),
        keepBody: true,
      });
      const [{ id }] = await q("SELECT id FROM messages WHERE account_id = $1 AND uid = '901'", [acc]);
      const stored = await raw(id);
      expect((await withInlineImages(t.db, stored)).html?.trim()).toBe(html);
      const kept = await keepBodySettled(t.db, id, { html: stored, text: null, uid: 901, folder: 'Drafts' });
      if (kept) expect((await withInlineImages(t.db, kept)).html).toContain(html);
    }
  });

  it('a moved message still has its images', async () => {
    const html = `<img src="${uri(bytes('a'))}">`;
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const m = await msg();
      await storeBody(t.db, m.id, { html, text: 'x', cidsComplete: true });
      ids.push(m.id);
    }
    const [one, two] = await ownedMessages(t.db, userId, ids);
    if (!one || !two) throw new Error('not seeded');
    await relocate({ db: t.db } as never, one, 'Archive', 5001, false);
    await relocateMany({ db: t.db } as never, [{ row: two, newUid: 5002 }], 'Archive');
    const moved = await q("SELECT id FROM messages WHERE account_id = $1 AND folder = 'Archive'", [acc]);
    expect(moved).toHaveLength(2);
    for (const { id } of moved) expect((await get(id)).data.html).toBe(html);
    expect(fetches()).toBe(0);
  });
});
