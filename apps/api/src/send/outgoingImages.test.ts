// Images of an outgoing message: nothing may load from Plimail (remoteOnly, after the sanitizer), the
// user's signature images are inlined within a budget, and one image is one part however often it is named.
import { buildMessage } from '@plimail/smtp';
import { describe, expect, it, vi } from 'vitest';
import { htmlTools, sanitizeOutgoing } from './html.ts';
import { inlineComposeImages, MAX_INLINED_CHARS, resolveIdentity, type SendServices } from './sending.ts';
import type { SendStore } from './store.ts';

const MINE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SMALL = '33333333-3333-4333-8333-333333333333';
const BIG = Buffer.alloc(1024 * 1024, 7);
const rows = [
  { userId: 'me', id: MINE, contentType: 'image/png', data: BIG, width: 1, height: 1 },
  { userId: 'other', id: OTHER, contentType: 'image/png', data: Buffer.from('SECRET'), width: 1, height: 1 },
  {
    userId: 'me',
    id: SMALL,
    contentType: 'image/gif',
    data: Buffer.from('GIF89a-logo'),
    width: 1,
    height: 1,
  },
];
const signatureImages = vi.fn(async (userId: string, ids: string[]) =>
  rows.filter((r) => r.userId === userId && ids.includes(r.id)),
);
const store = { signatureImages } as unknown as SendStore;
const ident = { fromName: 'a', fromEmail: 'a@x.test', replyTo: null, signature: null, plaintextEmail: false };
const base = {
  accountId: 'a',
  aliasId: undefined,
  to: ['b@x.test'],
  cc: [],
  bcc: [],
  subject: 's',
  bodyIsHtml: true,
  quotedBody: undefined,
  quotedBodyHtml: undefined as string | undefined,
  inReplyTo: undefined,
  references: undefined,
  editedSignature: undefined,
  priority: 'normal' as const,
  readReceipt: false,
  composeFont: undefined,
  attachments: [],
  forwardedAttachments: [],
  forwardedMessages: [],
};
const img = (id: string) => `/api/signature-images/${id}`;

async function send(body: string, quotedBodyHtml?: string, signature: string | null = null) {
  const log = { warn: vi.fn() };
  const ready = await inlineComposeImages(store, 'me', { ...base, body, quotedBodyHtml }, log);
  const built = buildMessage(ready, { ...ident, signature }, htmlTools);
  const parts = (built.mail.attachments ?? []) as Array<{ content: Buffer; cid?: string }>;
  return { html: String(built.mail.html), parts, log };
}

describe('remoteOnly, after the compose sanitizer', () => {
  const crafted: Record<string, string> = {
    quoted: '<img src="/api/mail/messages/x/attachments/1">',
    unquoted: '<img src=/api/mail/messages/x/attachments/1>',
    entity: '<img src="&#47;api/mail/messages/x">',
    gtInAttribute: '<img alt="a>b" src="/api/mail/x">',
    upperCase: '<IMG SRC="/api/mail/x">',
    backslash: '<img src="\\api/mail/x">',
    leadingSpace: '<img src=" \t/api/mail/x">',
    relative: '<img src="image?u=https%3A%2F%2Fx">',
    http: '<img src="http://e.org/a.png">',
    javascript: '<img src="javascript:alert(1)">',
  };
  for (const [name, html] of Object.entries(crafted)) {
    it(`drops a local image: ${name}`, () => {
      const out = sanitizeOutgoing(`<p>x</p>${html}`);
      expect(out).toBe('<p>x</p>');
    });
  }

  it('removes a style that could load something local, keeps a harmless or remote one', () => {
    for (const style of [
      'background:url(/api/mail/x)',
      'background:url("/api/mail/x")',
      "background:url('/api/mail/x')",
      'background:url(&quot;/api/mail/x&quot;)',
      'background:url(&#47;api/mail/x)',
      'background:URL( /api/mail/x )',
      'background:u\\72l(/api/mail/x)',
      'background:\\75rl(/api/mail/x)',
      'background-image:image-set("/api/mail/x" 1x)',
      'background:-webkit-image-set(url(https://e.org/a) 1x)',
      'content:image("/x.png")',
    ]) {
      const out = sanitizeOutgoing(`<div style='${style}'>x</div>`);
      expect(out, style).toBe('<div>x</div>');
    }
    expect(sanitizeOutgoing('<div style="color:red">x</div>')).toBe('<div style="color:red">x</div>');
    expect(sanitizeOutgoing('<div style="background:url(https://e.org/a.png)">x</div>')).toContain(
      'url(https://e.org/a.png)',
    );
  });

  it('drops only the declaration that loads, and keeps an Outlook font named with CSS escapes', () => {
    expect(
      sanitizeOutgoing(
        `<span style="font-family:\\5B8B\\4F53;color:red;background:url(/api/mail/x);font-size:12px">x</span>`,
      ),
    ).toBe('<span style="font-family:\\5B8B\\4F53;color:red;font-size:12px">x</span>');
    expect(sanitizeOutgoing(`<p style="color:#123;background:u\\72l(/api/x)">x</p>`)).toBe(
      '<p style="color:#123">x</p>',
    );
    expect(sanitizeOutgoing(`<p style='background:url("/api/x;y");color:red'>x</p>`)).not.toContain('url(');
  });

  it('wants an absolute https URL without backslash for an image', () => {
    for (const src of [
      'https:\\\\e.org/a.png',
      'https://e.org\\a.png',
      'https:e.org/a.png',
      '//e.org\\a.png',
    ]) {
      expect(sanitizeOutgoing(`<p>x</p><img src="${src}">`), src).toBe('<p>x</p>');
    }
  });

  it('keeps https and data: images, writes a protocol-relative one as https, drops srcset', () => {
    expect(sanitizeOutgoing('<img src="https://e.org/a.png" srcset="/api/x 2x">')).toBe(
      '<img src="https://e.org/a.png" />',
    );
    expect(sanitizeOutgoing('<img src="data:image/png;base64,AAAA">')).toBe(
      '<img src="data:image/png;base64,AAAA" />',
    );
    expect(sanitizeOutgoing('<img src="//e.org/a.png">')).toBe('<img src="https://e.org/a.png" />');
  });
});

