import { describe, expect, it, vi } from 'vitest';
import { INLINE_MAX_BYTES } from './files.ts';
import { hasInlineImage, resolveInlineImages } from './pasteInline.ts';

const origin = 'https://mail.example.test';
const png = (size = 10, init: ResponseInit = {}) =>
  new Response(new Uint8Array(size), {
    status: 200,
    headers: { 'Content-Type': 'image/png' },
    ...init,
  });
const deps = (answer: () => Promise<Response>, room = () => 10_000_000) => ({
  origin,
  fetchImage: vi.fn(answer),
  room,
  readDataUrl: async () => 'data:image/png;base64,AAAA',
});
const html = (src: string) => `<p>a</p><img src="${src}">`;

describe('pictures pasted from the reading frame', () => {
  it('are recognised from the address alone', () => {
    expect(hasInlineImage(html('/api/mail/inline/ab12?s=x'))).toBe(true);
    expect(hasInlineImage(html('https://x.test/a.png'))).toBe(false);
  });

  it('are fetched, relative or absolute, and written in as data pictures', async () => {
    const d = deps(async () => png());
    const out = await resolveInlineImages(
      html('/api/mail/inline/ab12?s=x') + html(`${origin}/api/mail/inline/cd34?s=y`),
      d,
    );
    expect(d.fetchImage).toHaveBeenCalledTimes(2);
    expect(out.html.match(/src="data:image\/png;base64,AAAA"/g)).toHaveLength(2);
    expect(out.html).not.toContain('/api/mail/inline');
    expect(out.failed).toBe(0);
  });

  it('are dropped and counted when the fetch fails or the answer is not a picture', async () => {
    for (const answer of [
      async () => {
        throw new TypeError('offline');
      },
      async () => new Response('no', { status: 401, headers: { 'Content-Type': 'image/png' } }),
      async () => new Response(null, { status: 404 }),
      async () => new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
      async () => png(0),
    ]) {
      const out = await resolveInlineImages(html('/api/mail/inline/ab12?s=x'), deps(answer));
      expect(out.failed).toBe(1);
      expect(out.html).toBe('<p>a</p>');
      expect(out.attach).toEqual([]);
    }
  });

  it('are attached, not written in, when too large for the text or for the room left', async () => {
    const big = await resolveInlineImages(
      html('/api/mail/inline/ab12?s=x'),
      deps(async () => png(INLINE_MAX_BYTES + 1)),
    );
    expect(big.attach).toHaveLength(1);
    expect(big.html).toBe('<p>a</p>');
    const full = await resolveInlineImages(
      html('/api/mail/inline/ab12?s=x'),
      deps(
        async () => png(100),
        () => 50,
      ),
    );
    expect(full.attach).toHaveLength(1);
    const odd = await resolveInlineImages(
      html('/api/mail/inline/ab12?s=x'),
      deps(async () => new Response(new Uint8Array(3), { headers: { 'Content-Type': 'image/tiff' } })),
    );
    expect(odd.attach).toHaveLength(1);
  });

  it('leave other pictures alone, and never fetch from another origin', async () => {
    const d = deps(async () => png());
    const src = 'https://evil.test/api/mail/inline/ab12?s=x';
    const out = await resolveInlineImages(html(src) + html('data:image/png;base64,BBBB'), d);
    expect(d.fetchImage).not.toHaveBeenCalled();
    expect(out.html).toContain(src);
    expect(out.html).toContain('BBBB');
  });

  it('stop at once when the window closes', async () => {
    const c = new AbortController();
    const d = {
      ...deps(async () => {
        c.abort();
        throw new TypeError('aborted');
      }),
      signal: c.signal,
    };
    await expect(resolveInlineImages(html('/api/mail/inline/ab12'), d)).rejects.toThrow();
  });
});
