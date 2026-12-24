// mail.renderBody (specs/api/mail-read.md#mailrenderbody): the body of mail.getBody as a sandboxed page.
import { randomUUID } from 'node:crypto';
import { RENDER_BODY_CSP } from '@plimail/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../testing/db.ts';
import { createTestApp, createTestDeps, jsonOf, loginCookie, type TestDeps } from '../testing.ts';

const XRW = { 'X-Requested-With': 'Plimail' };
const CSP =
  "sandbox allow-same-origin allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src 'self' data:; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

type Row = Record<string, unknown>;
let t: TestDb;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.close();
});

const q = async (text: string, values: unknown[] = []) => (await t.pool.query(text, values)).rows as Row[];

async function insert(table: string, row: Row): Promise<string> {
  const cols = Object.keys(row);
  const [r] = await q(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    Object.values(row),
  );
  return r?.id as string;
}

/** A fresh app and a signed-in user with one account and an INBOX. */
async function world(preferences: Row = {}) {
  const deps: TestDeps = createTestDeps();
  deps.db = t.db;
  const { app } = createTestApp(deps);
  const tag = `r-${++n}-${randomUUID().slice(0, 8)}`;
  const userId = await insert('users', {
    username: tag,
    password_hash: 'x',
    preferences: JSON.stringify(preferences),
  });
  deps.users.add(userId);
  const cookie = await loginCookie(deps, { userId });
  const accountId = await insert('email_accounts', {
    user_id: userId,
    name: 'Work',
    email_address: `${tag}@example.org`,
  });
  await q("INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'INBOX', 'INBOX', '/')", [
    accountId,
  ]);
  deps.engine.addFolder(accountId, 'INBOX');

  /** A message; with `stored` its body is in the row, otherwise only on the fake server. */
  async function message(
    body: { html?: string | null; text?: string | null },
    stored = true,
    from = 'news@sender.example',
  ) {
    const messageId = `m-${tag}-${++n}@example.org`;
    const uid = deps.engine.seed(accountId, 'INBOX', {
      messageId,
      body: { html: body.html ?? undefined, text: body.text ?? 'x', attachments: [] },
    });
    return insert('messages', {
      account_id: accountId,
      folder: 'INBOX',
      uid,
      message_id: messageId,
      subject: 'hi',
      from_email: from,
      date: new Date(),
      ...(stored ? { body_html: body.html ?? null, body_text: body.text ?? null } : {}),
    });
  }

  const get = (path: string, as = cookie) => app.request(path, { headers: { cookie: as, ...XRW } });
  /** A contact of this user, in a book of its own. */
  async function contact(row: Row) {
    const book = await insert('address_books', { user_id: userId, name: `b-${++n}` });
    await insert('contacts', { address_book_id: book, user_id: userId, uid: `c-${++n}`, ...row });
  }

  return { deps, app, cookie, message, get, contact, userId, accountId, address: `${tag}@example.org` };
}

