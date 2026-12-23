// The guarded reading of a linked page (specs/api/chat.md#link-previews). The security cases count the connections
// made: a refused address must not be contacted at all, on the first request nor on a redirect.
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { type FakeReply, fakeOutbound, pngOfSide } from '../mail/fakeOutbound.ts';
import { PAGE_MAX_BYTES, PREVIEW_IMAGE_MAX_BYTES, readLinkPage } from './linkPages.ts';

const OWN = new Set(['mail.example.test']);
const PUBLIC = '93.184.216.34';
const html = (body: string | Uint8Array, headers: Record<string, string> = {}): FakeReply => ({
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8', ...headers },
  body: typeof body === 'string' ? new TextEncoder().encode(body) : body,
});
const json = (body: unknown): FakeReply => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body: new TextEncoder().encode(JSON.stringify(body)),
});
const to = (location: string): FakeReply => ({ status: 302, headers: { location } });
const PAGE = '<title>Un titre</title><meta name="description" content="Une description">';

function net() {
  const n = fakeOutbound();
  for (const h of ['site.example', 'www.site.example', 'cdn.example', 'publish.x.com', 'www.youtube.com'])
    n.dns.set(h, [PUBLIC]);
  n.dns.set('i.ytimg.com', [PUBLIC]);
  n.dns.set('www.reddit.com', [PUBLIC]);
  return n;
}
const read = (n: ReturnType<typeof net>, url: string) => readLinkPage(n.outbound, url, OWN);

describe('what is read of a page', () => {
  it('gives the title, the description, the site and the picture with its size, as text', async () => {
    const n = net();
    n.replies.set(
      'https://www.site.example/a?id=1',
      html(`<title>non</title><meta property="og:site_name" content="Le Site">
        <meta property="og:title" content="&lt;script&gt;alert(1)&lt;/script&gt; Titre\u202e   long">
        <meta property="og:description" content="Une&#10;description"><meta property="og:image" content="/i.png">`),
    );
    n.replies.set('https://www.site.example/i.png', { status: 200, body: pngOfSide(600) });
    expect(await read(n, 'https://www.site.example/a?id=1&utm_source=x#part')).toEqual({
      siteName: 'Le Site',
      title: '<script>alert(1)</script> Titre long',
      description: 'Une description',
      video: false,
      image: { url: 'https://www.site.example/i.png', width: 600, height: 600 },
    });
  });

  it('says nothing of the instance or the reader in its requests', async () => {
    const n = net();
    n.replies.set(
      'https://site.example/',
      html(`${PAGE}<meta property="og:image" content="https://cdn.example/i.png">`),
    );
    n.replies.set('https://cdn.example/i.png', { status: 200, body: pngOfSide(100) });
    await read(n, 'https://site.example/');
    expect(n.requests).toHaveLength(2);
    for (const r of n.requests) {
      expect(Object.keys(r.headers).sort()).toEqual(
        r.url.pathname === '/i.png' ? ['Accept', 'User-Agent'] : ['Accept', 'Accept-Encoding', 'User-Agent'],
      );
      expect(r.headers['User-Agent']).toBe('Mozilla/5.0 (compatible; LinkPreview/1.0)');
      expect(r.address.address).toBe(PUBLIC);
      expect(r.insecureTls).toBe(false);
    }
  });

  it('falls back on the host and the title, and cuts what is too long', async () => {
    const n = net();
    n.replies.set('http://www.site.example/', html(`<title>${'é'.repeat(5000)}</title>`));
    const page = await read(n, 'http://www.site.example/');
    expect(page?.siteName).toBe('site.example');
    expect([...(page?.title ?? '')]).toHaveLength(200);
    expect(page?.title.endsWith('…')).toBe(true);
    expect(page?.description).toBeNull();
  });

  it('reads the charset the page declares', async () => {
    const n = net();
    const latin = Buffer.from('<meta charset="iso-8859-1"><title>Été</title>', 'latin1');
    n.replies.set('https://site.example/m', html(latin, { 'content-type': 'text/html' }));
    n.replies.set('https://site.example/h', html(latin, { 'content-type': 'text/html; charset=ISO-8859-1' }));
    expect((await read(n, 'https://site.example/m'))?.title).toBe('Été');
    expect((await read(n, 'https://site.example/h'))?.title).toBe('Été');
  });

  it('gives nothing for a page that only says its own name, has no title or is not HTML', async () => {
    const n = net();
    n.replies.set('https://site.example/name', html('<title>Site</title>'));
    n.replies.set('https://site.example/slogan', html('<title>Site - Make Your Day</title>'));
    n.replies.set('https://site.example/none', html('<p>rien</p>'));
    n.replies.set('https://site.example/pdf', html(PAGE, { 'content-type': 'application/pdf' }));
    n.replies.set('https://site.example/untyped', { status: 200, body: new TextEncoder().encode(PAGE) });
    n.replies.set('https://site.example/404', { ...html(PAGE), status: 404 });
    for (const p of ['name', 'slogan', 'none', 'pdf', 'untyped', '404', 'unknown'])
      expect(await read(n, `https://site.example/${p}`), p).toBeNull();
  });
});

