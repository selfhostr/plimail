import { describe, expect, it } from 'vitest';
import { explained, renderExplained } from '../../explained.ts';
import type { Snapshot } from './collect.ts';
import { hardCases, labCases, messageIdOf, noise, singleByte } from './corpus.ts';
import { diffSnapshots, renderReport } from './diff.ts';
import { htmlFeatures, urlClass } from './html.ts';
import { body, plainText, row, scrub } from './normalize.ts';

describe('corpus', () => {
  it('has one Message-ID per message, written in the headers', async () => {
    // The 5 MB attachment is hashed and base64-encoded byte by byte: seconds on a loaded runner, and this
    // test only reads Message-IDs, so it uses a small one.
    const all = [...(await labCases(16 * 1024)), ...hardCases()];
    expect(all.length).toBeGreaterThan(40);
    const ids = all.map((m) => m.messageId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of all) expect([m.name, messageIdOf(m.raw)]).toEqual([m.name, m.messageId]);
  });

  it('encodes the charsets it claims (checked with the platform decoders)', () => {
    expect(new TextDecoder('koi8-r').decode(singleByte('koi8-r', 'Привет'))).toBe('Привет');
    expect(new TextDecoder('windows-1251').decode(singleByte('windows-1251', 'мир'))).toBe('мир');
    const raw = (name: string) => hardCases().find((m) => m.name === name)?.raw ?? Buffer.alloc(0);
    expect(
      new TextDecoder('iso-2022-jp').decode(
        raw('iso-2022-jp').subarray(raw('iso-2022-jp').indexOf('\r\n\r\n') + 4),
      ),
    ).toContain('日本語のメール');
    expect(new TextDecoder('gbk').decode(Buffer.from('\xd6\xd0\xce\xc4', 'latin1'))).toBe('中文');
    expect(new TextDecoder('shift_jis').decode(Buffer.from('\x93\xfa\x96\x7b', 'latin1'))).toBe('日本');
    expect(new TextDecoder('big5').decode(Buffer.from('\xa4\xa4\xa4\xe5', 'latin1'))).toBe('中文');
    expect(new TextDecoder('euc-kr').decode(Buffer.from('\xc7\xd1\xb1\xb9', 'latin1'))).toBe('한국');
  });

  it('is the same bytes on every run', () => {
    expect(noise(64, 'x').equals(noise(64, 'x'))).toBe(true);
    expect(hardCases().map((m) => m.raw.length)).toEqual(hardCases().map((m) => m.raw.length));
  });
});

describe('html features', () => {
  it('decodes proxy URLs and summarizes data: URIs', () => {
    expect(urlClass('/api/mail/messages/abc/image?u=https%3A%2F%2Fx.example%2Fa.png&amp;w=200')).toBe(
      'proxy:https://x.example/a.png w=200',
    );
    expect(urlClass('data:image/png;base64,AAAA')).toMatch(/^data:image\/png 3B sha1=[0-9a-f]{10}$/);
  });

  it('keeps visible text, links, images and anything that could run', () => {
    const f = htmlFeatures(
      '<style>p{background:url(javascript:x)}</style><p onclick="x()">Hi <a href="javascript:y">there</a></p><img src="cid:a"><script>z</script>',
    );
    expect(f.text).toBe('Hi there');
    expect(f.links).toEqual(['javascript:y']);
    expect(f.images).toEqual(['cid:a']);
    expect(f.cssUrls).toEqual(['javascript:x']);
    expect(f.unsafe).toEqual(expect.arrayContaining(['<script>', 'p[onclick]', 'a[href=javascript:y]']));
    expect(f.tags).toMatchObject({ p: 1, a: 1, img: 1, script: 1, style: 1 });
  });
});

