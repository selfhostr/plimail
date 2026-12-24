import { describe, expect, it } from 'vitest';
import { downloadBody, downloadText, INLINE_IMAGE_REPEAT_BUDGET } from './download.ts';
import { fakeBodyClient } from './fakeBodyClient.testkit.ts';
import type { StructNode } from './structure.ts';

const PNG = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(40, 1)]);

const related = (html: string, imgs: StructNode[] = []): StructNode => ({
  type: 'multipart/mixed',
  childNodes: [
    {
      type: 'multipart/related',
      part: '1',
      childNodes: [
        { part: '1.1', type: 'text/html', parameters: { charset: 'utf-8' }, size: html.length },
        ...imgs,
      ],
    },
    {
      part: '2',
      type: 'application/pdf',
      size: 5_000_000,
      disposition: 'attachment',
      dispositionParameters: { filename: 'a‮txt.pdf' },
      encoding: 'base64',
    },
  ],
});
const img = (part: string, id: string, size = PNG.length): StructNode => ({
  part,
  type: 'image/png',
  id: `<${id}>`,
  size,
  encoding: 'base64',
  disposition: 'inline',
});

describe('downloadBody', () => {
  it('embeds a referenced cid image as a data: URI and never downloads the attachment', async () => {
    const html = '<p>hi</p><img src="cid:logo@x">';
    const { client, calls } = fakeBodyClient(related(html, [img('1.2', 'logo@x')]), {
      '1.1': Buffer.from(html),
      '1.2': PNG,
    });
    const body = await downloadBody(client, 1);
    expect(body?.html).toContain(`src="data:image/png;base64,${PNG.toString('base64')}"`);
    expect(body?.html).not.toContain('cid:');
    expect(body?.cidsComplete).toBe(true);
    expect(calls).not.toContain('download 2');
    expect(body?.attachments).toEqual([
      {
        part: '2',
        filename: 'atxt.pdf',
        type: 'application/pdf',
        encoding: 'base64',
        size: 5_000_000,
        disposition: 'attachment',
      },
    ]);
  });

  it('shows an image sent as an attachment where the HTML names its Content-ID, and still lists it', async () => {
    const html = '<p>hi</p><img src="cid:179483315995.66239@bfh.example">';
    const logo: StructNode = {
      ...img('2', '179483315995.66239@bfh.example'),
      disposition: 'attachment',
      dispositionParameters: { filename: 'logo.png' },
    };
    const tree: StructNode = {
      type: 'multipart/mixed',
      childNodes: [
        { part: '1', type: 'text/html', parameters: { charset: 'utf-8' }, size: html.length },
        logo,
      ],
    };
    const { client } = fakeBodyClient(tree, { '1': Buffer.from(html), '2': PNG });
    const body = await downloadBody(client, 1);
    expect(body?.html).toContain(`src="data:image/png;base64,${PNG.toString('base64')}"`);
    expect(body?.html).not.toContain('cid:');
    expect(body?.cidsComplete).toBe(true);
    expect(body?.attachments).toEqual([
      {
        part: '2',
        filename: 'logo.png',
        type: 'image/png',
        encoding: 'base64',
        size: PNG.length,
        disposition: 'attachment',
      },
    ]);
  });

  it('never embeds an attached image by its file name, nor one the HTML does not name, and lists both', async () => {
    const html = '<img src="photo.png">';
    const attached = (part: string, id: string, filename: string): StructNode => ({
      ...img(part, id),
      disposition: 'attachment',
      dispositionParameters: { filename },
    });
    const tree = related(html, [attached('1.2', 'unused@x', 'photo.png'), attached('1.3', '', 'other.png')]);
    const { client, calls } = fakeBodyClient(tree, { '1.1': Buffer.from(html), '1.2': PNG, '1.3': PNG });
    const body = await downloadBody(client, 1);
    expect(body?.html).not.toContain('data:');
    expect(body?.attachments.map((a) => a.part)).toEqual(['1.2', '1.3', '2']);
    expect(calls).not.toContain('download 1.2');
  });

  it('lists an image the HTML does not reference as an attachment, without downloading it', async () => {
    const { client, calls } = fakeBodyClient(related('<p>x</p>', [img('1.2', 'unused')]), {
      '1.1': Buffer.from('<p>x</p>'),
    });
    const body = await downloadBody(client, 1);
    expect(body?.attachments.map((a) => a.part)).toEqual(['1.2', '2']);
    expect(calls).not.toContain('download 1.2');
  });

  it('lists a referenced "image" whose bytes are text as an attachment and leaves no data: URI', async () => {
    const html = '<img src="cid:a">';
    const { client } = fakeBodyClient(related(html, [img('1.2', 'a')]), {
      '1.1': Buffer.from(html),
      '1.2': Buffer.from('<html>not an image</html>'),
    });
    const body = await downloadBody(client, 1);
    expect(body?.html).not.toContain('data:');
    expect(body?.attachments.map((a) => a.part)).toContain('1.2');
  });

  it('reports cidsComplete=false when an image part came back empty', async () => {
    const html = '<img src="cid:a">';
    const { client } = fakeBodyClient(related(html, [img('1.2', 'a')]), { '1.1': Buffer.from(html) });
    const body = await downloadBody(client, 1);
    expect(body?.cidsComplete).toBe(false);
    expect(body?.html).toContain('cid:a');
  });

  it('embeds the first reference always, later repeats only within the budget', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(Math.floor(INLINE_IMAGE_REPEAT_BUDGET * 0.4))]);
    const html = '<img src="cid:a"><img src="cid:a"><img src="cid:a"><img src="cid:a">';
    const { client } = fakeBodyClient(related(html, [img('1.2', 'a', big.length)]), {
      '1.1': Buffer.from(html),
      '1.2': big,
    });
    const out = (await downloadBody(client, 1))?.html ?? '';
    const embedded = out.split('data:image/png').length - 1;
    const left = out.split('cid:a').length - 1;
    expect(embedded).toBeGreaterThanOrEqual(2);
    expect(left).toBeGreaterThan(0);
    expect(embedded + left).toBe(4);
  });

  it('keeps a plain and an HTML part as alternatives instead of joining them', async () => {
    const structure: StructNode = {
      type: 'multipart/alternative',
      childNodes: [
        { part: '1', type: 'text/plain', size: 5 },
        { part: '2', type: 'text/html', size: 12 },
      ],
    };
    const { client } = fakeBodyClient(structure, {
      '1': Buffer.from('plain'),
      '2': Buffer.from('<p>html é</p>'),
    });
    const body = await downloadBody(client, 1);
    expect(body?.text?.trim()).toBe('plain');
    expect(body?.html?.trim()).toBe('<p>html é</p>');
  });

  it('shows the last version of an alternative nested in another and never downloads the others', async () => {
    const structure: StructNode = {
      type: 'multipart/alternative',
      childNodes: [
        { part: '1', type: 'text/plain', size: 11 },
        {
          part: '2',
          type: 'multipart/alternative',
          childNodes: [
            { part: '2.1', type: 'text/plain', size: 11 },
            { part: '2.2', type: 'text/html', size: 17 },
          ],
        },
      ],
    };
    const { client, calls } = fakeBodyClient(structure, {
      '1': Buffer.from('outer plain'),
      '2.1': Buffer.from('inner plain'),
      '2.2': Buffer.from('<p>inner html</p>'),
    });
    const body = await downloadBody(client, 1);
    expect(body?.text?.trim()).toBe('inner plain');
    expect(body?.html?.trim()).toBe('<p>inner html</p>');
    expect(body?.attachments).toEqual([]);
    expect(calls.filter((c) => c.startsWith('download'))).toEqual(['download 2.1', 'download 2.2']);
  });

  it('takes the text and the HTML from different levels without joining them', async () => {
    const structure: StructNode = {
      type: 'multipart/alternative',
      childNodes: [
        { part: '1', type: 'text/html', size: 14 },
        { part: '2', type: 'text/plain', size: 5 },
        {
          part: '3',
          type: 'multipart/related',
          childNodes: [
            {
              part: '3.1',
              type: 'multipart/alternative',
              childNodes: [{ part: '3.1.1', type: 'text/html', size: 11 }],
            },
            img('3.2', 'logo@x'),
          ],
        },
      ],
    };
    const { client } = fakeBodyClient(structure, {
      '1': Buffer.from('<p>rough</p>'),
      '2': Buffer.from('plain'),
      '3.1.1': Buffer.from('<p>html</p>'),
      '3.2': PNG,
    });
    const body = await downloadBody(client, 1);
    expect(body?.text?.trim()).toBe('plain');
    expect(body?.html?.trim()).toBe('<p>html</p>');
  });

  it('still shows the body parts of a multipart/mixed one after the other', async () => {
    const structure: StructNode = {
      type: 'multipart/mixed',
      childNodes: [
        {
          part: '1',
          type: 'multipart/alternative',
          childNodes: [
            { part: '1.1', type: 'text/plain', size: 4 },
            { part: '1.2', type: 'text/html', size: 11 },
          ],
        },
        { part: '2', type: 'text/plain', size: 6 },
      ],
    };
    const { client } = fakeBodyClient(structure, {
      '1.1': Buffer.from('main'),
      '1.2': Buffer.from('<p>main</p>'),
      '2': Buffer.from('footer'),
    });
    const body = await downloadBody(client, 1);
    expect(body?.text).toContain('main');
    expect(body?.text).toContain('footer');
    expect(body?.html).toContain('<p>main</p>');
    expect(body?.html).toContain('footer');
  });

  it('matches cid: references to Content-IDs case-insensitively, percent-decoded, with or without brackets', async () => {
    const html = '<img src="cid:Logo@X"><img src="cid:img%201@x"><img src=\'cid:<Br@X>\'>';
    const { client } = fakeBodyClient(
      related(html, [img('1.2', 'logo@x'), img('1.3', 'IMG 1@x'), img('1.4', 'br@x')]),
      {
        '1.1': Buffer.from(html),
        '1.2': PNG,
        '1.3': PNG,
        '1.4': PNG,
      },
    );
    const body = await downloadBody(client, 1);
    expect(body?.html).not.toContain('cid:');
    expect(body?.html?.split('data:image/png').length).toBe(4);
    expect(body?.attachments.map((a) => a.part)).toEqual(['2']);
  });

  it('resolves an image of a multipart/related by its Content-Location or file name', async () => {
    const html =
      '<img src="banner.png"><img src=photo.jpg><td style="background:url(\'https://x.test/bg.png\')"><img src="https://x.test/remote.png">';
    const loc = (part: string, location: string): StructNode => ({
      part,
      type: 'image/png',
      location,
      size: PNG.length,
    });
    const named: StructNode = { ...loc('1.3', ''), parameters: { name: 'photo.jpg' } };
    const { client, calls } = fakeBodyClient(
      related(html, [
        loc('1.2', 'banner.png'),
        named,
        loc('1.4', 'https://x.test/bg.png'),
        loc('1.5', 'unused.png'),
      ]),
      { '1.1': Buffer.from(html), '1.2': PNG, '1.3': PNG, '1.4': PNG },
    );
    const body = await downloadBody(client, 1);
    const uri = `data:image/png;base64,${PNG.toString('base64')}`;
    expect(body?.html).toBe(
      `<img src="${uri}"><img src="${uri}"><td style="background:url(${uri})"><img src="https://x.test/remote.png">`,
    );
    expect(calls).not.toContain('download 1.5');
    expect(body?.attachments.map((a) => [a.part, a.filename])).toEqual([
      ['1.5', 'attachment'],
      ['2', 'atxt.pdf'],
    ]);
  });

  it('does not resolve a Content-Location outside a multipart/related', async () => {
    const html = '<img src="banner.png">';
    const structure: StructNode = {
      type: 'multipart/mixed',
      childNodes: [
        { part: '1', type: 'text/html', size: html.length },
        { part: '2', type: 'image/png', location: 'banner.png', size: PNG.length },
      ],
    };
    const { client } = fakeBodyClient(structure, { '1': Buffer.from(html), '2': PNG });
    const body = await downloadBody(client, 1);
    expect(body?.html?.trim()).toBe(html);
    expect(body?.attachments.map((a) => a.part)).toEqual(['2']);
  });

  it('names an attachment that has no file name "attachment"', async () => {
    const structure: StructNode = {
      type: 'multipart/mixed',
      childNodes: [
        { part: '1', type: 'text/plain', size: 2 },
        { part: '2', type: 'application/vnd.ms-excel', disposition: 'ATTACHMENT', size: 10 },
        { part: '3', type: 'application/pdf', dispositionParameters: { filename: ' \u202e ' }, size: 10 },
      ],
    };
    const { client } = fakeBodyClient(structure, { '1': Buffer.from('hi') });
    const body = await downloadBody(client, 1);
    expect(body?.attachments.map((a) => a.filename)).toEqual(['attachment', 'attachment']);
  });

  // A stranger writes this HTML and the server reads it on its only thread as soon as the mail arrives. Each token
  // opens a reference that never closes: reading must stay linear, whatever is repeated.
  it.each([
    'url(',
    'url( ',
    'url(a',
    'url("',
    "url('",
    'url("a\' ',
    ' src=',
    ' src="',
    " src='",
    ' src=url(',
    ' background= ',
    '(cid:',
    '("cid:<',
    '( cid:a(',
    '"cid:',
  ])(
    'reads a mail made of %j repeated in linear time',
    async (token) => {
      const time = async (size: number) => {
        const html = `<p>${token.repeat(Math.ceil(size / token.length))}`;
        const { client } = fakeBodyClient(related(html, [img('1.2', 'logo@x')]), {
          '1.1': Buffer.from(html),
          '1.2': PNG,
        });
        const start = performance.now();
        await downloadBody(client, 1);
        return performance.now() - start;
      };
      // 1 MB took minutes when it was quadratic; the limit leaves room for a loaded machine.
      expect(await time(1_000_000)).toBeLessThan(3_000);
    },
    20_000,
  );

  it('returns null for a message that is gone', async () => {
    const { client } = fakeBodyClient({ type: 'text/plain' }, {});
    (client as unknown as { fetchOne: () => Promise<false> }).fetchOne = async () => false;
    expect(await downloadBody(client, 9)).toBeNull();
  });
});