describe('mail.renderBody', () => {
  it('answers a document with the exact CSP, nosniff, no caching and same-origin framing', async () => {
    const w = await world();
    const id = await w.message({ html: '<p>Hello</p>', text: 'Hello' });
    const res = await w.get(`/api/mail/messages/${id}/render`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toBe(CSP);
    expect(RENDER_BODY_CSP).toBe(CSP);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, no-store, no-transform');
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    const html = await res.text();
    expect(html).toMatch(/^<!doctype html><html><head><meta charset="utf-8">/);
    expect(html).toContain('<body><p>Hello</p></body></html>');
    expect(html).toContain('font:15px/1.65 "Inter Variable"');
    expect(html).toContain('url(/fonts/inter-latin-wght-normal.woff2)');
    expect(html).not.toMatch(/https?:\/\//);
  });

  it('defaults to the dark theme with the email dark CSS; light drops it, leaving the canvas to the pane', async () => {
    const w = await world();
    // Fetched, so the store pipeline splits the dark-scheme CSS out as it does for mail.getBody.
    const id = await w.message(
      { html: '<style>p{color:#111}@media (prefers-color-scheme: dark){p{color:#eee}}</style><p>Hi</p>' },
      false,
    );
    const { darkCss } = await jsonOf(await w.get(`/api/mail/messages/${id}/body`));
    expect(darkCss).toContain('#eee');
    const dark = await (await w.get(`/api/mail/messages/${id}/render`)).text();
    expect(dark).toContain('html{color-scheme:dark;background:transparent}');
    expect(dark).toContain('<meta name="color-scheme" content="dark">');
    expect(dark).toContain('color:#d4d7dc');
    expect(dark).toContain(`<style>${darkCss}</style></head>`);

    expect(await (await w.get(`/api/mail/messages/${id}/render?theme=dark`)).text()).toBe(dark);

    const light = await (await w.get(`/api/mail/messages/${id}/render?theme=light`)).text();
    expect(light).toContain('html{color-scheme:light;background:transparent}');
    expect(light).toContain('<meta name="color-scheme" content="light">');
    expect(light).not.toContain('#d4d7dc');
    expect(light).not.toContain('color:#eee');
  });

  it('fetches a mail never read once, when its body and its page are asked for together', async () => {
    const w = await world();
    const id = await w.message({ html: '<p>Hi</p>' }, false);
    const [body, page] = await Promise.all([
      w.get(`/api/mail/messages/${id}/body`),
      w.get(`/api/mail/messages/${id}/render`),
    ]);
    expect((await jsonOf(body)).html).toContain('Hi');
    expect(await page.text()).toContain('<p>Hi</p>');
    expect(w.deps.engine.calls.filter((c) => c.method === 'fetchBody')).toHaveLength(1);
  });

  it('rejects an unknown theme and a bad id', async () => {
    const w = await world();
    const id = await w.message({ html: '<p>x</p>' });
    const bad = await w.get(`/api/mail/messages/${id}/render?theme=sepia`);
    expect(bad.status).toBe(400);
    expect((await jsonOf(bad)).error).toMatch(/^Invalid query: theme: /);
    const badId = await w.get('/api/mail/messages/nope/render');
    expect(badId.status).toBe(400);
    expect(await badId.json()).toEqual({ error: 'Invalid message id' });
  });

  it('serves the sanitized body of a fetched message: no script survives', async () => {
    const w = await world();
    const id = await w.message(
      {
        html: '<p onclick="x()">Hi<script>alert(1)</script><iframe src="https://evil.example"></iframe><a href="javascript:x()">l</a></p>',
        text: 'Hi',
      },
      false,
    );
    const res = await w.get(`/api/mail/messages/${id}/render`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Hi');
    expect(html).not.toMatch(/<script|onclick|javascript:|<iframe/i);
    // Stored by the same pipeline as mail.getBody: the body route now serves it without a fetch.
    const fetches = () => w.deps.engine.calls.filter((c) => c.method === 'fetchBody').length;
    expect(fetches()).toBe(1);
    const body = await jsonOf(await w.get(`/api/mail/messages/${id}/body`));
    expect(fetches()).toBe(1);
    expect(html).toContain(body.html);
  });

  it('blocks remote images by default, proxies them with remoteImages=1 or a whitelisted sender', async () => {
    const w = await world();
    const id = await w.message({ html: '<p>Hi <img src="https://cdn.example/a.png" alt="a"></p>' });
    const blocked = await (await w.get(`/api/mail/messages/${id}/render`)).text();
    expect(blocked).not.toContain('cdn.example');
    const shown = await (await w.get(`/api/mail/messages/${id}/render?remoteImages=1`)).text();
    expect(shown).toContain(`/api/mail/messages/${id}/image?u=`);

    const trusted = await world({ imageWhitelist: { domains: ['sender.example'] } });
    const tid = await trusted.message({ html: '<p><img src="https://cdn.example/a.png"></p>' });
    expect(await (await trusted.get(`/api/mail/messages/${tid}/render`)).text()).toContain(
      `/api/mail/messages/${tid}/image?u=`,
    );
  });

  it('follows the remote images setting: the legacy blockRemoteImages: false shows, never blocks everything', async () => {
    const html =
      '<p style="background:url(https://cdn.example/bg.png)"><img src="https://cdn.example/a.png" srcset="https://cdn.example/a2.png 2x"><img src="https://t.example/open?id=1" width="1" height="1"><img src="cid:logo"></p>';
    // The previous app's « always show »: only the old key, no remoteImages.
    const legacy = await world({ blockRemoteImages: false });
    const lid = await legacy.message({ html });
    const shown = await (await legacy.get(`/api/mail/messages/${lid}/render`)).text();
    expect(shown).toContain(`/api/mail/messages/${lid}/image?u=`);
    expect(shown).not.toContain('https://cdn.example');
    expect(shown).not.toContain('t.example');
    const prefs = await jsonOf(await legacy.get('/api/auth/preferences'));
    expect(prefs.remoteImages).toBe('always');

    // « Ask »: backgrounds, srcset, trackers all blocked; « never »: not even ?remoteImages=1 shows them.
    for (const [mode, query] of [
      ['ask', ''],
      ['never', '?remoteImages=1'],
    ] as const) {
      const w = await world({ remoteImages: mode, blockRemoteImages: true });
      const id = await w.message({ html });
      const page = await (await w.get(`/api/mail/messages/${id}/render${query}`)).text();
      expect(page, mode).not.toContain('cdn.example');
      expect(page, mode).not.toContain('t.example');
      expect(page, mode).not.toContain('/image?u=');
    }
    // An address of the legacy whitelist, typed in capitals, is trusted; another sender is not.
    const listed = await world({
      blockRemoteImages: true,
      imageWhitelist: { addresses: [' NEWS@sender.example '] },
    });
    const sid = await listed.message({ html });
    expect(await (await listed.get(`/api/mail/messages/${sid}/render`)).text()).toContain('/image?u=');
  });

  it("shows a known sender's remote images: a contact or someone written to, an own address, not one only collected", async () => {
    const html = '<p><img src="https://cdn.example/a.png"></p>';
    const shows = async (
      w: Awaited<ReturnType<typeof world>>,
      from: string,
      verified: boolean | null = null,
      failed: boolean | null = null,
    ) => {
      const id = await w.message({ html }, true, from);
      await q('UPDATE messages SET sender_verified = $2, sender_failed = $3 WHERE id = $1', [
        id,
        verified,
        failed,
      ]);
      const page = await (await w.get(`/api/mail/messages/${id}/render`)).text();
      const body = await jsonOf(await w.get(`/api/mail/messages/${id}/body`));
      expect(body.hasBlockedRemoteImages, from).toBe(!page.includes('/image?u='));
      return page.includes('/image?u=');
    };

    const w = await world();
    expect(await shows(w, 'ann@known.example')).toBe(false);
    // A card with the address among its emails, in another case.
    await w.contact({ display_name: 'Ann', emails: JSON.stringify([{ value: 'Ann@Known.example' }]) });
    expect(await shows(w, 'ann@known.example')).toBe(true);
    // Her address in a mail the server reports as failed: asked for. When it says nothing, as before.
    const states = [
      [false, true, false],
      [false, false, true],
      [false, null, true],
      [null, null, true],
      [true, false, true],
    ] as const;
    for (const from of ['ann@known.example', w.address])
      for (const [verified, failed, shown] of states)
        expect(await shows(w, from, verified, failed), `${from} ${verified} ${failed}`).toBe(shown);
    // Someone written to: the send path's card, primary_email and send_count.
    await w.contact({ display_name: 'Bob', primary_email: 'bob@known.example', send_count: 2 });
    expect(await shows(w, 'BOB@known.example')).toBe(true);
    // Collected from received mail only: not known.
    await w.contact({ display_name: 'Eve', primary_email: 'eve@x.example', is_auto: true });
    expect(await shows(w, 'eve@x.example')).toBe(false);
    // The user's own address, and an alias of theirs.
    expect(await shows(w, w.address)).toBe(true);
    await insert('account_aliases', { account_id: w.accountId, email: 'me@alias.example', name: 'Me' });
    expect(await shows(w, 'me@alias.example')).toBe(true);

    // « Toujours bloquer »: remoteImagesKnown false; « never »: nothing.
    for (const preferences of [
      { remoteImages: 'ask', blockRemoteImages: true, remoteImagesKnown: false },
      { remoteImages: 'never', blockRemoteImages: true },
    ]) {
      const off = await world(preferences);
      await off.contact({ display_name: 'Ann', primary_email: 'ann@known.example' });
      expect(await shows(off, 'ann@known.example'), JSON.stringify(preferences)).toBe(false);
    }
  });

  it('has the reader told of a failure of the sender only, and not for a mailing list', async () => {
    const w = await world();
    const warns = async (verified: boolean | null, failed: boolean | null, bulk: boolean | null) => {
      const id = await w.message({ html: '<p>Hi</p>' }, true, w.address);
      await q('UPDATE messages SET sender_verified = $2, sender_failed = $3, is_bulk = $4 WHERE id = $1', [
        id,
        verified,
        failed,
        bulk,
      ]);
      return (await jsonOf(await w.get(`/api/mail/messages/${id}/body`))).senderWarning;
    };
    expect(await warns(false, true, false)).toBe(true);
    expect(await warns(false, true, null)).toBe(true);
    expect(await warns(false, true, true)).toBe(false);
    expect(await warns(false, false, false)).toBe(false);
    expect(await warns(false, null, false)).toBe(false);
    expect(await warns(null, null, null)).toBe(false);
    expect(await warns(true, false, false)).toBe(false);
  });

  it('believes no sender in the Junk folder', async () => {
    const w = await world({ imageWhitelist: { domains: ['known.example'] } });
    await w.contact({ display_name: 'Ann', primary_email: 'ann@known.example' });
    const id = await w.message({ html: '<img src="https://cdn.example/a.png">' }, true, 'ann@known.example');
    const blocked = async () =>
      (await jsonOf(await w.get(`/api/mail/messages/${id}/body`))).remoteImagesBlocked;
    expect(await blocked()).toBe(false);
    await q("INSERT INTO folders (account_id, name, path, delimiter) VALUES ($1, 'Junk', 'Junk', '/')", [
      w.accountId,
    ]);
    await q("UPDATE messages SET folder = 'Junk' WHERE id = $1", [id]);
    expect(await blocked()).toBe(true);
  });

  it('asks before the remote images of a draft: they are those of the mail it quotes', async () => {
    const w = await world();
    await w.contact({ display_name: 'Me', primary_email: w.address });
    const id = await w.message(
      { html: '<blockquote><img src="https://cdn.example/a.png"></blockquote>' },
      true,
      w.address,
    );
    await q(`UPDATE messages SET flags = '["\\\\Draft"]' WHERE id = $1`, [id]);
    const body = await jsonOf(await w.get(`/api/mail/messages/${id}/body`));
    expect(body).toMatchObject({ remoteImagesBlocked: true, hasBlockedRemoteImages: true });
    expect(body.html).not.toContain('cdn.example');
    // The composer asks for them by name: the draft it saves again keeps them.
    const named = await jsonOf(await w.get(`/api/mail/messages/${id}/body?remoteImages=1`));
    expect(named.html).toContain('/image?u=https%3A%2F%2Fcdn.example%2Fa.png');
  });

  it('drops relative references of a body stored before, dark-scheme CSS included, in both routes', async () => {
    const w = await world();
    const proxy = 'image?u=https%3A%2F%2Fcdn.example%2Fa.png';
    // As stored by an earlier sanitizer: the remote image makes `u` a known reference of the proxy.
    const id = await w.message({
      html: `<p><img src="https://cdn.example/a.png"><img src="${proxy}"><span style="background:url(${proxy})">x</span></p><style>p{background:url('${proxy}')}</style><style data-mf-dark-scheme media="not all">@media (min-width: 0px){p{background:url(${proxy})}}</style>`,
    });
    // What is left once the proxy's own absolute paths are taken out: no relative reference.
    const relative = (s: string) => s.replaceAll(`/api/mail/messages/${id}/image?u=`, '');
    for (const query of ['', '?remoteImages=1']) {
      const body = await jsonOf(await w.get(`/api/mail/messages/${id}/body${query}`));
      expect(relative(body.html), query).not.toContain('image?u=');
      expect(body.darkCss, query).toContain('url()');
      expect(body.darkCss, query).not.toContain('image?u=');
      const page = await (await w.get(`/api/mail/messages/${id}/render${query}`)).text();
      expect(relative(page), query).not.toContain('image?u=');
    }
    const blocked = await jsonOf(await w.get(`/api/mail/messages/${id}/body`));
    expect(blocked.hasBlockedRemoteImages).toBe(true);
    expect(w.deps.engine.calls).toEqual([]);
  });

  it('shows a text-only message escaped, keeping its line breaks', async () => {
    const w = await world();
    const id = await w.message({ html: null, text: 'a <b>bold</b> & "quoted"\nnext line' });
    const html = await (await w.get(`/api/mail/messages/${id}/render`)).text();
    expect(html).toContain(
      '<body><div class="plimail-text">a &lt;b&gt;bold&lt;/b&gt; &amp; &quot;quoted&quot;\nnext line</div></body>',
    );
    expect(html).toContain('.plimail-text{white-space:pre-wrap}');
  });

  it("fetches the text of a row the old backend's sync left with only its attachment list", async () => {
    const w = await world();
    const text = 'Bonjour,\nvoici le résumé de la séance.';
    const id = await w.message({ html: null, text }, false);
    // What the old sync wrote from BODYSTRUCTURE for an Outlook mail with a winmail.dat, before any body fetch.
    const listed = [
      {
        part: '2',
        size: 84142,
        type: 'application/ms-tnef',
        encoding: 'base64',
        filename: 'winmail.dat',
        disposition: 'attachment',
      },
    ];
    await q('UPDATE messages SET attachments = $2 WHERE id = $1', [id, JSON.stringify(listed)]);
    const fetches = () => w.deps.engine.calls.filter((c) => c.method === 'fetchBody').length;
    expect((await jsonOf(await w.get(`/api/mail/messages/${id}/body`))).text).toBe(text);
    expect(fetches()).toBe(1);
    expect((await jsonOf(await w.get(`/api/mail/messages/${id}/body`))).text).toBe(text);
    expect(fetches()).toBe(1);
  });

  it('fetches a message of attachments only once, and serves it without a text', async () => {
    const w = await world();
    const messageId = `m-files-${randomUUID()}@example.org`;
    const file = {
      partId: '1',
      filename: 'scan.pdf',
      contentType: 'application/pdf',
      size: 900,
      contentId: null,
    };
    const uid = w.deps.engine.seed(w.accountId, 'INBOX', { messageId, body: { attachments: [file] } });
    const id = await insert('messages', {
      account_id: w.accountId,
      folder: 'INBOX',
      uid,
      message_id: messageId,
      subject: 'scan',
      date: new Date(),
    });
    const fetches = () => w.deps.engine.calls.filter((c) => c.method === 'fetchBody').length;
    for (let i = 0; i < 2; i++) {
      const body = await jsonOf(await w.get(`/api/mail/messages/${id}/body`));
      expect(body).toMatchObject({
        html: null,
        text: null,
        attachments: [{ part: '1', filename: 'scan.pdf' }],
      });
    }
    expect(fetches()).toBe(1);
  });

  it('is 401 signed out and 404 for a message of another user, like mail.getBody', async () => {
    const owner = await world();
    const id = await owner.message({ html: '<p>secret</p>' });
    const signedOut = await owner.app.request(`/api/mail/messages/${id}/render`, { headers: XRW });
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ error: 'Not authenticated' });

    const other = await world();
    const res = await other.get(`/api/mail/messages/${id}/render`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Message not found' });
    const body = await other.get(`/api/mail/messages/${id}/body`);
    expect(body.status).toBe(404);
    expect(other.deps.engine.calls).toEqual([]);
  });
});
