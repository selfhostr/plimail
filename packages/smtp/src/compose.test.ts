import { describe, expect, it } from 'vitest';
import {
  buildMessage,
  forwardedMessageAttachment,
  type HtmlTools,
  type Identity,
  renderRaw,
} from './compose.ts';
import { validateSendInput } from './input.ts';

type Node = { type: string; headers: string; children: Node[]; body: string };

/** The MIME tree of a rendered message: each part's type, raw headers and children (multiparts only). */
function mimeTree(raw: string): Node {
  const end = raw.indexOf('\r\n\r\n');
  const headers = raw.slice(0, end).replace(/\r\n[ \t]+/g, ' ');
  const body = raw.slice(end + 4);
  const type = /^Content-Type:\s*([^;\r\n]+)/im.exec(headers)?.[1]?.trim().toLowerCase() ?? 'text/plain';
  const boundary = /boundary="?([^";\r\n]+)"?/i.exec(headers)?.[1];
  if (!type.startsWith('multipart/') || !boundary) return { type, headers, children: [], body };
  const pieces = body.split(`--${boundary}`).slice(1);
  const children = pieces
    .filter((p) => !p.startsWith('--'))
    .map((p) => mimeTree(p.replace(/^\r\n/, '').replace(/\r\n$/, '')));
  return { type, headers, children, body };
}

const html: HtmlTools = {
  sanitizeCompose: (h) => h.replace(/<script[\s\S]*?<\/script>/gi, ''),
  toText: (h) => h.replace(/<[^>]+>/g, ''),
};
const me: Identity = {
  fromName: 'Ann',
  fromEmail: 'ann@example.test',
  replyTo: null,
  signature: '<b>Ann</b>',
  plaintextEmail: false,
};
const base = { accountId: 'a', to: ['Bob <bob@example.test>'] };

async function raw(body: object, identity = me, opts = {}) {
  const built = buildMessage(validateSendInput({ ...base, ...body }), identity, html, [], opts);
  return { built, text: (await renderRaw(built.mail)).toString('utf8') };
}

