import { describe, expect, it, vi } from 'vitest';
import {
  insertWidth,
  isUploadedImage,
  SignatureImageError,
  uploadedImages,
  uploadSignatureImage,
} from './images.ts';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('signature images', () => {
  it('posts the raw file with its type and the CSRF header', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ id: ID, url: `/api/signature-images/${ID}`, width: 400, height: 100 }),
          {
            status: 201,
          },
        ),
    );
    const file = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' });
    const out = await uploadSignatureImage(file, fetchImpl as unknown as typeof fetch);
    expect(out).toEqual({ src: `/api/signature-images/${ID}`, width: 400, height: 100 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/signature-images');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(file);
    expect(init.headers).toMatchObject({ 'Content-Type': 'image/png', 'X-Requested-With': 'Plimail' });
  });

  it('refuses an SVG or an oversized file before sending, and maps server refusals to French', async () => {
    const fetchImpl = vi.fn();
    const svg = new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' });
    await expect(uploadSignatureImage(svg, fetchImpl)).rejects.toThrow(/PNG, JPEG, GIF ou WebP/);
    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'b.png', { type: 'image/png' });
    await expect(uploadSignatureImage(big, fetchImpl)).rejects.toThrow(/trop lourde/);
    expect(fetchImpl).not.toHaveBeenCalled();
    const quota = vi.fn(async () => new Response('{"error":"x"}', { status: 409 }));
    const png = new File([new Uint8Array(4)], 'c.png', { type: 'image/png' });
    await expect(uploadSignatureImage(png, quota as unknown as typeof fetch)).rejects.toBeInstanceOf(
      SignatureImageError,
    );
    await expect(uploadSignatureImage(png, quota as unknown as typeof fetch)).rejects.toThrow(/limite de 50/);
  });

  it('never trusts an answer that is not one of its own image paths', async () => {
    const evil = vi.fn(
      async () => new Response(JSON.stringify({ url: 'https://evil.test/x.png' }), { status: 201 }),
    );
    const png = new File([new Uint8Array(4)], 'c.png', { type: 'image/png' });
    await expect(uploadSignatureImage(png, evil as unknown as typeof fetch)).rejects.toThrow(
      SignatureImageError,
    );
  });

  it('caps the inserted width and reads the uploaded images of a signature', () => {
    expect(insertWidth(640)).toBe(300);
    expect(insertWidth(120)).toBe(120);
    expect(insertWidth(0)).toBeUndefined();
    expect(isUploadedImage(`/api/signature-images/${ID}`)).toBe(true);
    expect(isUploadedImage(`/api/signature-images/${ID}/../x`)).toBe(false);
    expect(
      uploadedImages(
        `<p><img src="/api/signature-images/${ID}" alt="logo"><img src="https://x.test/a.png"><img src="data:image/png;base64,AA"></p>`,
      ),
    ).toEqual([{ src: `/api/signature-images/${ID}`, alt: 'logo' }]);
  });
});
