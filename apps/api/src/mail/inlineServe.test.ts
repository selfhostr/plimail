// A body is served the same whether its images are in the stored HTML (rows from before migration 0086) or kept
// apart as references: every pass of `serveBody` runs on both forms and the answers are compared.
import { createHash } from 'node:crypto';
import { blockRemoteImages, compactHtml, INLINE_MARKER, sanitizeEmail } from '@plimail/mime';
import { describe, expect, it } from 'vitest';
import { type BodyRow, serveBody } from './body.ts';
import { imageRefsOf } from './imageProxy.ts';
import { renderDocument } from './render.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const sign = (messageId: string, ref: string) =>
  createHash('sha256').update(messageId).update(ref).digest('hex').slice(0, 16);
const prefs = { block: true, addresses: [], domains: [] };

/** Bytes that depend on `seed` only, so a failure can be run again. */
const image = (seed: number, size = 3000, type = 'image/png') => {
  const chunks: Buffer[] = [Buffer.from([0x89])];
  for (let i = 0; i * 32 < size; i++) chunks.push(createHash('sha256').update(`${seed}.${i}`).digest());
  return `data:${type};base64,${Buffer.concat(chunks).subarray(0, size).toString('base64')}`;
};

const A = image(1);
const B = image(2, 4001, 'image/jpeg');
const TINY = image(3, 60);
/** Base64 that starts with `//`, which a srcset reads as a remote URL. */
const SLASHES = `data:image/png;base64,//${A.slice(A.indexOf(',') + 1).slice(4)}AA`;
const REMOTE = 'https://cdn.example/a.png';

const FRAGMENTS = [
  '<p>Hello, a plain paragraph with plimail-inline: in it</p>',
  `<img src="${A}">`,
  `<img src='${A}' width="1" height="1">`,
  `<img alt=x src=${B}>`,
  `<img src="${B}" width="600" height="20" style="width:300px">`,
  `<img src="${TINY}">`,
  `<img src="${A}"><img src="${A}"><img src="${B}"><img src="${A}">`,
  `<img src="${REMOTE}" srcset="${A} 1x, https://cdn.example/b.png 2x">`,
  `<img src="${A}" srcset="${A} 1x,${B} 2x, ${TINY} 3x">`,
  `<img src="${A}" srcset="${SLASHES} 1x">`,
  `<table background="${A}"><tr><td background='${B}' bgcolor="#fff">x</td></tr></table>`,
  `<table background="${REMOTE}"><tr><td>x</td></tr></table>`,
  `<div style="background:url(${A}) no-repeat">x</div>`,
  `<div style="background:url(&quot;${A}&quot;), url(&quot;${REMOTE}&quot;)">x</div>`,
  `<div style='background-image:url("${B}")'>x</div>`,
  `<div style="background-image:image-set('${A}' 1x, '${REMOTE}' 2x)">x</div>`,
  `<div style="list-style:u\\72l(${A})">x</div>`,
  `<style>.a{background:url(${A})}.b{background:url( "${B}" )}.c{background:url('${REMOTE}')}</style>`,
  `<style>.a{content:"${A}"}/* ${B} */.b{background:url(${REMOTE})}</style>`,
  `<style>@import "https://x.example/a.css" ${A} ;.b{background:url(${REMOTE})}</style>`,
  `<style>@\\69mport "https://x.example/a.css" ${A} ;.b{background:url(${REMOTE})}</style>`,
  `<style>@media (prefers-color-scheme: dark){.a{background:url(${B});color:#fff}.b{background:url(${REMOTE})}}</style>`,
  '<style>:root{color-scheme:light only}</style>',
  `<img src="${REMOTE}" width="600"><img src="http://cdn.example/old.png">`,
  '<img src="https://t.example/open.gif"><img src="https://t.example/p.png" width="1" height="1">',
  '<img src="cid:logo@x"><img src="image?u=x"><img src="//cdn.example/c.png">',
  '<a href="https://shop.example/?utm_source=a&amp;id=1">Shop</a><a href="https://shop.example/?gclid=1">2</a>',
  `<p> ${A} </p><p title="${B}">x</p>`,
  '<p style="color:#111">Painted</p>',
  '<blockquote>&lt;img src="x"&gt;</blockquote>',
];