describe('inlineComposeImages', () => {
  it('inlines the user’s image in every spelling the sanitizer normalizes, never another user’s', async () => {
    for (const tag of [
      `<img src="${img(SMALL)}">`,
      `<img src=${img(SMALL)}>`,
      `<img alt="a>b" src="${img(SMALL)}">`,
      `<IMG SRC="&#47;api/signature-images/${SMALL}">`,
    ]) {
      const { html, parts } = await send(`<p>x</p>${tag}`);
      expect(parts, tag).toHaveLength(1);
      expect(html).toContain(`cid:${parts[0]?.cid}`);
      expect(html).not.toContain('/api/');
    }
    const other = await send(`<img src="${img(OTHER)}"><img src=${img(OTHER)}>`);
    expect(other.parts).toHaveLength(0);
    expect(other.html).not.toContain('/api/');
    expect(other.log.warn).toHaveBeenCalled();
  });

  it('only takes the bare id: a path past it or a traversal is dropped', async () => {
    const { html, parts } = await send(`<img src="${img(SMALL)}/../../mail/x">`);
    expect(parts).toHaveLength(0);
    expect(html).not.toContain('/api/');
  });

  it('cleans the quote as the body: no local URL in any form', async () => {
    const quote = `<blockquote><img src=/api/mail/x><a href="/api/mail/x">l</a><div style="background:url(/api/x)">q</div><img src="https://e.org/a.png" srcset="/api/x 2x"><img src="${img(SMALL)}"></blockquote>`;
    const { html, parts } = await send('<p>x</p>', quote);
    expect(html).not.toContain('/api/');
    expect(html).toContain('https://e.org/a.png');
    expect(parts).toHaveLength(1);
  });

  it('bounds a body repeating one large image: a budget of inlined bytes, one part', async () => {
    signatureImages.mockClear();
    const body = `<img src="${img(MINE)}">`.repeat(200);
    const { html, parts, log } = await send(body);
    // Looked up once, whatever the number of tags.
    expect(signatureImages).toHaveBeenCalledTimes(1);
    expect(signatureImages.mock.calls[0]?.[1]).toEqual([MINE]);
    expect(parts).toHaveLength(1);
    const refs = html.match(/<img src="cid:/g) ?? [];
    const perImage = Math.ceil(BIG.length / 3) * 4 + 'data:image/png;base64,'.length;
    expect(refs.length).toBe(Math.floor(MAX_INLINED_CHARS / perImage));
    expect(html).not.toContain('/api/');
    expect(log.warn).toHaveBeenCalledWith({ dropped: 200 - refs.length }, expect.any(String));
  });

  it('looks up at most 50 distinct images', async () => {
    signatureImages.mockClear();
    const ids = Array.from(
      { length: 60 },
      (_, i) => `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`,
    );
    await send(ids.map((id) => `<img src="${img(id)}">`).join(''));
    expect(signatureImages.mock.calls[0]?.[1]).toHaveLength(50);
  });

  it('sends one part for the same image in the body and in the signature', async () => {
    const signature = `<p>Ann</p><img src="data:image/gif;base64,${Buffer.from('GIF89a-logo').toString('base64')}">`;
    const { html, parts } = await send(`<p>x</p><img src="${img(SMALL)}">`, undefined, signature);
    expect(parts).toHaveLength(1);
    expect(html.match(new RegExp(`cid:${parts[0]?.cid}`, 'g'))).toHaveLength(2);
  });
});

describe('resolveIdentity: the signature leaves with no Plimail URL', () => {
  const svc = (signature: string) =>
    ({
      store: {
        signatureImages,
        account: async () => ({
          id: 'a',
          name: 'A',
          sender_name: null,
          email_address: 'a@x.test',
          signature,
        }),
        preferences: async () => ({}),
      },
    }) as unknown as SendServices;

  it('inlines a stored signature image and drops every other local reference', async () => {
    const stored = `<p>Ann</p><img src="${img(SMALL)}"><img src="/api/mail/x"><img src="${img(OTHER)}"><p style="background:url(/api/x)">y</p>`;
    const { identity } = await resolveIdentity(svc(stored), 'me', { accountId: 'a' });
    expect(identity.signature).toMatch(/^<p>Ann<\/p><img src="data:image\/gif;base64,/);
    expect(identity.signature).not.toContain('/api/');
  });

  it('bounds an edited signature like a body', async () => {
    const edited = `<img src=${img(MINE)}>`.repeat(100);
    const { identity } = await resolveIdentity(svc(''), 'me', { accountId: 'a', editedSignature: edited });
    expect((identity.signature ?? '').length).toBeLessThanOrEqual(MAX_INLINED_CHARS + 1000);
    expect(identity.signature).not.toContain('/api/');
  });

  it('turns an empty edited signature into none', async () => {
    const { identity } = await resolveIdentity(svc('<p>x</p>'), 'me', {
      accountId: 'a',
      editedSignature: '',
    });
    expect(identity.signature).toBeNull();
  });
});
