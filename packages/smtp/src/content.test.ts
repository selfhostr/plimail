import { describe, expect, it } from 'vitest';
import {
  type ContentOptions,
  contentChanged,
  contentKey,
  contentOf,
  knownFiles,
  type SendContent,
} from './content.ts';
import { type SendInput, validateSendInput } from './input.ts';

const KEY = contentKey('00'.repeat(32));
const b64 = (s: string) => Buffer.from(s).toString('base64');
const base = {
  accountId: 'acc',
  aliasId: 'alias',
  to: ['Ana Lee <ana@example.test>', 'bo@example.test'],
  cc: ['cy@example.test'],
  bcc: ['di@example.test'],
  subject: 'Lunch',
  body: '<p>At noon <img src="data:image/png;base64,AAAA" alt="a > b"> <b>sharp</b></p>',
  bodyIsHtml: true,
  quotedBody: '> before',
  quotedBodyHtml: '<blockquote>before <img src="cid:a"></blockquote>',
  inReplyTo: '<m1@example.test>',
  attachments: [
    { filename: 'one.txt', content: b64('one'), contentType: 'text/plain' },
    { filename: 'two.txt', content: b64('two') },
  ],
  forwardedAttachments: [{ messageId: '11111111-1111-4111-8111-111111111111', part: '2' }],
};
type Extra = Record<string, unknown>;
const of = (extra: Extra = {}, options: ContentOptions = {}, user = 'u') =>
  contentOf(KEY, user, validateSendInput({ ...base, ...extra }, { allowPgp: true }), options);
const changed = (extra: Extra) => contentChanged(of(), of(extra));