describe('normalize', () => {
  it('turns ids into placeholders, dates into one ISO form, and drops the account fields', () => {
    expect(scrub({ id: '6f1c1a54-8c7e-4c55-9d43-1b1f0b6a7f10', d: '2025-12-02T09:00:00+00:00' })).toEqual({
      id: '<uuid>',
      d: '2025-12-02T09:00:00.000Z',
    });
    expect(row({ id: 'x', account_color: '#fff', subject: 'S' })).toEqual({ subject: 'S' });
    expect(plainText('a  \r\nb\r\n\r\n')).toBe('a\nb');
  });

  it('reports a failed body by its status and error only', () => {
    expect(body({ status: 504, body: { error: 'timeout', timeout: true } })).toEqual({
      status: 504,
      error: 'timeout',
    });
  });
});

const snap = (subject: string, html: string, replyTo: unknown[] = []): Snapshot => ({
  listBefore: { id: 'a', subject, snippet: '', reply_to: replyTo },
  listAfter: { id: 'a', subject, snippet: 'x', reply_to: replyTo },
  message: { status: 200, body: { id: 'a', subject } },
  bodies: { default: { status: 200, body: { html, text: null, attachments: [], pgp: null } } },
});

describe('render diff', () => {
  const corpus = [
    { name: 'one', messageId: '<1@x>' },
    { name: 'two', messageId: '<2@x>' },
    { name: 'gone', messageId: '<3@x>' },
  ];

  it('pairs by Message-ID, compares each field, and lists messages one side did not list', () => {
    const legacy = new Map([
      ['<1@x>', snap('Same', '<p>Hello</p>')],
      ['<2@x>', snap('Café', '<p>Old</p>', [{ name: '', email: 'a@x' }])],
    ]);
    const neu = new Map([
      ['<1@x>', snap('Same', '<div>Hello</div>')],
      ['<2@x>', snap('Caf�', '<p>Old</p>')],
    ]);
    const result = diffSnapshots(corpus, legacy, neu);
    expect(result.missing).toEqual(['gone (old and new)']);
    const paths = result.differences.map((d) => `${d.case} ${d.path} ${d.kind}`);
    expect(paths).toContain('one body:default response.html.tags.p missing-key');
    expect(paths).toContain('two listBefore response.subject value');
    expect(paths).toContain('two listBefore response.reply_to length');
    const report = renderReport(corpus, result, [...renderExplained, ...explained], {
      legacy: 'old',
      new: 'new',
    });
    // reply_to [] is explained (a G2 rule, which render.ts applies too); the subject and the HTML structure are not
    expect(report.differences.find((d) => d.path === 'response.reply_to')?.explainedBy).toMatch(/Reply-To/);
    expect(report.unexplained).toBeGreaterThan(0);
    expect(report.markdown).toContain('#### two');
    expect(report.markdown).toContain('`subject`');
  });

  it('applies aliases to the new side (the other lab mailbox)', () => {
    const legacy = new Map([['<1@x>', snap('to u6', '<p>u6</p>')]]);
    const neu = new Map([['<1@x>', snap('to u7', '<p>u7</p>')]]);
    expect(diffSnapshots(corpus.slice(0, 1), legacy, neu, 'u7=u6').differences).toEqual([]);
  });
});