describe('sites read by their oEmbed address', () => {
  it('asks X about the post alone, and gives its author and text', async () => {
    const n = net();
    const oembed =
      'https://publish.x.com/oembed?omit_script=1&dnt=1&url=https%3A%2F%2Fx.com%2Fann%2Fstatus%2F123';
    n.replies.set(
      oembed,
      json({
        author_name: 'Ann <b>',
        author_url: 'https://x.com/ann',
        html: '<blockquote><p lang="fr">Bonjour<br>&lt;img src=x&gt; <a href="https://t.co/x">pic.twitter.com/AbC1</a></p>&mdash; Ann (@ann)</blockquote><script>alert(1)</script>',
      }),
    );
    for (const url of [
      'https://x.com/ann/status/123?s=46&t=AbCdEf1234567890AbCdEf',
      'https://twitter.com/ann/status/123/photo/1',
      'https://mobile.twitter.com/ann/status/123',
    ]) {
      expect(await read(n, url)).toEqual({
        siteName: 'X',
        title: 'Ann <b> (@ann)',
        description: 'Bonjour\n<img src=x>',
        video: false,
        image: null,
      });
    }
    expect(new Set(n.requests.map((r) => r.url.href))).toEqual(new Set([oembed]));
  });

  it('asks YouTube, whatever the form of the link', async () => {
    const n = net();
    n.replies.set(
      'https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ',
      json({
        title: 'Une vidéo',
        author_name: 'La chaîne',
        thumbnail_url: 'https://i.ytimg.com/vi/x/hq.jpg',
      }),
    );
    n.replies.set('https://i.ytimg.com/vi/x/hq.jpg', { status: 200, body: pngOfSide(480) });
    for (const url of [
      'https://youtu.be/dQw4w9WgXcQ?si=AbCdEf1234567890',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12s',
      'https://m.youtube.com/shorts/dQw4w9WgXcQ',
    ]) {
      expect(await read(n, url)).toMatchObject({
        siteName: 'YouTube',
        title: 'Une vidéo',
        description: 'La chaîne',
        video: true,
        image: { width: 480 },
      });
    }
  });

  it('asks Reddit, and gives nothing when an oEmbed address refuses or answers rubbish', async () => {
    const n = net();
    n.replies.set(
      'https://www.reddit.com/oembed?url=https%3A%2F%2Fwww.reddit.com%2Fr%2Fprog%2Fcomments%2Fabc1%2F',
      json({ title: 'Un sujet', author_name: 'ann' }),
    );
    expect(await read(n, 'https://old.reddit.com/r/prog/comments/abc1/un_sujet/')).toMatchObject({
      title: 'Un sujet',
      description: 'u/ann · r/prog',
    });
    const x = (id: number) =>
      `https://publish.x.com/oembed?omit_script=1&dnt=1&url=https%3A%2F%2Fx.com%2Fann%2Fstatus%2F${id}`;
    n.replies.set(x(1), { status: 404 });
    n.replies.set(x(2), json(null));
    n.replies.set(x(3), json({ author_name: 3, html: [] }));
    n.replies.set(x(4), { ...html('{'), headers: { 'content-type': 'application/json' } });
    for (const id of [1, 2, 3, 4]) expect(await read(n, `https://x.com/ann/status/${id}`)).toBeNull();
  });
});