describe('downloadBody on OpenPGP mail', () => {
  const ARMOR = '-----BEGIN PGP MESSAGE-----\n\nhF4DpxmJK1STyiUSAQdA\n-----END PGP MESSAGE-----\n';
  const encrypted = (second: StructNode): StructNode => ({
    type: 'multipart/encrypted',
    parameters: { protocol: 'application/pgp-encrypted', boundary: 'b' },
    childNodes: [{ part: '1', type: 'application/pgp-encrypted', size: 12 }, second],
  });

  it('reads PGP/MIME from the root, lists only the ciphertext and downloads no body', async () => {
    const ciphertext: StructNode = {
      part: '2',
      type: 'application/octet-stream',
      size: 600,
      parameters: { name: 'encrypted.asc' },
    };
    const { client, calls } = fakeBodyClient(encrypted(ciphertext), { '2': Buffer.from(ARMOR) });
    const body = await downloadBody(client, 1);
    expect(body).toMatchObject({ html: null, text: null, pgp: 'encrypted' });
    expect(body?.attachments.map((a) => [a.part, a.type, a.filename])).toEqual([
      ['2', 'application/octet-stream', 'encrypted.asc'],
    ]);
    expect(calls.filter((c) => c.startsWith('download'))).toEqual([]);
  });

  it('never shows a ciphertext part labelled text/html as the body', async () => {
    const { client, calls } = fakeBodyClient(encrypted({ part: '2', type: 'text/html', size: 600 }), {
      '2': Buffer.from(`<img src=x onerror=alert(1)>${ARMOR}`),
    });
    const body = await downloadBody(client, 1);
    expect(body).toMatchObject({ html: null, text: null, pgp: 'encrypted' });
    expect(body?.attachments.map((a) => [a.part, a.type])).toEqual([['2', 'text/html']]);
    expect(calls.filter((c) => c.startsWith('download'))).toEqual([]);
  });

  it('says signed for multipart/signed, and encrypted for an inline armored text', async () => {
    const signed: StructNode = {
      type: 'multipart/signed',
      parameters: { protocol: 'application/pgp-signature', micalg: 'pgp-sha256', boundary: 's' },
      childNodes: [
        { part: '1', type: 'text/plain', size: 10, parameters: { charset: 'us-ascii' } },
        { part: '2', type: 'application/pgp-signature', size: 200, parameters: { name: 'signature.asc' } },
      ],
    };
    const s = fakeBodyClient(signed, { '1': Buffer.from('Signed hi') });
    expect(await downloadBody(s.client, 1)).toMatchObject({ text: 'Signed hi', pgp: 'signed' });

    const inline: StructNode = {
      part: '1',
      type: 'text/plain',
      size: ARMOR.length,
      parameters: { charset: 'us-ascii' },
    };
    const i = fakeBodyClient(inline, { '1': Buffer.from(ARMOR) });
    expect(await downloadBody(i.client, 1)).toMatchObject({ pgp: 'encrypted' });

    const plain = fakeBodyClient({ ...inline, size: 5 }, { '1': Buffer.from('hello') });
    expect(await downloadBody(plain.client, 1)).toMatchObject({ text: 'hello', pgp: null });
  });
});