describe('render rules "better on purpose" (issue #49)', () => {
  const run = (name: string, legacy: Snapshot, neu: Snapshot) => {
    const corpus = [{ name, messageId: '<1@x>' }];
    const result = diffSnapshots(corpus, new Map([['<1@x>', legacy]]), new Map([['<1@x>', neu]]));
    return renderReport(corpus, result, [...renderExplained, ...explained], { legacy: 'old', new: 'new' });
  };
  const withBody = (s: Snapshot, text: string, html: string, snippet: string): Snapshot => ({
    ...s,
    listAfter: { ...(s.listAfter as object), snippet },
    bodies: { default: { status: 200, body: { html, text, attachments: [], pgp: null } } },
  });

  it('explains the invalid encoded word of encoded-words-edge, and only that subject', () => {
    const old = 'café crème and ��[jǺend';
    const wanted = 'café crème and =?UTF-8?B?not base64!?= end';
    expect(run('encoded-words-edge', snap(old, '<p>x</p>'), snap(wanted, '<p>x</p>')).unexplained).toBe(0);
    // a neighbouring real difference stays reported: another subject, another message
    expect(
      run('encoded-words-edge', snap(old, '<p>x</p>'), snap('café crème', '<p>x</p>')).unexplained,
    ).toBeGreaterThan(0);
    expect(run('encoded-words', snap(old, '<p>x</p>'), snap(wanted, '<p>x</p>')).unexplained).toBeGreaterThan(
      0,
    );
  });

  it('explains the subject of subject-missing-and-long cut to 500 characters, and only that cut', () => {
    const long = 'Very long subject '.repeat(60).trim();
    expect(
      run('subject-missing-and-long', snap(long, '<p>x</p>'), snap(long.slice(0, 500), '<p>x</p>'))
        .unexplained,
    ).toBe(0);
    // cut elsewhere, or another text: still reported
    expect(
      run('subject-missing-and-long', snap(long, '<p>x</p>'), snap(long.slice(0, 499), '<p>x</p>'))
        .unexplained,
    ).toBeGreaterThan(0);
    expect(
      run('subject-missing-and-long', snap(long, '<p>x</p>'), snap(`x${long.slice(0, 499)}`, '<p>x</p>'))
        .unexplained,
    ).toBeGreaterThan(0);
    expect(
      run('cjk-plain', snap(long, '<p>x</p>'), snap(long.slice(0, 500), '<p>x</p>')).unexplained,
    ).toBeGreaterThan(0);
  });

  it('explains the concatenated inline parts of cjk-mixed, and only those values', () => {
    const old = withBody(snap('s', '<p>日本</p>'), '한국', '<p>日本</p>', '한국');
    const neu = withBody(snap('s', '<p>日本</p>'), '日本\n\n한국', '<p>日本</p><div>한국</div>', '日本 한국');
    expect(run('cjk-mixed', old, neu).unexplained).toBe(0);
    // the text of the new side is something else: still reported
    const other = withBody(snap('s', '<p>日本</p>'), '中文', '<p>日本</p><div>한국</div>', '日本 한국');
    expect(run('cjk-mixed', old, other).unexplained).toBeGreaterThan(0);
    // another message with the same shape of difference is not explained
    expect(run('cjk-plain', old, neu).unexplained).toBeGreaterThan(0);
  });
});

describe('render allowlist, G2 run 5 (issue #49)', () => {
  const att = (part: string, filename: string, type: string, encoding: string, size: number) => ({
    part,
    filename,
    type,
    encoding,
    size,
    disposition: 'inline',
  });
  const png = att('6', 'unreferenced.png', 'image/png', 'base64', 98);
  const svg = att('4', 'vector.svg', 'image/svg+xml', '7bit', 92);
  const withAttachments = (attachments: unknown[]): Snapshot => {
    const s = snap('cid images', '<p>x</p>');
    return {
      ...s,
      bodies: { default: { status: 200, body: { html: '<p>x</p>', text: null, attachments, pgp: null } } },
    };
  };
  const run = (name: string, legacy: unknown[], neu: unknown[]) => {
    const corpus = [{ name, messageId: '<c@x>' }];
    const result = diffSnapshots(
      corpus,
      new Map([['<c@x>', withAttachments(legacy)]]),
      new Map([['<c@x>', withAttachments(neu)]]),
    );
    return renderReport(corpus, result, [...renderExplained, ...explained], { legacy: 'old', new: 'new' })
      .unexplained;
  };

  it('the SVG of cid-related listed with the attachments, since it is not embedded', () => {
    expect(run('cid-related', [png], [svg, png])).toBe(0);
  });

  it('not another part, nor another message, nor a lost attachment', () => {
    expect(
      run('cid-related', [png], [att('4', 'other.bin', 'application/octet-stream', 'base64', 5), png]),
    ).toBeGreaterThan(0);
    expect(run('cid-other', [png], [svg, png])).toBeGreaterThan(0);
    expect(run('cid-related', [png], [])).toBeGreaterThan(0);
  });
});

