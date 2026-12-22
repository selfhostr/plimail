// The images of a body as URLs (`inlineImages=url`): what the body routes give, and who the image route answers.
// Bodies are stored through the real store on a real schema (PGlite, or PLIMAIL_TEST_DATABASE_URL).
import { createHmac, randomBytes } from 'node:crypto';
import { deriveKey } from '@plimail/core';
import { blockRemoteImages, compactHtml, inlineHashesOf, sanitizeEmail, storeBody } from '@plimail/mime';
import pngjs from 'pngjs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import {
  createTestApp,
  createTestDeps,
  loginCookie,
  TEST_ENCRYPTION_KEY,
  type TestDeps,
} from '../testing.ts';
import { imageSigner } from './imageProxy.ts';
import { imageRoomCss, inlineImageSigner } from './inlineImageUrls.ts';

const png = (width: number, height: number) => {
  const image = new pngjs.PNG({ width, height });
  randomBytes(4000).copy(image.data);
  return pngjs.PNG.sync.write(image);
};
const uri = (b: Buffer, type = 'image/png') => `data:${type};base64,${b.toString('base64')}`;
const LOGO = png(70, 40);
const PHOTO = png(90, 30);
const SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><!--${'x'.repeat(3000)}--></svg>`);
const URLS = /\/api\/mail\/inline\/[0-9a-f]{64}\?s=[\w-]{32}/g;

let t: TestDb;
let deps: TestDeps;
let app: ReturnType<typeof createTestApp>['app'];
let n = 0;
const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows;

async function person() {
  const [{ id: userId }] = await q(
    `INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id`,
    [`urls-${++n}`],
  );
  deps.users.add(userId);
  const cookie = await loginCookie(deps, { userId });
  const [{ id: account }] = await q(
    `INSERT INTO email_accounts (user_id, name, email_address) VALUES ($1, 'w', $2) RETURNING id`,
    [userId, `u${n}@example.org`],
  );
  await q(`INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'INBOX', 'INBOX', '/')`, [
    account,
  ]);
  deps.engine.addFolder(account, 'INBOX');
  const get = (path: string, headers: Record<string, string> = {}) =>
    app.request(path, { headers: { cookie, ...headers } });
  return {
    userId: userId as string,
    cookie,
    get,
    /** A mail as received: sanitized, then stored. */
    async mail(html: string) {
      const uid = deps.engine.seed(account, 'INBOX', {
        messageId: `u${++n}@example.org`,
        body: { html, text: 'x', attachments: [] },
      });
      const [{ id }] = await q(
        `INSERT INTO messages (account_id, folder, uid, subject) VALUES ($1, 'INBOX', $2, 's') RETURNING id`,
        [account, uid],
      );
      const clean = sanitizeEmail(html, { onWarning: () => {} });
      await storeBody(t.db, id, { html: clean, text: 'x', cidsComplete: true });
      return id as string;
    },
    body: async (id: string, query = '?inlineImages=url') =>
      (await (await get(`/api/mail/messages/${id}/body${query}`)).json()) as {
        html: string;
        darkCss: string;
      },
    page: async (id: string, query = '?inlineImages=url') =>
      (await get(`/api/mail/messages/${id}/render${query}`)).text(),
  };
}

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());
beforeEach(async () => {
  await q('DELETE FROM mail_inline_images');
  deps = createTestDeps();
  deps.db = t.db;
  ({ app } = createTestApp(deps));
});

describe('inlineImages=url', () => {
  it('gives the URL of each image wherever the body holds it, and nothing changes without it', async () => {
    const u = await person();
    const html = `<style>.a{background:url(${uri(PHOTO)})}@media (prefers-color-scheme: dark){.a{background:url(${uri(LOGO)})}}</style><img src="${uri(LOGO)}" width="70" /><p style="background:url(${uri(PHOTO)})">x</p><img src="${uri(LOGO)}" srcset="${uri(LOGO)} 1x, ${uri(PHOTO)} 2x" />`;
    const id = await u.mail(html);
    const [data, urls] = [await u.body(id, ''), await u.body(id)];
    expect(data.html).toContain(uri(LOGO));
    expect(JSON.stringify(data)).not.toContain('/api/mail/inline/');
    expect(urls.html).not.toContain('base64');
    expect(urls.darkCss).toMatch(URLS);
    // The same body, but for the images: each URL answers the bytes of the `data:` URI it stands for.
    let same = JSON.stringify(urls);
    const seen = new Set(same.match(URLS));
    expect(seen.size).toBe(2);
    for (const url of seen) {
      const res = await u.get(url);
      expect(res.status).toBe(200);
      same = same.replaceAll(url, uri(Buffer.from(await res.arrayBuffer())));
    }
    expect(same).toBe(JSON.stringify(data));
  });

  it('gives one URL to an image all the mails of a user share, another to each user', async () => {
    const [a, b] = [await person(), await person()];
    const url = async (u: typeof a, html: string) => (await u.body(await u.mail(html))).html.match(URLS)?.[0];
    const first = await url(a, `<img src="${uri(LOGO)}">`);
    expect(first).toBeTruthy();
    expect(await url(a, `<p>Answer</p><img src="${uri(LOGO)}" width="20">`)).toBe(first);
    const other = await url(b, `<img src="${uri(LOGO)}">`);
    expect(other?.split('?')[0]).toBe(first?.split('?')[0]);
    expect(other).not.toBe(first);
  });

  it('reads no image: which exist, their size and first bytes are enough', async () => {
    const u = await person();
    const id = await u.mail(`<img src="${uri(LOGO)}"><img src="${uri(PHOTO)}">`);
    const run = vi.spyOn(t.db.getExecutor(), 'executeQuery');
    await u.body(id);
    await u.page(id);
    const queries = run.mock.calls
      .map(([compiled]) => compiled.sql.replace(/\s+/g, ' '))
      .filter((text) => text.includes('mail_inline_images'));
    run.mockRestore();
    expect(queries).toHaveLength(2);
    for (const text of queries) {
      expect(text).toContain('substring(content FROM 1 FOR 16)');
      expect(text.replace(/substring\(content[^)]*\)/, '')).not.toContain('content');
    }
  });

  it('keeps a data: URI for an image that is not a raster one', async () => {
    const u = await person();
    // Its declared type does not make it one: the route would refuse the bytes.
    for (const type of ['image/svg+xml', 'image/png']) {
      const id = await u.mail(`<img src="${uri(SVG, type)}"><img src="${uri(LOGO)}">`);
      const { html } = await u.body(id);
      expect(html).toContain(uri(SVG, type));
      expect(html.match(URLS)).toHaveLength(1);
      expect(html).toBe((await u.body(id, '')).html.replace(uri(LOGO), html.match(URLS)?.[0] as string));
    }
  });

  it('fetches the body again for an image the table lost, and says so', async () => {
    const u = await person();
    const html = `<img src="${uri(LOGO)}"><img src="${uri(PHOTO)}">`;
    const id = await u.mail(html);
    const first = await u.body(id);
    const warn = vi.spyOn(deps.log, 'warn');
    vi.spyOn(deps.log, 'child').mockReturnValue(deps.log as never);
    ({ app } = createTestApp(deps));
    await q('DELETE FROM mail_inline_images WHERE width = 70');
    const prefetch = await u.get(`/api/mail/messages/${id}/body?inlineImages=url&prefetch=1`);
    expect([prefetch.status, prefetch.headers.get('x-prefetch')]).toEqual([204, 'repair']);
    expect(deps.engine.calls.filter((c) => c.method === 'fetchBody')).toHaveLength(0);
    expect((await u.body(id)).html).toBe(first.html);
    expect(deps.engine.calls.filter((c) => c.method === 'fetchBody')).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith({ messageId: id, missing: 1 }, 'stored body without its images');
    for (const url of first.html.match(URLS) ?? []) expect((await u.get(url)).status).toBe(200);
  });

  it('shows a lost image it cannot get back as a broken one', async () => {
    const u = await person();
    const id = await u.mail(`<img src="${uri(LOGO)}">`);
    await q('DELETE FROM mail_inline_images');
    deps.engine.failNext('fetchBody');
    expect((await u.body(id)).html).toMatch(/^<img src="data:," /);
  });

  it('gives no URL to an image it could not store', async () => {
    const u = await person();
    const id = await u.mail(`<img src="${uri(LOGO)}">`);
    await q('UPDATE messages SET body_html = NULL, body_text = NULL WHERE id = $1', [id]);
    await q('DELETE FROM mail_inline_images');
    await q(
      `CREATE FUNCTION no_image() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'full'; END $$ LANGUAGE plpgsql`,
    );
    await q(
      'CREATE TRIGGER no_image BEFORE INSERT ON mail_inline_images FOR EACH ROW EXECUTE FUNCTION no_image()',
    );
    try {
      const { html } = await u.body(id);
      expect(html).toContain(uri(LOGO));
      expect(html).not.toMatch(URLS);
    } finally {
      await q('DROP TRIGGER no_image ON mail_inline_images');
      await q('DROP FUNCTION no_image');
    }
  });
});

describe('a reference the sender wrote', () => {
  it('is never signed, whether the image exists or not', async () => {
    const [victim, u] = [await person(), await person()];
    const stored = await victim.mail(`<img src="${uri(LOGO)}">`);
    const [{ body_html }] = await q('SELECT body_html FROM messages WHERE id = $1', [stored]);
    const [hash] = inlineHashesOf(body_html);
    const ref = `plimail-inline:${hash}`;
    const path = `/api/mail/inline/${hash}`;
    const wrote = [
      `<p>${ref} ${path}</p>`,
      `<p title="${ref}">x</p>`,
      `<img src="${ref}"><img src="${path}"><img src="${path}?s=${'A'.repeat(32)}">`,
      `<p style="background:url(${ref})">x</p><table background="${ref}"><tr><td>x</td></tr></table>`,
      `<style>.a{background:url(${ref})}.b{content:"${ref}"}</style><p>x</p>`,
      `<img src="https://x.example/a.png" srcset="${ref} 2x, ${path} 3x">`,
    ];
    // Next to a real image too, so that the signing pass runs on the body.
    for (const html of [...wrote, ...wrote.map((w) => `${w}<img src="${uri(PHOTO)}">`)]) {
      const id = await u.mail(html);
      for (const query of ['?inlineImages=url', '?inlineImages=url&remoteImages=1']) {
        for (const answer of [(await u.body(id, query)).html, await u.page(id, query)]) {
          expect(answer, html).not.toContain(
            `${hash}?s=${inlineImageSigner(TEST_ENCRYPTION_KEY, u.userId)(hash as string)}`,
          );
          expect(
            (answer.match(URLS) ?? []).filter(
              (x) => x.includes(hash as string) && !x.endsWith('A'.repeat(32)),
            ),
          ).toEqual([]);
        }
      }
    }
    expect((await u.body(await u.mail(wrote[0] as string))).html).toBe(wrote[0]);
  });

  it('is never signed in a body stored before, which holds it as the sender wrote it', async () => {
    const u = await person();
    const [hash] = compactHtml(`<img src="${uri(LOGO)}">`).images.map((i) => i.hash);
    await u.mail(`<img src="${uri(LOGO)}">`);
    const ref = `plimail-inline:${hash}`;
    for (const html of [
      `<p>${ref} </p><img src="${ref}">`,
      `<style>.a{background:url(${ref})}</style><p>x</p>`,
    ]) {
      const id = await u.mail('<p>x</p>');
      await q('UPDATE messages SET body_html = $2 WHERE id = $1', [id, html]);
      for (const answer of [(await u.body(id)).html, await u.page(id)]) {
        expect(answer).not.toMatch(URLS);
        expect(answer).not.toContain('base64');
      }
    }
  });

  it('frees nothing in a mail with an @import, whose images are all URLs or all data: URIs', async () => {
    const u = await person();
    const [hash] = compactHtml(`<img src="${uri(LOGO)}">`).images.map((i) => i.hash);
    const tracker = 'https://tracker.example/open/abc.gif';
    const written = `<p>@import plimail-inline:${hash}</p><style>.z{--a:plimail-inline:${hash}*"*/;}.b{background:\\75rl(${tracker})}/*"}</style><div class="b">x</div>`;
    for (const [images, urls] of [
      [`<img src="${uri(LOGO)}">`, 1],
      [`<img src="${uri(LOGO)}"><img src="${uri(SVG, 'image/svg+xml')}">`, 0],
    ] as const) {
      const id = await u.mail(`${images}${written}`);
      const { html } = await u.body(id);
      expect(html.match(URLS) ?? []).toHaveLength(urls);
      expect(html.split(uri(LOGO))).toHaveLength(urls ? 1 : 2);
      expect(html).toContain(`@import plimail-inline:${hash}</p>`);
      expect(blockRemoteImages(html)).toBe(html);
      // But for the URLs, the same answer as without them.
      const data = (await u.body(id, '')).html;
      expect(html.replace(URLS, uri(LOGO))).toBe(data);
    }
  });
});

describe('a mail whose CSS the blocker joins', () => {
  const HASH = compactHtml(`<img src="${uri(LOGO)}">`).images[0]?.hash;
  const REMOTE = '"https://z.example/a.css"';
  const LIVE = '.b{height:50px;background:\\75rl(https://tracker.example/open/abc.gif)} /*"*/';
  // The sanitizer removes `[data-ogsc]{}`: the @import it did not see is in the stored body, and blocking removes that.
  const JOINED: Array<[string, string]> = [
    ['@import', `.z{color:red}/*"*plimail-in@im[data-ogsc]{}port ${REMOTE};line:${HASH}{} ${LIVE}`],
    ['capitals', `.z{color:red}/*"*plimail-in@IM[data-ogsc]{}PORT ${REMOTE};line:${HASH}{} ${LIVE}`],
    ['an escape', `.z{color:red}/*"*plimail-in@\\69m[data-ogsc]{}port ${REMOTE};line:${HASH}{} ${LIVE}`],
    ['a late escape', `.z{color:red}/*"*plimail-in@imp[data-ogsc]{}o\\72 t ${REMOTE};line:${HASH}{} ${LIVE}`],
    ['a comment', `.z{color:red}/*"*plimail-in@im[data-ogsc]{}port/**/${REMOTE};line:${HASH}{} ${LIVE}`],
    [
      'the hash cut',
      `.z{color:red}/*"*plimail-inline:${HASH?.slice(0, 9)}@im[data-ogsc]{}port ${REMOTE};${HASH?.slice(9)}{} ${LIVE}`,
    ],
  ];
  const inert = (html: string) => expect(blockRemoteImages(html)).toBe(html);

  it.each(JOINED)('names no image it did not name as stored, through both routes: %s', async (_name, css) => {
    const u = await person();
    const dark = `@media (prefers-color-scheme: dark){${css}}`;
    for (const style of [css, dark]) {
      const id = await u.mail(`<img src="${uri(LOGO)}"><style>${style}</style><div class="b">x</div>`);
      for (const query of ['?inlineImages=url', '']) {
        const { html, darkCss } = await u.body(id, query);
        inert(html);
        inert(`<style>${darkCss ?? ''}</style>`);
        expect(html).toContain(query ? '/api/mail/inline/' : uri(LOGO));
        expect(`${html}${darkCss}`).not.toMatch(/\*(?:\/api|data:image)/);
        for (const theme of ['light', 'dark']) {
          const page = await u.page(id, `${query || '?'}&theme=${theme}`.replace('?&', '?'));
          inert(page);
          expect(page).not.toMatch(/\*(?:\/api|data:image)/);
        }
      }
    }
  });
});

describe('mail.getInlineImage', () => {
  const urlOf = async (u: Awaited<ReturnType<typeof person>>, bytes: Buffer, type?: string) =>
    (await u.body(await u.mail(`<img src="${uri(bytes, type)}">`))).html.match(URLS)?.[0] as string;

  it('answers the bytes, cached for a year, under headers that keep them an image', async () => {
    const u = await person();
    // Declared as something else by the sender: served as what the bytes are.
    const url = await urlOf(u, LOGO, 'image/gif');
    const res = await u.get(url);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(LOGO)).toBe(true);
    const headers = {
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'cross-origin-resource-policy': 'same-origin',
      'referrer-policy': 'no-referrer',
      etag: expect.stringMatching(/^"[0-9a-f]{40}"$/),
    };
    expect(Object.fromEntries(res.headers)).toMatchObject({
      ...headers,
      'content-type': 'image/png',
      'content-length': String(LOGO.length),
    });
    const again = await u.get(url, { 'If-None-Match': res.headers.get('etag') as string });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe('');
    expect(Object.fromEntries(again.headers)).toMatchObject(headers);
    expect((await u.get(url, { 'If-None-Match': '"other"' })).status).toBe(200);
  });

  it('answers the same 404 to everyone else, whether the image exists or not', async () => {
    const [u, other] = [await person(), await person()];
    const url = await urlOf(u, LOGO);
    const [path, s] = url.split('?s=') as [string, string];
    const hash = path.split('/').pop() as string;
    const unknown = 'b'.repeat(64);
    const key = deps.config.encryptionKey;
    const etag = (await u.get(url)).headers.get('etag') as string;
    const proxyKeySignature = createHmac('sha256', deriveKey(key, 'image-proxy-reference'))
      .update(`${u.userId}\n${hash}`)
      .digest('base64url')
      .slice(0, 32);
    const refused: Array<[string, () => Response | Promise<Response>]> = [
      ['another user', () => other.get(url)],
      ['another user who has the ETag', () => other.get(url, { 'If-None-Match': etag })],
      ['no signature', () => u.get(path)],
      ['an empty one', () => u.get(`${path}?s=`)],
      ['a cut one', () => u.get(`${path}?s=${s.slice(0, -1)}`)],
      ['a wrong one', () => u.get(`${path}?s=${'A'.repeat(32)}`)],
      ['a very long one', () => u.get(`${path}?s=${'A'.repeat(5000)}`)],
      ['one of the image proxy', () => u.get(`${path}?s=${imageSigner(key, u.userId)(hash, '')}`)],
      ['one under the key of the image proxy', () => u.get(`${path}?s=${proxyKeySignature}`)],
      ['the one of another image', () => u.get(`/api/mail/inline/${unknown}?s=${s}`)],
      ['an unknown image', () => u.get(`/api/mail/inline/${unknown}?s=${'A'.repeat(32)}`)],
      [
        'an unknown image, signed',
        () => u.get(`/api/mail/inline/${unknown}?s=${inlineImageSigner(key, u.userId)(unknown)}`),
      ],
      ['no hash, signed', () => u.get(`/api/mail/inline/x?s=${inlineImageSigner(key, u.userId)('x')}`)],
      [
        'the hash in capitals',
        () => u.get(`${path.toUpperCase().replace('/API/MAIL/INLINE', '/api/mail/inline')}?s=${s}`),
      ],
    ];
    const answers: Array<Record<string, string>> = [];
    for (const [name, ask] of refused) {
      const res = await ask();
      const headers = Object.fromEntries(res.headers);
      delete headers['x-request-id'];
      delete headers['set-cookie']; // the session, renewed by every answer
      expect([name, res.status, await res.text()]).toEqual([name, 404, '']);
      expect(headers['cache-control']).toBe('no-store');
      expect(headers.etag).toBeUndefined();
      answers.push(headers);
    }
    for (const headers of answers) expect(headers).toEqual(answers[0]);
  });

  it('needs the session, unlocked, as the image proxy does', async () => {
    const u = await person();
    const url = await urlOf(u, LOGO);
    expect((await app.request(url)).status).toBe(401);
    const locked = await loginCookie(deps, { userId: u.userId, locked: true });
    expect((await app.request(url, { headers: { cookie: locked } })).status).toBe(423);
  });
});

describe('the room of an image not loaded yet', () => {
  it('is in the page, ahead of the CSS of the mail, and in the page with URLs only', async () => {
    const u = await person();
    const id = await u.mail(`<style>.a{color:red}</style><img src="${uri(LOGO)}">`);
    const page = await u.page(id);
    const [url] = page.match(URLS) as string[];
    const rule = `:where(img[src="${url}"]:not([srcset])){contain:inline-size;contain-intrinsic-size:70px 40px;aspect-ratio:auto 70/40}`;
    expect(page).toContain(`<style>${rule}\n@supports `);
    expect(page.indexOf(rule)).toBeLessThan(page.indexOf('.a{color:red}'));
    expect(await u.page(id, '')).not.toContain('contain-intrinsic-size');
    expect((await u.body(id)).html).not.toContain('contain-intrinsic-size');
  });

  it('is left alone when the size is unknown, the image is not in the page, or the mail sizes images its own way', () => {
    const url = `/api/mail/inline/${'a'.repeat(64)}?s=x`;
    const css = (html: string, size: { width: number; height: number } | null = { width: 7, height: 4 }) =>
      imageRoomCss(html, new Map([['a'.repeat(64), { url, size }]]));
    const img = `<img src="${url}">`;
    expect(css(img)).toContain('7px 4px');
    expect(css(`<style>p::before{content:"-"}.b{background-size:contain}</style>${img}`)).toContain(
      '7px 4px',
    );
    expect(css(img, null)).toBe('');
    expect(css('<p>x</p>')).toBe('');
    for (const rule of [
      'aspect-ratio:auto',
      'IMAGE-orientation : none',
      'content:url(data:,)',
      'contain-intrinsic-size:1px',
    ])
      expect(css(`<style>img{${rule}}</style>${img}`), rule).toBe('');
    // Linear on a mail made to be slow.
    const start = performance.now();
    css(`<style>${'content:'.repeat(200_000)}</style>${img}`);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