describe('downloadText (INV-13)', () => {
  const plain: StructNode = { part: '1', type: 'text/plain', size: 10 };
  const latin1 = Buffer.from('Caf\xe9 \xe0 la carte', 'latin1');
  const utf8 = Buffer.from('Ünïcödé ✓', 'utf8');
  const text = async (bytes: Buffer, charset?: string) => {
    const { client } = fakeBodyClient(plain, { '1': bytes }, charset ? { charsets: { '1': charset } } : {});
    return (await downloadText(client, 1, '1', 1000)).toString('utf8');
  };

  it.each([
    ['an unknown label, Latin-1 bytes', latin1, 'x-made-up', 'Café à la carte'],
    ['an unknown label, UTF-8 bytes', utf8, 'x-made-up', 'Ünïcödé ✓'],
    ['no label, Latin-1 bytes', latin1, undefined, 'Café à la carte'],
    ['no label, UTF-8 bytes', utf8, undefined, 'Ünïcödé ✓'],
    ['us-ascii carrying UTF-8', utf8, 'us-ascii', 'Ünïcödé ✓'],
    ['us-ascii carrying Latin-1', latin1, 'us-ascii', 'Café à la carte'],
    // Declared UTF-8, or converted by imapflow (which then says utf-8): never second-guessed.
    ['declared or converted UTF-8', Buffer.from('caf\xe9!', 'latin1'), 'utf-8', 'caf\ufffd!'],
  ])('%s', async (_name, bytes, charset, expected) => {
    expect(await text(bytes, charset)).toBe(expected);
  });

  it('keeps a part cut inside a UTF-8 character (size limit) as UTF-8', async () => {
    expect(await text(utf8.subarray(0, utf8.length - 1), 'x-made-up')).toBe('Ünïcödé ');
  });

  it('reads an unknown-charset body as windows-1252 in the reader', async () => {
    const { client } = fakeBodyClient(
      { part: '1', type: 'text/plain', parameters: { charset: 'x-made-up' }, size: latin1.length },
      { '1': latin1 },
      { charsets: { '1': 'x-made-up' } },
    );
    expect((await downloadBody(client, 1))?.text?.trim()).toBe('Café à la carte');
  });
});