describe('render allowlist, G2 run 8: local references (#233)', () => {
  const withHtml = (name: 'default' | 'remoteImages', html: string): Snapshot => {
    const s = snap('s', '<p>x</p>');
    return {
      ...s,
      bodies: { [name]: { status: 200, body: { html, text: null, attachments: [], pgp: null } } },
    };
  };
  const run = (msg: string, legacy: Snapshot, neu: Snapshot) => {
    const corpus = [{ name: msg, messageId: '<r@x>' }];
    const result = diffSnapshots(corpus, new Map([['<r@x>', legacy]]), new Map([['<r@x>', neu]]));
    return renderReport(corpus, result, [...renderExplained, ...explained], { legacy: 'old', new: 'new' })
      .unexplained;
  };
  // html-trap's two relative images, with the other attributes of its body (sorted, compared by index).
  const page = '<p style="a"><a href="https://x.example/" rel="noopener">l</a></p>';
  const trapOld = `${page}<img src="x" loading="lazy" decoding="async"><img src=x loading="lazy">`;
  const trapNew = `${page}<img loading="lazy" decoding="async"><img loading="lazy">`;

  it('the relative <img src=x> of html-trap, removed by the new sanitizer', () => {
    expect(run('html-trap', withHtml('default', trapOld), withHtml('default', trapNew))).toBe(0);
  });

  it('not in another message, nor a remote image lost', () => {
    expect(run('newsletter', withHtml('default', trapOld), withHtml('default', trapNew))).toBeGreaterThan(0);
    const remote = `${page}<img src="https://x.example/a.png" loading="lazy" decoding="async">`;
    expect(run('html-trap', withHtml('default', remote), withHtml('default', trapNew))).toBeGreaterThan(0);
  });

  it('a protocol-relative image proxied as https in newsletter-trackers, and only as https', () => {
    const img = (u: string) =>
      `<img src="/api/mail/messages/a/image?u=${encodeURIComponent(u)}" decoding="async">`;
    const old = withHtml('remoteImages', img('//cdn.news.example/p.png'));
    expect(
      run('newsletter-trackers', old, withHtml('remoteImages', img('https://cdn.news.example/p.png'))),
    ).toBe(0);
    expect(
      run('newsletter-trackers', old, withHtml('remoteImages', img('http://cdn.news.example/p.png'))),
    ).toBeGreaterThan(0);
  });
});

describe('render allowlist, G2 run 13: windows-1252 bytes under a us-ascii label (#406)', () => {
  const withText = (text: string): Snapshot => {
    const s = snap('s', '<p>x</p>');
    return {
      ...s,
      listAfter: { ...(s.listAfter as object), snippet: text },
      bodies: { default: { status: 200, body: { html: null, text, attachments: [], pgp: null } } },
    };
  };
  const run = (msg: string, legacy: string, neu: string) => {
    const corpus = [{ name: msg, messageId: '<a@x>' }];
    const result = diffSnapshots(
      corpus,
      new Map([['<a@x>', withText(legacy)]]),
      new Map([['<a@x>', withText(neu)]]),
    );
    return renderReport(corpus, result, [...renderExplained, ...explained], { legacy: 'old', new: 'new' })
      .unexplained;
  };
  const old = 'It�s �fine� � really�';

  it('the windows-1252 reading of us-ascii-c1-8bit, where the old side showed U+FFFD', () => {
    expect(run('us-ascii-c1-8bit', old, 'It’s “fine” – really…')).toBe(0);
  });

  it('not a C1 control left in, nor another message, nor the iso-8859-1 fixtures', () => {
    expect(run('us-ascii-c1-8bit', old, 'It\u0092s \u0093fine\u0094 \u0096 really\u0085')).toBeGreaterThan(0);
    expect(run('us-ascii-c1-8bit', old, 'It’s �fine�')).toBeGreaterThan(0);
    expect(run('newsletter', old, 'It’s “fine” – really…')).toBeGreaterThan(0);
    expect(run('iso-8859-1-c1-8bit', 'J’ai', 'J\u0092ai')).toBeGreaterThan(0);
  });
});