const row = (html: string, images?: BodyRow['inline_images']) =>
  ({
    id: ID,
    body_html: html,
    body_text: 'text',
    snippet: null,
    attachments: [],
    bcc_addresses: [],
    from_email: 'news@sender.example',
    sender_email: null,
    ...(images ? { inline_images: images } : {}),
  }) as unknown as BodyRow;

function compare(whole: string) {
  const { html: compact, images } = compactHtml(whole);
  const byHash = new Map(images.map((i) => [i.hash, i]));
  for (const remoteImages of [false, true]) {
    const opts = { remoteImages, original: false, sign };
    const before = serveBody(row(whole), prefs, opts);
    const after = serveBody(row(compact, byHash), prefs, opts);
    expect(after).toEqual(before);
    for (const theme of ['dark', 'light'] as const)
      expect(renderDocument(after, theme) === renderDocument(before, theme)).toBe(true);
  }
  expect([...imageRefsOf(compact)]).toEqual([...imageRefsOf(whole)]);
  return { compact, images };
}

describe('serveBody on a body without its images', () => {
  it.each(FRAGMENTS.map((f, i) => [i, f.replace(/base64,[^"') ]+/g, 'base64,...'), f] as const))(
    'answers as on the whole body: %i %s',
    (_i, _name, html) => {
      compare(html);
      compare(sanitizeEmail(html, { onWarning: () => {} }));
      compare(`${html}<!--mf-cids-settled:4-->`);
    },
  );

  it('answers the same on 300 mixes of them', () => {
    let seed = 7;
    const next = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    let taken = 0;
    for (let i = 0; i < 300; i++) {
      const parts = Array.from({ length: 1 + next(8) }, () => FRAGMENTS[next(FRAGMENTS.length)]);
      const whole = parts.join('\n');
      taken += compare(whole).images.length;
      taken += compare(sanitizeEmail(whole, { onWarning: () => {} })).images.length;
    }
    expect(taken).toBeGreaterThan(300);
  });

  it('puts the images of the dark design back too', () => {
    const html = `<p>x</p><style data-mf-dark-scheme media="not all">.a{background:url(${A})}</style>`;
    const { compact } = compare(html);
    expect(compact).not.toContain('base64');
    const served = serveBody(row(html), prefs, { remoteImages: false, original: false, sign });
    expect(served.darkCss).toBe(`.a{background:url(${A})}`);
  });

  describe('with references its sender wrote', () => {
    // An image whose base64 ends in `/`: before a `*`, it opens or closes a CSS comment.
    const SLASH = `${A.slice(0, -1)}/`;
    const [known] = compactHtml(`<img src="${SLASH}">`).images;
    const H = known?.hash ?? '';
    const tracker = 'https://tracker.example/open/abc.gif';
    const css = `--a:plimail-inline:${H}*"*/;}.b{background:\\75rl(${tracker})}/*"`;
    const WRITTEN = [
      `<p>plimail-inline:${H}</p>`,
      `<p title="plimail-inline:${H}">plimail-inline:~${H} </p>`,
      `<style>.z{${css}}</style><div class="b">hello</div>`,
      `<style>.z{content:"plimail-inline:${H}"}/* plimail-inline:${H} */</style>`,
      `<div style="--a:plimail-inline:${H}*&quot;*/;background:\\75rl(${tracker});/*&quot;">x</div>`,
      `<div style="--a:plimail-inline:${H} ;background:url(${tracker})">x</div>`,
      `<style>@media (prefers-color-scheme: dark){.z{${css}}}</style>`,
    ];
    const IMPORTS = [
      '<p>@import</p>',
      '<style>/* @import */ .q{color:red}</style>',
      '<p>me@\\69mport</p>',
      `<style>@import "${tracker}";.q{color:red}</style>`,
    ];

    /** The answer for the body as written, and what it must be: the text back, no image in its place. */
    function served(html: string, remoteImages: boolean) {
      const { html: stored, images } = compactHtml(html);
      const opts = { remoteImages, original: false, sign };
      const answer = serveBody(row(stored, new Map(images.map((i) => [i.hash, i]))), prefs, opts);
      // The same body with a word that means nothing where the sender wrote our scheme.
      const word = (s: string) => s.replaceAll(/plimail-inline:(?=~*[0-9a-f]{64})/g, 'plimail-nothing:');
      const plain = serveBody(row(word(html)), prefs, opts);
      expect(word(JSON.stringify(answer))).toBe(JSON.stringify(plain));
      if (!remoteImages)
        for (const part of [answer.html, answer.darkCss && `<style>${answer.darkCss}</style>`])
          if (part) expect(blockRemoteImages(part)).toBe(part);
      return answer;
    }

    it('never lets one name an image, so no remote URL comes out live', () => {
      for (const html of [WRITTEN[2], WRITTEN[4]]) {
        const whole = sanitizeEmail(`<p>@import</p><img src="${SLASH}">${html}`, { onWarning: () => {} });
        const answer = served(whole, false);
        expect(answer.html).toContain(`plimail-inline:${H}`);
        expect(answer.html?.split(SLASH)).toHaveLength(2);
      }
    });

    it('answers as if they were any other word, on every mix with an @import', () => {
      for (const written of WRITTEN)
        for (const other of ['', ...IMPORTS, ...FRAGMENTS]) {
          const mail = `${other}<img src="${SLASH}">${written}`;
          for (const html of [mail, sanitizeEmail(mail, { onWarning: () => {} })])
            for (const remoteImages of [false, true]) served(html, remoteImages);
        }
    });

    it('reads none in a body stored before, which may hold one unescaped', () => {
      const images = new Map(compactHtml(`<img src="${SLASH}">`).images.map((i) => [i.hash, i]));
      for (const written of WRITTEN)
        for (const html of [
          `<p>@import</p>${written}`,
          written,
          `${written}${INLINE_MARKER}`,
          ` ${INLINE_MARKER}${written}`,
        ])
          for (const remoteImages of [false, true]) {
            const answer = serveBody(row(html, images), prefs, { remoteImages, original: false, sign });
            expect(answer).toEqual(serveBody(row(html), prefs, { remoteImages, original: false, sign }));
            expect(JSON.stringify(answer)).not.toContain('base64');
          }
    });

    it('nor one a draft of ours, stored as written, hides behind an entity or an escape', () => {
      const hidden = [
        `<img src="plimail-inline&#58;${H}">`,
        `<img src="&#112;limail-inline:${H}">`,
        `<img src="cid:x" srcset="plimail-inline&#58;${H} 1x">`,
        `<td background="plimail-inline&#x3a;${H}">x</td>`,
        `<div style="background:url(plimail-inline&#58;${H}),url(${tracker})">x</div>`,
        `<div style="background:url(plimail-inl\\69ne:${H})">x</div>`,
        `<style>.a{background:u\\72l(plimail-inl\\69ne:${H})}</style>`,
      ];
      for (const html of hidden)
        for (const remoteImages of [false, true]) {
          const { html: stored } = compactHtml(`<img src="${SLASH}">${html}`);
          const known = new Map(compactHtml(`<img src="${SLASH}">`).images.map((i) => [i.hash, i]));
          const answer = serveBody(row(stored, known), prefs, { remoteImages, original: false, sign });
          expect(answer.html?.split(SLASH), html).toHaveLength(2);
          expect(answer.html, html).not.toContain(H);
        }
    });
  });

  it('drops a reference written as a URL in a draft of ours, next to a real image', () => {
    const { html, images } = compactHtml(`<img src="${A}">`);
    const hash = images[0]?.hash;
    const draft = compactHtml(`<img src="${A}"><img alt="x" src="plimail-inline:${hash}">`);
    const served = serveBody(row(draft.html, new Map(images.map((i) => [i.hash, i]))), prefs, {
      remoteImages: false,
      original: false,
      sign,
    });
    expect(html).toContain(`plimail-inline:${hash}`);
    expect(served.html).toBe(`<img src="${A}"><img alt="x">`);
  });

  it('leaves nothing for a second blocking to find, whatever the passes delete and join', () => {
    const H = compactHtml(`<img src="${A}">`).images[0]?.hash ?? '';
    const remote = '"https://z.example/a.css"';
    const pieces = [
      '/*',
      '*/',
      '*',
      '"',
      "'",
      ';',
      '{}',
      '(',
      ')',
      ' ',
      '\\',
      'plimail-in',
      `line:${H}`,
      `plimail-inline:${H}`,
      `@im[data-ogsc]{}port ${remote};`,
      `@im[data-ogsc]{}port ${remote}`,
      `@\\69m[data-ogsc]{}port ${remote};`,
      `@im[data-ogsc]{}port "a.css";`,
      '[data-ogsc]{}',
      `url(${A})`,
      `url("${A}")`,
      `url(&quot;${A}&quot;)`,
      `image-set("${A}" 1x)`,
      `.b{background:url(${REMOTE})}`,
      `.b{background:\\75rl(${REMOTE})}`,
      `.b{background:\\75rl(${REMOTE})} /*"*/`,
      '/*"*',
      '.z{color:red}',
    ];
    const joins = [
      'plimail-in',
      `line:${H}`,
      `plimail-inline:${H.slice(0, 9)}`,
      H.slice(9),
      `@im[data-ogsc]{}port ${remote};`,
      `@im[data-ogsc]{}port ${remote};`,
      `url(${A})`,
      '*',
    ];
    let seed = 11;
    const next = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    let named = 0;
    for (let i = 0; i < 3000; i++) {
      const some = (n: number, from: string[]) =>
        Array.from({ length: n }, () => from[next(from.length)]).join('');
      // Half of them in the shape that works: an open comment, a deletion in the middle, a live rule at the end.
      const css = next(2)
        ? some(2 + next(9), pieces)
        : `.z{color:red}/*"*${some(1 + next(4), joins)}{} .b{background:\\75rl(${REMOTE})} /*"*/`;
      const style = next(3) ? css : `@media (prefers-color-scheme: dark){${css}}`;
      const mail = `<img src="${A}"><style>${style}</style><p style="${css.replace(/"/g, '&quot;')}">x</p>`;
      const { html, images } = compactHtml(sanitizeEmail(mail, { onWarning: () => {} }));
      const stored = row(html, new Map(images.map((x) => [x.hash, x])));
      const inline_urls = new Map(
        images.map((x) => [x.hash, { url: `/api/mail/inline/${x.hash}?s=${'s'.repeat(32)}`, size: null }]),
      );
      named += images.length;
      for (const served of [stored, { ...stored, inline_urls }]) {
        const answer = serveBody(served, prefs, { remoteImages: false, original: false, sign });
        for (const part of [answer.html ?? '', `<style>${answer.darkCss ?? ''}</style>`])
          expect(blockRemoteImages(part), mail.replaceAll(A, 'DATA')).toBe(part);
      }
    }
    expect(named).toBeGreaterThan(2000);
    // 3,000 mails through the sanitizer and the passes: slow on a busy machine.
  }, 120_000);

  it('shows a lost image as a broken one, never as our reference', () => {
    const { compact } = compare(`<img src="${A}"><style>.a{background:url(${B})}</style>`);
    const served = serveBody(row(compact), prefs, { remoteImages: false, original: false, sign });
    expect(served.html).toBe('<img src="data:,"><style>.a{background:url(data:,)}</style>');
  });
});