describe('the content of a send', () => {
  it.each<[string, Extra]>([
    [
      'the order, the case and the names of the addresses',
      { to: ['BO@Example.test', '"Lee, Ana"  <Ana@example.test>'] },
    ],
    ['an address given twice', { cc: ['cy@example.test', 'Cy <cy@example.test>'] }],
    ['a picture by cid:', { body: base.body.replace('data:image/png;base64,AAAA', 'cid:x') }],
    [
      'a picture by upload, other attributes',
      { body: base.body.replace(/<img[^>]*b">/, "<IMG src='upload:1' width=3>") },
    ],
    ['spaces and line ends', { subject: ' Lunch  ', body: base.body.replace('At noon', 'At&nbsp;noon\r\n') }],
    [
      'the quote read again from the server',
      { quotedBody: undefined, quotedBodyHtml: '<div>before, cleaned</div>' },
    ],
    ['the reply id without its brackets', { inReplyTo: 'm1@example.test', references: '<m0@example.test>' }],
    [
      'the order and the types of the files',
      {
        attachments: [
          { filename: 'two.txt', content: b64('two'), contentType: 'application/octet-stream' },
          { filename: 'one.txt', content: b64('one') },
        ],
      },
    ],
    [
      'an inline picture of the quote',
      {
        forwardedAttachments: [
          ...base.forwardedAttachments,
          { messageId: '11111111-1111-4111-8111-111111111111', part: '3', contentId: 'logo' },
        ],
      },
    ],
    [
      'the draft, the undo time and the font',
      { draft: { uid: 9 }, undoSeconds: 5, composeFont: { size: '12px' } },
    ],
    [
      'a line cut in two',
      {
        body: base.body
          .replace('<p>At noon', '<div>At</div><div><br></div><div>noon')
          .replace('</p>', '</div>'),
      },
    ],
  ])('is the same with %s', (_, extra) => {
    expect(changed(extra)).toBe(false);
  });

  it.each<[string, Extra]>([
    ['sender', { aliasId: undefined }],
    ['a recipient', { to: ['ana@example.test'] }],
    ['a recipient moved to Bcc', { cc: [], bcc: ['di@example.test', 'cy@example.test'] }],
    ['the subject', { subject: 'Dinner' }],
    ['the text', { body: base.body.replace('noon', 'one') }],
    ['the text after a picture', { body: base.body.replace('sharp', 'or later') }],
    ['the quote taken off', { quotedBody: '', quotedBodyHtml: undefined }],
    ['the message answered', { inReplyTo: '<m2@example.test>' }],
    ['a file taken off', { attachments: base.attachments.slice(1) }],
    [
      'a file with other bytes',
      { attachments: [base.attachments[1], { filename: 'one.txt', content: b64('ONE') }] },
    ],
    ['a file renamed', { attachments: [base.attachments[1], { filename: '1.txt', content: b64('one') }] }],
    ['a forwarded file taken off', { forwardedAttachments: [] }],
    ['the signature', { editedSignature: '' }],
    ['the priority', { priority: 'high' }],
    ['the read receipt', { readReceipt: true }],
    ['the bold', { body: base.body.replace(/<\/?b>/g, '') }],
  ])('is another with %s changed', (_, extra) => {
    expect(changed(extra)).toBe(true);
  });

  it('tells where a link goes, and takes a list as the same one written in one line', () => {
    const say = (body: string) => of({ body });
    expect(
      contentChanged(say('<a href="https://a.test">here</a>'), say('<a href="https://b.test">here</a>')),
    ).toBe(true);
    expect(contentChanged(say('<div>x</div><ul><li>a</li></ul>'), say('<div>x - a</div>'))).toBe(false);
  });

  it('never says changed of an OpenPGP message, nor of one kept without its content', () => {
    const pgp = (n: string): SendInput => ({
      ...validateSendInput({ accountId: 'acc', to: ['a@b.c'] }),
      pgp: { kind: 'encrypted', armored: n },
    });
    expect(contentOf(KEY, 'u', pgp('1'))).toBeNull();
    expect(contentChanged(of(), contentOf(KEY, 'u', pgp('2')))).toBe(false);
    expect(contentChanged(null, of())).toBe(false);
  });

  it('is the same with files under other ids, and with files that are gone', () => {
    const first = of({}, { uploads: ['a', 'b'] });
    expect(Object.keys(first?.files ?? {})).toEqual(['a', 'b']);
    expect(contentChanged(first, of({}, { uploads: ['c', 'd'] }))).toBe(false);
    if (!first) throw new Error('no content');
    const { gone, others } = knownFiles(first, ['a', 'b']);
    expect(others).toEqual([]);
    expect(contentChanged(first, of({ attachments: [] }, { gone }))).toBe(false);
    const less = knownFiles(first, ['a', 'c', 'constructor']);
    expect(less.others).toEqual(['c', 'constructor']);
    expect(contentChanged(first, of({ attachments: [] }, { gone: less.gone }))).toBe(true);
    expect(
      contentChanged(first, of({ attachments: [base.attachments[1]] }, { uploads: ['c'], gone: less.gone })),
    ).toBe(false);
  });

  it('knows a picture by its bytes, in any form, and its place', () => {
    const img = (src: string) => `<img src="${src}">`;
    const data = (x: string) => img(`data:image/png;base64,${b64(x)}`);
    const say = (body: string, options: ContentOptions = {}) => of({ body: `<p>see ${body}</p>` }, options);
    const file = { attachments: [{ filename: 'p.png', content: b64('A') }] };
    const parts = [{ cid: 'x@y', content: Buffer.from('A') }];
    const first = say(data('A'));
    // the same one
    expect(contentChanged(first, say(img(`DATA:image/x-png;name=a;base64,${b64('A')}`)))).toBe(false);
    expect(contentChanged(first, say(img('cid:X%40y'), { parts }))).toBe(false);
    const byId = (options: ContentOptions, src = 'upload:U1', attachments = file.attachments) =>
      of({ body: `<p>see ${img(src)}</p>`, attachments }, options);
    const uploaded = byId({ uploads: ['u1'] });
    expect(contentChanged(of({ body: `<p>see ${data('A')}</p>`, ...file }), uploaded)).toBe(false);
    const { gone } = knownFiles(uploaded as SendContent, ['u1']);
    expect(contentChanged(uploaded, byId({ gone }, 'upload:u1', []))).toBe(false);
    // another one, one less, one more, two that changed places, one moved in the text
    expect(contentChanged(first, say(data('B')))).toBe(true);
    expect(contentChanged(say(img('cid:x@y'), { parts }), say(data('B')))).toBe(true);
    expect(contentChanged(uploaded, of({ body: `<p>see ${data('B')}</p>`, ...file }))).toBe(true);
    expect(contentChanged(first, say(''))).toBe(true);
    expect(contentChanged(first, say(data('A') + data('A')))).toBe(true);
    expect(contentChanged(say(data('A') + data('B')), say(data('B') + data('A')))).toBe(true);
    expect(contentChanged(first, of({ body: `<p>${data('A')} see</p>` }))).toBe(true);
    // a `cid:` read the first time is known to the next one, which reads nothing
    const read = say(img('cid:x@y') + data('B'), { parts });
    const known = read?.files ?? {};
    expect(contentChanged(read, say(img('cid:x@y') + data('B'), { known }))).toBe(false);
    expect(say(img('cid:x@y'), { known })?.pictures).toEqual(first?.pictures);
    // nobody knows what it shows
    for (const src of [
      'cid:other',
      'upload:u9',
      'https://a.test/x.png',
      '/api/images/1',
      'blob:1',
      '',
      'data:image/svg+xml,x',
    ])
      expect([src, contentChanged(first, say(img(src)))]).toEqual([src, false]);
    expect(contentChanged(say(img('cid:q') + data('A')), say(data('Z') + data('B')))).toBe(true);
  });

  it('reads an HTML text as the plain one it came from', () => {
    const plain = (body: string) => of({ body, bodyIsHtml: false });
    const html = (body: string) => of({ body });
    for (const [a, b] of [
      ['a & b < c > d "e" \'f\'', '<div>a &amp; b &lt; c &gt; d &quot;e&quot; &#39;f&#x27;</div>'],
      ['a &amp; b', 'a &amp;amp; b'],
      [
        'see https://a.test/x?a=1&b=2 now',
        'see <a href="https://a.test/x?a=1&amp;b=2">https://a.test/x?a=1&amp;b=2</a> now',
      ],
      ['at a.test', 'at <a href="https://a.test/">a.test</a>'],
      ['one\ntwo\n\n- x\n- y', '<div>one</div><div>two</div><div><br></div><ul><li>x</li><li>y</li></ul>'],
    ] as const)
      expect([a, contentChanged(plain(a), html(b))]).toEqual([a, false]);
    expect(contentChanged(html('<s>no</s> yes'), html('no yes'))).toBe(true);
    expect(contentChanged(html('<strike>no</strike>'), html('<del>no</del>'))).toBe(false);
  });

  it('takes a space that moved for a change, not one that grows or shrinks', () => {
    const say = (body: string) => of({ body, bodyIsHtml: false });
    expect(contentChanged(say('a bc'), say('ab c'))).toBe(true);
    expect(contentChanged(say('a bc'), say('abc'))).toBe(true);
    expect(contentChanged(say('a   bc '), say('a\r\n\r\nbc'))).toBe(false);
    expect(contentChanged(of({ body: '<p>a</p><p>bc</p>' }), of({ body: '<p>a<br>\n bc</p>' }))).toBe(false);
  });

  it('counts when a scheduled message leaves, to the minute', () => {
    const at = (s: string) => of({}, { sendAt: new Date(s) });
    const first = at('2026-12-25T10:00:01Z');
    expect(contentChanged(first, at('2026-12-25T10:00:59Z'))).toBe(false);
    expect(contentChanged(first, at('2026-12-25T10:01:00Z'))).toBe(true);
  });

  it('tells nothing of a content made by another version', () => {
    const old = { ...(of({ subject: 'Other' }) as SendContent), v: 1 };
    expect(contentChanged(old, of())).toBe(false);
    expect(contentChanged({ again: true } as unknown as SendContent, of())).toBe(false);
  });

  it('holds hashes alone, of this instance and this user', () => {
    const kept = JSON.stringify(of({}, { uploads: ['a', 'b'] }));
    for (const word of ['Lunch', 'noon', 'ana', 'one.txt', b64('one')]) expect(kept).not.toContain(word);
    expect(of({}, {}, 'v')?.hash).not.toBe(of()?.hash);
    const input = validateSendInput(base);
    expect(contentOf(contentKey('11'.repeat(32)), 'u', input)?.hash).not.toBe(of()?.hash);
  });

  // The growth of the time with the size is held, not a number of seconds that depends on the machine: four times
  // the markup takes about four times as long in one pass, and sixteen times as long if each tag reads the rest.
  it('reads hostile markup in one pass', () => {
    const cost = (n: number) => {
      const bodies = [
        '<img '.repeat(n),
        '<img "'.repeat(n),
        `<a ${' href'.repeat(n)}>`,
        `<a ${' '.repeat(n)}>`,
        '<a>'.repeat(n),
        '&amp'.repeat(n),
        '<a href=x><img src=y>'.repeat(n / 4),
      ];
      const t = performance.now();
      for (const body of bodies) of({ body });
      return performance.now() - t;
    };
    const small = Math.min(cost(100_000), cost(100_000));
    // Never held against less than a tenth of a second: under that, a pause of the machine decides.
    expect(cost(400_000)).toBeLessThan(10 * Math.max(small, 100));
  }, 60_000);
});