describe('what is never contacted', () => {
  it.each([
    'https://site.example:8443/',
    'http://site.example:22/',
    'https://ann:pw@site.example/',
    'https://93.184.216.34/',
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://[::1]/',
    'http://localhost/',
    'https://mail.example.test/chat',
    'https://site.example/reset-password/abc',
    'https://site.example/?token=abc',
    'https://site.example/i/3f0f5a36-6d0b-4c57-9b58-5dd9d6c5a0f1',
  ])('%s', async (url) => {
    const n = net();
    n.dns.set('localhost', [PUBLIC]);
    n.dns.set('mail.example.test', [PUBLIC]);
    expect(await read(n, url)).toBeNull();
    expect(n.requests).toEqual([]);
  });

  it.each([
    '10.0.0.5',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.3.4',
    '192.168.1.1',
    '100.64.0.1',
    '100.101.102.103',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    'ff02::1',
    '::ffff:10.0.0.5',
    '::ffff:7f00:1',
    '64:ff9b::a00:5',
    '2002:a00:5::',
  ])('a name that resolves to %s, alone or beside a public address', async (address) => {
    const n = net();
    n.dns.set('evil.example', [address]);
    n.dns.set('mixed.example', [PUBLIC, address]);
    for (const host of ['evil.example', 'mixed.example'])
      expect(await read(n, `https://${host}/`)).toBeNull();
    expect(n.requests).toEqual([]);
  });

  it.each([
    ['a private address', 'http://10.0.0.5/'],
    ['a name that resolves to one', 'https://evil.example/'],
    ['another port', 'https://site.example:9200/'],
    ['another protocol', 'file:///etc/passwd'],
    ['a password', 'https://a:b@site.example/x'],
    ['a sign-in link', 'https://site.example/login?next=/'],
    ['a secret', 'https://site.example/x?token=1'],
    ['this instance', 'https://mail.example.test/api/health'],
  ])('a redirect to %s', async (_, location) => {
    const n = net();
    n.dns.set('evil.example', ['192.168.1.1']);
    n.dns.set('mail.example.test', [PUBLIC]);
    n.replies.set('https://site.example/', to(location));
    expect(await read(n, 'https://site.example/')).toBeNull();
    expect(n.requests.map((r) => r.url.href)).toEqual(['https://site.example/']);
  });

  it('follows three redirects and no more', async () => {
    const n = net();
    for (let i = 0; i < 4; i++) n.replies.set(`https://site.example/${i}`, to(`/${i + 1}`));
    n.replies.set('https://site.example/4', html(PAGE));
    expect((await read(n, 'https://site.example/1'))?.title).toBe('Un titre');
    n.requests.length = 0;
    expect(await read(n, 'https://site.example/0')).toBeNull();
    expect(n.requests).toHaveLength(4);
  });

  it('resolves a name once per connection, and connects to that answer (DNS rebinding)', async () => {
    const n = net();
    let asked = 0;
    const answers = [PUBLIC, '127.0.0.1'];
    const outbound = {
      ...n.outbound,
      resolve: async () => [{ address: answers[asked++] as string, family: 4 as const }],
    };
    n.replies.set('https://rebind.example/', html(PAGE));
    expect(await readLinkPage(outbound, 'https://rebind.example/', OWN)).not.toBeNull();
    expect(asked).toBe(1);
    expect(n.requests.map((r) => r.address.address)).toEqual([PUBLIC]);
    // The second answer is checked like the first: nothing is contacted.
    expect(await readLinkPage(outbound, 'https://rebind.example/', OWN)).toBeNull();
    expect(n.requests).toHaveLength(1);
  });

  it('a picture at a private address, on another port or on this instance: the card goes without it', async () => {
    for (const src of [
      'http://10.0.0.5/a.png',
      'https://cdn.example:8080/a.png',
      'https://mail.example.test/a.png',
      'data:image/png;base64,AAAA',
    ]) {
      const n = net();
      n.dns.set('mail.example.test', [PUBLIC]);
      n.replies.set('https://site.example/', html(`${PAGE}<meta property="og:image" content="${src}">`));
      expect(await read(n, 'https://site.example/')).toMatchObject({ title: 'Un titre', image: null });
      expect(n.requests).toHaveLength(1);
    }
    const n = net();
    n.replies.set(
      'https://site.example/',
      html(`${PAGE}<meta property="og:image" content="https://cdn.example/a">`),
    );
    n.replies.set('https://cdn.example/a', to('https://169.254.169.254/latest'));
    expect((await read(n, 'https://site.example/'))?.image).toBeNull();
    expect(n.requests).toHaveLength(2);
  });
});

