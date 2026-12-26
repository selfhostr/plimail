// The image proxy, the one-click unsubscribe and the inline image repair, without a database.
import type { MessageRef } from '@plimail/contract';
import { sanitizeEmail } from '@plimail/mime';
import { describe, expect, it } from 'vitest';
import { FakeMailEngine } from '../fakeEngine.ts';
import { type BodyRow, imageProxyPath, inlineCids, needsRepair, referencedCids, serveBody } from './body.ts';
import { MailOps } from './engine.ts';
import { fakeOutbound, PNG } from './fakeOutbound.ts';
import {
  fetchImage,
  ImageFailure,
  ImageProxyState,
  imageRefsOf,
  proxyWidth,
  sniffImageType,
  UserLimiter,
} from './imageProxy.ts';
import { unsubscribe } from './unsubscribe.ts';

const A = '11111111-1111-4111-8111-111111111111';
const sign = (messageId: string) => `${messageId}-sig`;
const status = async (p: Promise<unknown>) => {
  try {
    await p;
    return 200;
  } catch (err) {
    return err instanceof ImageFailure ? err.status : String(err);
  }
};

describe('image proxy', () => {
  it('reads the width only as a whole number from 1 to 4000', () => {
    expect(['600', '1', '4000', '0', '4001', '12.5', 'abc', '', undefined].map(proxyWidth)).toEqual([
      600,
      1,
      4000,
      null,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('recognizes raster images by their bytes, never SVG or HTML', () => {
    const ascii = (s: string) => new TextEncoder().encode(s);
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffImageType(ascii('GIF89a....'))).toBe('image/gif');
    expect(sniffImageType(ascii('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageType(ascii('\0\0\0\x1cftypavif'))).toBe('image/avif');
    expect(sniffImageType(ascii('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImageType(ascii('<html><script>'))).toBeNull();
  });

  it('only knows the references the message holds, trackers left out', () => {
    const html =
      '<img src="https://cdn.example/a.png" width="600"><img src="https://t.example/open.gif">' +
      '<table background="https://cdn.example/bg.jpg"><tr><td>x</td></tr></table><!--mf-cids-settled:3-->';
    const refs = imageRefsOf(html);
    expect([...refs.keys()].sort()).toEqual(['https://cdn.example/a.png', 'https://cdn.example/bg.jpg']);
  });

  it("serves a newsletter's <style> backgrounds blocked, with the banner, or through the proxy", () => {
    const stored = sanitizeEmail(
      '<style>.hero{background:url(https://cdn.example/hero.jpg) center}</style><div class="hero">x</div>',
      { onWarning: () => {} },
    );
    const row = {
      id: A,
      body_html: stored,
      body_text: null,
      snippet: null,
      attachments: [],
      bcc_addresses: [],
      from_email: 'news@sender.example',
      sender_email: null,
    } as unknown as BodyRow;
    const prefs = { block: true, addresses: [], domains: [] };
    const blocked = serveBody(row, prefs, { remoteImages: false, original: false, sign });
    expect(blocked.hasBlockedRemoteImages).toBe(true);
    expect(blocked.html).not.toContain('cdn.example');

    const refs = [...imageRefsOf(stored)];
    expect(refs.map(([, url]) => url)).toEqual(['https://cdn.example/hero.jpg']);
    const [ref] = refs[0] ?? [''];
    const shown = serveBody(row, prefs, { remoteImages: true, original: false, sign });
    expect(shown.hasBlockedRemoteImages).toBe(false);
    expect(shown.html).toContain(`.hero{background:url(${imageProxyPath(A, ref, null, sign)}) center}`);
  });

  it('counts the trackers it keeps from the reader, by kind, whether images are blocked or proxied', () => {
    const stored = sanitizeEmail(
      '<p><a href="https://shop.example/sale?utm_source=nl&amp;utm_campaign=w&amp;id=7">Sale</a> ' +
        '<a href="https://shop.example/cart?mc_eid=e1">Cart</a> <a href="https://shop.example/about">About</a></p>' +
        '<img src="https://cdn.example/hero.jpg" width="600" height="300">' +
        '<img src="https://t.example/o.gif" width="1" height="1"><img src="https://l.example/track/open.php?u=1">',
      { onWarning: () => {} },
    );
    const row = {
      id: A,
      body_html: stored,
      body_text: null,
      snippet: null,
      attachments: [],
      bcc_addresses: [],
      from_email: 'news@sender.example',
      sender_email: null,
    } as unknown as BodyRow;
    const prefs = { block: true, addresses: [], domains: [] };
    for (const remoteImages of [false, true]) {
      const served = serveBody(row, prefs, { remoteImages, original: false, sign });
      expect(served.trackersBlocked).toBe(4);
      expect(served.trackersBlockedByKind).toEqual({ pixels: 2, links: 2 });
      expect(served.html).toContain('href="https://shop.example/sale?id=7"');
      expect(served.html).toContain('href="https://shop.example/cart"');
      expect(served.html).not.toContain('utm_');
    }
    const plain = serveBody({ ...row, body_html: sanitizeEmail('<p>Hi</p>') }, prefs, {
      remoteImages: false,
      original: false,
      sign,
    });
    expect(plain.trackersBlocked).toBe(0);
    expect(plain.trackersBlockedByKind).toEqual({ pixels: 0, links: 0 });
  });

  it('builds proxy URLs that survive a CSS url() (parentheses and quotes encoded)', () => {
    expect(imageProxyPath('id', "https://x.example/a(1)'.png", 300, sign)).toBe(
      '/api/mail/messages/id/image?u=https%3A%2F%2Fx.example%2Fa%281%29%27.png&w=300&s=id-sig',
    );
    expect(imageProxyPath('id', 'https://x.example/\uD800a.png', null, sign)).toBe(
      '/api/mail/messages/id/image?u=https%3A%2F%2Fx.example%2F%EF%BF%BDa.png&s=id-sig',
    );
    expect(imageProxyPath('id', 'https://x.example/a.png', null, sign)).toBe(
      '/api/mail/messages/id/image?u=https%3A%2F%2Fx.example%2Fa.png&s=id-sig',
    );
  });

  it('answers 404 for upstream 404/410, 502 otherwise, 415 for SVG or non-images, 413 when too large', async () => {
    const net = fakeOutbound();
    net.dns.set('cdn.example', ['93.184.216.34']);
    net.dns.set('inside.example', ['10.0.0.8']);
    const at = (path: string, reply: Parameters<typeof net.replies.set>[1]) =>
      net.replies.set(`https://cdn.example/${path}`, reply);
    at('ok.png', { status: 200, headers: { 'content-type': 'text/plain' }, body: PNG });
    at('gone', { status: 410 });
    at('missing', { status: 404 });
    at('error', { status: 500 });
    at('svg', { status: 200, headers: { 'content-type': 'image/svg+xml' }, body: PNG });
    at('html', {
      status: 200,
      headers: { 'content-type': 'image/png' },
      body: new TextEncoder().encode('<html>'),
    });
    at('huge', { status: 200, headers: { 'content-length': String(11 * 1024 * 1024) }, body: PNG });
    at('stream', { status: 200, body: new Uint8Array(10 * 1024 * 1024 + 1) });
    const image = await fetchImage(net.outbound, 'https://cdn.example/ok.png');
    expect(image.type).toBe('image/png');
    expect(net.requests[0]?.headers.Cookie).toBeUndefined();
    expect(net.requests[0]?.headers.Referer).toBeUndefined();
    const get = (path: string) => status(fetchImage(net.outbound, `https://cdn.example/${path}`));
    expect(await get('gone')).toBe(404);
    expect(await get('missing')).toBe(404);
    expect(await get('error')).toBe(502);
    expect(await get('svg')).toBe(415);
    expect(await get('html')).toBe(415);
    expect(await get('huge')).toBe(413);
    expect(await get('stream')).toBe(413);
    expect(await status(fetchImage(net.outbound, 'https://inside.example/a.png'))).toBe(502);
    expect(net.requests.some((r) => r.url.hostname === 'inside.example')).toBe(false);
    // http:// is tried over https (the guard never speaks plain http), not given up on.
    expect((await fetchImage(net.outbound, 'http://cdn.example/ok.png')).type).toBe('image/png');
    expect(net.requests.at(-1)?.url.protocol).toBe('https:');
    expect(await status(fetchImage(net.outbound, 'http://cdn.example/missing'))).toBe(404);
    expect(net.requests.some((r) => r.url.hostname === 'inside.example')).toBe(false);
  });

  it('remembers a failure for 10 minutes and fetches the same image once at a time', async () => {
    let now = 0;
    const state = new ImageProxyState(() => now);
    let calls = 0;
    const failing = () => {
      calls++;
      return Promise.reject(new ImageFailure(404, 'x'));
    };
    await expect(state.load('k', failing)).rejects.toThrow();
    expect(state.failure('k')).toBe(404);
    now += 9 * 60_000;
    expect(state.failure('k')).toBe(404);
    now += 2 * 60_000;
    expect(state.failure('k')).toBeNull();

    let release: (v: { bytes: Uint8Array; type: string }) => void = () => {};
    const slow = () => {
      calls++;
      return new Promise<{ bytes: Uint8Array; type: string }>((r) => {
        release = r;
      });
    };
    const both = Promise.all([state.load('img', slow), state.load('img', slow)]);
    release({ bytes: PNG, type: 'image/png' });
    await both;
    await state.load('img', slow);
    expect(calls).toBe(2);
  });

  it('runs at most 6 fetches at once per user', async () => {
    const limiter = new UserLimiter(6);
    let active = 0;
    let peak = 0;
    const task = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
    };
    await Promise.all([
      ...Array.from({ length: 20 }, () => limiter.run('u1', task)),
      ...Array.from({ length: 3 }, () => limiter.run('u2', task)),
    ]);
    expect(peak).toBe(9);
    const solo = new UserLimiter(6);
    peak = 0;
    await Promise.all(Array.from({ length: 20 }, () => solo.run('u1', task)));
    expect(peak).toBe(6);
  });
});

describe('one-click unsubscribe (RFC 8058)', () => {
  const setup = () => {
    const net = fakeOutbound();
    net.dns.set('list.example', ['93.184.216.34']);
    net.dns.set('intranet.example', ['192.168.1.4']);
    return net;
  };

  it('POSTs List-Unsubscribe=One-Click to the https link', async () => {
    const net = setup();
    net.replies.set('https://list.example/u?id=1', { status: 202 });
    const out = await unsubscribe(
      net.outbound,
      '<mailto:leave@list.example>, <https://list.example/u?id=1>',
      'List-Unsubscribe=One-Click',
    );
    expect(out).toEqual({ kind: 'one-click' });
    expect(net.requests).toHaveLength(1);
    expect(net.requests[0]?.method).toBe('POST');
    expect(net.requests[0]?.body).toBe('List-Unsubscribe=One-Click');
    expect(net.requests[0]?.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
  });

  it('decodes MIME words in both headers', async () => {
    const net = setup();
    net.replies.set('https://list.example/u', { status: 200 });
    const b64 = (s: string) => `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`;
    const out = await unsubscribe(
      net.outbound,
      b64('<https://list.example/u>'),
      b64('List-Unsubscribe=One-Click'),
    );
    expect(out).toEqual({ kind: 'one-click' });
  });

  it('refuses a link to a private host, and falls back when the POST fails or is not 2xx', async () => {
    const net = setup();
    expect(
      await unsubscribe(net.outbound, '<https://intranet.example/u>', 'List-Unsubscribe=One-Click'),
    ).toEqual({
      kind: 'error',
      error: 'Unsubscribe URL not allowed',
    });
    expect(await unsubscribe(net.outbound, '<https://127.0.0.1/u>', 'List-Unsubscribe=One-Click')).toEqual({
      kind: 'error',
      error: 'Unsubscribe URL not allowed',
    });
    net.replies.set('https://list.example/500', { status: 500 });
    net.replies.set('https://list.example/hop', {
      status: 302,
      headers: { location: 'https://intranet.example/x' },
    });
    for (const path of ['500', 'hop', 'down']) {
      expect(
        await unsubscribe(net.outbound, `<https://list.example/${path}>`, 'List-Unsubscribe=One-Click'),
      ).toEqual({ kind: 'fallback', url: `https://list.example/${path}`, mailto: null, failed: true });
    }
    expect(net.requests.some((r) => r.url.hostname === 'intranet.example')).toBe(false);
  });

  it('does not POST without List-Unsubscribe-Post, nor to a mailto', async () => {
    const net = setup();
    expect(await unsubscribe(net.outbound, '<https://list.example/u>', null)).toEqual({
      kind: 'fallback',
      url: 'https://list.example/u',
      mailto: null,
      failed: false,
    });
    expect(await unsubscribe(net.outbound, '<mailto:x@list.example>', 'List-Unsubscribe=One-Click')).toEqual({
      kind: 'fallback',
      url: null,
      mailto: 'mailto:x@list.example',
      failed: false,
    });
    expect(net.requests).toEqual([]);
  });
});

describe('inline (cid) images', () => {
  const raw = [
    'Message-ID: <m1@x>',
    'Content-Type: multipart/related; boundary="b"',
    '',
    '--b',
    'Content-Type: text/html',
    '',
    '<p><img src="cid:logo@x"><img src="cid:missing@x"><img src="cid:doc@x"></p>',
    '--b',
    'Content-Type: image/png',
    'Content-ID: <logo@x>',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(PNG).toString('base64'),
    '--b',
    'Content-Type: image/svg+xml',
    'Content-ID: <doc@x>',
    '',
    '<svg/>',
    '--b--',
    '',
  ].join('\r\n');

  it('replaces cid: references by data: URIs of raster parts found through the raw source', async () => {
    const engine = new FakeMailEngine();
    const uid = engine.seed(A, 'INBOX', {
      messageId: 'm1@x',
      raw: new TextEncoder().encode(raw),
      parts: {
        '2': { content: PNG, contentType: 'image/png' },
        '3': { content: new TextEncoder().encode('<svg/>'), contentType: 'image/svg+xml' },
      },
    });
    const ref: MessageRef = { accountId: A, folder: 'INBOX', uid, messageId: 'm1@x' };
    const html = '<img src="cid:logo@x"><img src="cid:missing@x"><img src="cid:doc@x">';
    const out = await inlineCids(new MailOps(engine), ref, html, []);
    expect(out.html).toContain(`src="data:image/png;base64,${Buffer.from(PNG).toString('base64')}"`);
    expect(out.html).toContain('src="cid:missing@x"');
    expect(out.html).toContain('src="cid:doc@x"');
    expect(out.parts).toEqual(new Set(['2']));
    expect(out.complete).toBe(true);
  });

  it('uses the contentId of the attachment entries when the engine gives it', async () => {
    const engine = new FakeMailEngine();
    const uid = engine.seed(A, 'INBOX', {
      messageId: 'm2@x',
      parts: { '1.2': { content: PNG, contentType: 'image/png' } },
    });
    const ref: MessageRef = { accountId: A, folder: 'INBOX', uid, messageId: 'm2@x' };
    const out = await inlineCids(new MailOps(engine), ref, '<td style="background:url(\'cid:A@X\')">', [
      { partId: '1.2', contentType: 'image/png', contentId: '<a@x>' },
    ]);
    expect(out.html).toContain("url('data:image/png;base64,");
    expect(engine.calls.some((c) => c.method === 'fetchRaw')).toBe(false);
  });

  it('is not complete when a part could not be read', async () => {
    const engine = new FakeMailEngine();
    const uid = engine.seed(A, 'INBOX', { messageId: 'm3@x' });
    const ref: MessageRef = { accountId: A, folder: 'INBOX', uid, messageId: 'm3@x' };
    const out = await inlineCids(new MailOps(engine), ref, '<img src="cid:a@x">', [
      { partId: '2', contentType: 'image/png', contentId: 'a@x' },
    ]);
    expect(out.complete).toBe(false);
    expect(referencedCids('<img src="cid:A%40X"> url(cid:b@x)')).toEqual(new Set(['a@x', 'b@x']));
  });

  it('repairs stored bodies with unresolved cid images or http images, never drafts', () => {
    const row = (html: string, extra: Partial<BodyRow> = {}) =>
      ({ body_html: html, body_text: null, attachments: [], is_draft: false, ...extra }) as BodyRow;
    expect(needsRepair(row('<img src="cid:a@x">'))).toBe(true);
    expect(needsRepair(row('<img src="cid:a@x"><!--mf-cids-settled:4-->'))).toBe(false);
    // Settled before an attached image named by its Content-ID was shown: fetched once more.
    expect(needsRepair(row('<img src="cid:a@x"><!--mf-cids-settled:3-->'))).toBe(true);
    expect(needsRepair(row('<img src="http://x.example/a.png">'))).toBe(true);
    expect(needsRepair(row('<p>x</p>', { attachments: [{ part: '2', type: 'image/png' }] }))).toBe(true);
    expect(needsRepair(row('<p>x</p>'))).toBe(false);
    expect(needsRepair(row('<img src="cid:a@x">', { is_draft: true }))).toBe(false);
  });
});