describe('buildMessage', () => {
  it('keeps Bcc in the raw copy and puts every recipient in the envelope', async () => {
    const { built, text } = await raw({ cc: ['c@example.test'], bcc: ['Hidden <h@example.test>'] });
    expect(text).toMatch(/^Bcc: Hidden <h@example\.test>$/m);
    expect(built.envelope).toEqual({
      from: 'ann@example.test',
      to: ['bob@example.test', 'c@example.test', 'h@example.test'],
    });
  });

  it('renders with CRLF line ends only', async () => {
    const { text } = await raw({ body: 'one\ntwo' });
    expect(text).toContain('\r\n');
    expect(/[^\r]\n/.test(text)).toBe(false);
  });

  it('uses a <32 hex@from domain> Message-ID, or the fixed one, and a fixed Date', async () => {
    const { built } = await raw({});
    expect(built.messageId).toMatch(/^<[0-9a-f]{32}@example\.test>$/);
    const date = new Date('2026-01-02T03:04:05Z');
    const fixed = await raw({}, me, { messageId: '<fixed@example.test>', date });
    expect(fixed.text).toMatch(/^Message-ID: <fixed@example\.test>$/m);
    expect(fixed.text).toMatch(/^Date: Fri, 02 Jan 2026 03:04:05 \+0000$/m);
    expect(() => buildMessage(validateSendInput(base), me, html, [], { messageId: 'nope' })).toThrow(
      TypeError,
    );
  });

  it('adds the signature after "-- " in text and in its own block in HTML, then the quote', () => {
    const { mail } = buildMessage(
      validateSendInput({
        ...base,
        body: 'Hi',
        quotedBody: '\n> old',
        quotedBodyHtml: '<blockquote>old</blockquote>',
      }),
      me,
      html,
    );
    expect(mail.text).toBe('Hi\n\n-- \nAnn\n> old');
    expect(mail.html).toContain('<div style="margin-top:16px;color:#555;font-size:13px"><b>Ann</b></div>');
    expect(String(mail.html).endsWith('<blockquote>old</blockquote>')).toBe(true);
  });

  it('falls back to the plain quote when quotedBodyHtml is empty', () => {
    const { mail } = buildMessage(
      validateSendInput({ ...base, body: 'Hi', quotedBody: 'old words', quotedBodyHtml: '' }),
      me,
      html,
    );
    expect(String(mail.html)).toContain('old words');
  });

  it('marks the draft signature block, empty when the signature is off', () => {
    const { mail } = buildMessage(validateSendInput(base), { ...me, signature: null }, html, [], {
      draft: true,
    });
    expect(mail.html).toContain(
      '<div data-mailflow-signature="1" style="margin-top:16px;color:#555;font-size:13px"></div>',
    );
  });

  it('sends text only with plaintextEmail', () => {
    const { mail } = buildMessage(validateSendInput(base), { ...me, plaintextEmail: true }, html);
    expect(mail.html).toBeUndefined();
  });

  it('wraps body and signature in the compose font, not the quote', () => {
    const { mail } = buildMessage(
      validateSendInput({
        ...base,
        body: 'x',
        composeFont: { family: '"Segoe UI", Arial', size: '13px' },
        quotedBodyHtml: '<q>',
      }),
      me,
      html,
    );
    expect(mail.html).toMatch(/^<div style="font-family:'Segoe UI', Arial;font-size:13px">.*<\/div><q>$/);
  });

  it('puts the default text colour in the same style, and refuses one that is not #rrggbb', () => {
    const { mail } = buildMessage(
      validateSendInput({ ...base, body: 'x', composeFont: { size: '13px', color: '#1A73E8' } }),
      me,
      html,
    );
    expect(mail.html).toMatch(/^<div style="font-size:13px;color:#1a73e8">/);
    expect(() =>
      validateSendInput({ ...base, body: 'x', composeFont: { color: 'red;background:url(x)' } }),
    ).toThrow(/composeFont/);
  });

  it('sanitizes HTML bodies', () => {
    const { mail } = buildMessage(
      validateSendInput({ ...base, body: '<p>a</p><script>x</script>', bodyIsHtml: true }),
      me,
      html,
    );
    expect(mail.html).not.toContain('<script>');
    expect(mail.text).toContain('a');
  });

  it('turns data: images into inline cid parts, before the uploads', () => {
    const { mail } = buildMessage(
      validateSendInput({
        ...base,
        body: '<img src="data:image/png;base64,iVBORw0KGgo=">',
        bodyIsHtml: true,
        attachments: [
          { filename: 'f.txt', content: Buffer.from('hi').toString('base64'), contentType: 'text/plain' },
        ],
      }),
      me,
      html,
    );
    const atts = mail.attachments ?? [];
    expect(atts).toHaveLength(2);
    expect(atts[0]).toMatchObject({ contentType: 'image/png', contentDisposition: 'inline' });
    expect(mail.html).toContain(`src="cid:${atts[0]?.cid}"`);
    expect(atts[1]).toMatchObject({ filename: 'f.txt' });
  });

  it('sends one part for an image named in the body, the signature and the quote', () => {
    const img = '<img src="data:image/png;base64,iVBORw0KGgo=">';
    const other = '<img src="data:image/gif;base64,R0lGODlh">';
    const { mail } = buildMessage(
      validateSendInput({
        ...base,
        body: `${img}${img}${other}`,
        bodyIsHtml: true,
        quotedBodyHtml: `<blockquote>${img}</blockquote>`,
      }),
      { ...me, signature: `<p>Ann</p>${img}` },
      html,
    );
    const atts = mail.attachments ?? [];
    expect(atts).toHaveLength(2);
    expect(String(mail.html).match(new RegExp(`cid:${atts[0]?.cid}`, 'g'))).toHaveLength(4);
    expect(String(mail.html).match(new RegExp(`cid:${atts[1]?.cid}`, 'g'))).toHaveLength(1);
  });

  it('runs the quote through the compose sanitizer, like the body', () => {
    const { mail } = buildMessage(
      validateSendInput({
        ...base,
        body: 'Hi',
        quotedBodyHtml: '<blockquote>old<script>x</script></blockquote>',
      }),
      me,
      html,
    );
    expect(String(mail.html)).toContain('<blockquote>old</blockquote>');
    expect(String(mail.html)).not.toContain('<script>');
  });

  it('sets priority, the read receipt header and threading headers', async () => {
    const { text } = await raw({ priority: 'high', readReceipt: true, inReplyTo: '<p@x>\r\nBcc: evil@x' });
    expect(text).toMatch(/^X-Priority: 1/m);
    expect(text).toMatch(/^Disposition-Notification-To: <ann@example\.test>$/m);
    // CR and LF are stripped: the injected Bcc stays inside the header value.
    expect(text).toMatch(/^In-Reply-To: <p@x>Bcc: evil@x>?$/m);
    expect(text).toMatch(/^References: <p@x>/m);
    expect(text).not.toMatch(/^Bcc:/m);
  });

  it('sends a forward as multipart/mixed: the quote and its inline images in related with their original Content-ID, the files beside', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const pdf = Buffer.from('%PDF-1.4\n%forward\n');
    const quote =
      '<div>---------- Message transféré ----------</div>' +
      '<div><img src="cid:logo.png@01DB0001" alt="logo"><img src="cid:GONE@01DB0001"></div>';
    const built = buildMessage(
      validateSendInput({ ...base, body: '<p>Voir ci-dessous</p>', bodyIsHtml: true, quotedBodyHtml: quote }),
      { ...me, signature: null },
      html,
      [
        {
          filename: 'logo.png',
          content: png,
          contentType: 'image/png',
          contentDisposition: 'inline',
          cid: 'logo.png@01DB0001',
        },
        { filename: 'facture.pdf', content: pdf, contentType: 'application/pdf' },
      ],
    );
    // A cid no part carries is not left as a broken image.
    expect(String(built.mail.html)).toContain('src="cid:logo.png@01DB0001"');
    expect(String(built.mail.html)).not.toContain('GONE@01DB0001');

    const tree = mimeTree((await renderRaw(built.mail)).toString('utf8'));
    expect(tree.type).toBe('multipart/mixed');
    // nodemailer's layout: the text and the HTML as alternatives, the HTML in related with its images.
    expect(tree.children.map((c) => c.type)).toEqual(['multipart/alternative', 'application/pdf']);
    const [alternative, file] = tree.children as [Node, Node];
    expect(file.headers).toMatch(/^Content-Disposition: attachment; filename=facture\.pdf$/m);
    expect(file.headers).not.toMatch(/^Content-ID:/im);
    expect(alternative.children.map((c) => c.type)).toEqual(['text/plain', 'multipart/related']);
    const related = alternative.children[1] as Node;
    expect(related.children.map((c) => c.type)).toEqual(['text/html', 'image/png']);
    const image = related.children[1] as Node;
    expect(image.headers).toMatch(/^Content-ID: <logo\.png@01DB0001>$/m);
    expect(image.headers).toMatch(/^Content-Disposition: inline; filename=logo\.png$/m);
    expect(Buffer.from(image.body.replace(/\s+/g, ''), 'base64').equals(png)).toBe(true);
  });

  it('leaves out an inline part of the caller that the HTML does not show, and all of them in plain text', async () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const part = {
      filename: 'a.png',
      content: png,
      contentType: 'image/png',
      contentDisposition: 'inline' as const,
      cid: 'a@x',
    };
    const unseen = buildMessage(validateSendInput({ ...base, quotedBodyHtml: '<p>no image</p>' }), me, html, [
      part,
    ]);
    expect(unseen.mail.attachments ?? []).toEqual([]);
    const shown = buildMessage(
      validateSendInput({ ...base, quotedBodyHtml: '<img src="cid:A@X">' }),
      me,
      html,
      [part],
    );
    expect(shown.mail.attachments).toHaveLength(1);
    const plain = buildMessage(
      validateSendInput({ ...base, quotedBodyHtml: '<img src="cid:a@x">' }),
      { ...me, plaintextEmail: true },
      html,
      [part],
    );
    expect(plain.mail.attachments ?? []).toEqual([]);
  });

  it('attaches a forwarded message as message/rfc822 named after its subject', async () => {
    const fwd = forwardedMessageAttachment(
      `${'s'.repeat(100)}\r\n`,
      Buffer.from('Subject: s\r\n\r\nbody\r\n'),
    );
    expect(fwd.filename).toBe(`${'s'.repeat(80)}.eml`);
    const built = buildMessage(validateSendInput(base), me, html, [fwd]);
    const text = (await renderRaw(built.mail)).toString('utf8');
    expect(text).toMatch(/Content-Type: message\/rfc822/);
    expect(text).toMatch(/Content-Disposition: attachment/);
  });
});