describe('limits', () => {
  it('reads the beginning of a long page only', async () => {
    const n = net();
    const pad = ' '.repeat(PAGE_MAX_BYTES);
    n.replies.set(
      'https://site.example/',
      html(`<title>Début</title>${pad}<meta name="description" content="loin">`),
    );
    expect(await read(n, 'https://site.example/')).toMatchObject({ title: 'Début', description: null });
  });

  it.each([
    ['gzip', gzipSync],
    ['br', brotliCompressSync],
  ] as const)('counts a %s page once decompressed', async (encoding, compress) => {
    const n = net();
    const bomb = compress(
      Buffer.from(
        `<title>Début</title>${' '.repeat(200 * 1024 * 1024)}<meta name="description" content="loin">`,
      ),
    );
    expect(bomb.length).toBeLessThan(PAGE_MAX_BYTES);
    n.replies.set('https://site.example/', html(bomb, { 'content-encoding': encoding }));
    const concat = vi.spyOn(Buffer, 'concat');
    expect(await read(n, 'https://site.example/')).toMatchObject({ title: 'Début', description: null });
    // What was kept of the 200 MB: no more than the cap and one block of the decoder.
    const kept = concat.mock.calls.map(([parts]) => parts.reduce((n, p) => n + p.length, 0));
    concat.mockRestore();
    expect(kept.length).toBeGreaterThan(0);
    expect(Math.max(...kept)).toBeLessThan(PAGE_MAX_BYTES + 128 * 1024);
    n.replies.set(
      'https://site.example/s',
      html(compress(Buffer.from(PAGE)), { 'content-encoding': encoding }),
    );
    expect((await read(n, 'https://site.example/s'))?.description).toBe('Une description');
    n.replies.set('https://site.example/z', html(PAGE, { 'content-encoding': 'zstd' }));
    expect(await read(n, 'https://site.example/z')).toBeNull();
    n.replies.set('https://site.example/bad', html('not compressed', { 'content-encoding': encoding }));
    expect(await read(n, 'https://site.example/bad')).toBeNull();
  });

  it.each([
    ['an SVG', { headers: { 'content-type': 'image/svg+xml' }, body: new TextEncoder().encode('<svg/>') }],
    [
      'an SVG said to be a PNG',
      { headers: { 'content-type': 'image/png' }, body: new TextEncoder().encode('<svg xmlns="x"/>') },
    ],
    ['a page', { headers: { 'content-type': 'image/png' }, body: new TextEncoder().encode('<html>') }],
    [
      'an AVIF, which not every app shows',
      { body: Buffer.concat([Buffer.from([0, 0, 0, 28]), Buffer.from('ftypavif'), Buffer.alloc(64)]) },
    ],
    ['a tracker', { body: pngOfSide(1) }],
    ['a picture of 60000 pixels', { body: pngOfSide(60_000) }],
    ['a file too large', { body: Buffer.concat([pngOfSide(600), Buffer.alloc(PREVIEW_IMAGE_MAX_BYTES)]) }],
  ])('shows no picture for %s', async (_, reply) => {
    const n = net();
    n.replies.set('https://site.example/', html(`${PAGE}<meta property="og:image" content="/i">`));
    n.replies.set('https://site.example/i', { status: 200, ...(reply as Partial<FakeReply>) });
    expect(await read(n, 'https://site.example/')).toMatchObject({ title: 'Un titre', image: null });
    expect(n.requests).toHaveLength(2);
  });
});
