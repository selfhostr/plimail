// Signature images (mailSend.uploadSignatureImage): a picture is uploaded once, kept by the server and named
// in the signature by its path, `/api/signature-images/<uuid>`. The server checks the bytes, cuts the
// metadata out and, on send, puts the image in the message as an inline cid: part: no recipient ever loads
// it from Plimail. The path is shown in the app only (same origin, the session cookie, img-src 'self').
import { sg } from './strings.ts';

export const SIGNATURE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
/** As the server's raw body limit; it says the same 413 itself. */
export const MAX_SIGNATURE_IMAGE_BYTES = 5 * 1024 * 1024;
/** An image wider than this goes in at this width (a 2x logo would fill the message otherwise). */
export const MAX_SIGNATURE_IMAGE_WIDTH = 300;

const UPLOADED = /^\/api\/signature-images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type UploadedImage = { src: string; width: number; height: number };

export class SignatureImageError extends Error {
  override name = 'SignatureImageError';
}

/** Whether `src` is one of this server's signature images (the only relative src a signature keeps). */
export function isUploadedImage(src: string | null | undefined): src is string {
  return !!src && UPLOADED.test(src.trim());
}

/** The message for an upload refused with `status` (the server's texts are English; these are the app's). */
export function uploadErrorText(status: number): string {
  if (status === 413) return sg.imageTooLarge;
  if (status === 415) return sg.imageType;
  if (status === 409) return sg.imageQuota;
  if (status === 429) return sg.imageRate;
  if (status === 400) return sg.imageUnreadable;
  return sg.imageError;
}

/** Uploads `file` as is; throws a SignatureImageError whose message is shown to the user. */
export async function uploadSignatureImage(
  file: Blob,
  fetchImpl: typeof fetch = fetch,
): Promise<UploadedImage> {
  if (!(SIGNATURE_IMAGE_TYPES as readonly string[]).includes(file.type))
    throw new SignatureImageError(sg.imageType);
  if (file.size > MAX_SIGNATURE_IMAGE_BYTES) throw new SignatureImageError(sg.imageTooLarge);
  let res: Response;
  try {
    res = await fetchImpl('/api/signature-images', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': file.type, 'X-Requested-With': 'Plimail', Accept: 'application/json' },
      body: file,
    });
  } catch {
    throw new SignatureImageError(sg.imageError);
  }
  if (res.status !== 201) throw new SignatureImageError(uploadErrorText(res.status));
  const out = (await res.json().catch(() => null)) as {
    url?: unknown;
    width?: unknown;
    height?: unknown;
  } | null;
  if (!out || !isUploadedImage(typeof out.url === 'string' ? out.url : null)) {
    throw new SignatureImageError(sg.imageError);
  }
  return { src: out.url as string, width: Number(out.width) || 0, height: Number(out.height) || 0 };
}

/** The width an image goes in at: its own, at most MAX_SIGNATURE_IMAGE_WIDTH; undefined when unknown. */
export function insertWidth(width: number): number | undefined {
  return width > 0 ? Math.min(width, MAX_SIGNATURE_IMAGE_WIDTH) : undefined;
}

/** The uploaded images of a signature, in order, read from an inert document (nothing loads). */
export function uploadedImages(html: string): Array<{ src: string; alt: string }> {
  if (!html.includes('/api/signature-images/')) return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.body.querySelectorAll('img')]
    .map((img) => ({ src: (img.getAttribute('src') ?? '').trim(), alt: img.getAttribute('alt') ?? '' }))
    .filter((img) => isUploadedImage(img.src));
}

/** A `data:` picture of a kind a browser draws as an inert image (never SVG, which can carry script). */
const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i;

/** Whether `src` is a `data:` picture of a raster kind. */
export function isRasterDataUrl(src: string): boolean {
  return DATA_IMAGE.test(src.trim());
}

/**
 * What the preview may draw: this server's uploaded images, and the `data:` and `https:` ones a signature kept
 * from elsewhere (an import, a paste). The server lets all three through and sends them in the message; a
 * preview that showed only the first left the others as a note while they went out. The page's CSP
 * (`img-src 'self' data: https:`) is what bounds them, and no referrer goes with the request.
 */
export function shownImages(html: string): Array<{ src: string; alt: string }> {
  if (!/<img\b/i.test(html)) return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return [...doc.body.querySelectorAll('img')]
    .map((img) => ({ src: (img.getAttribute('src') ?? '').trim(), alt: img.getAttribute('alt') ?? '' }))
    .filter((img) => isShownImage(img.src));
}

/** Whether a preview may draw `src` (trimmed): see `shownImages`. */
export function isShownImage(src: string): boolean {
  return isUploadedImage(src) || DATA_IMAGE.test(src) || /^https:\/\/[^\s]+$/i.test(src);
}

/** The image files of a paste or a drop. */
export function imageFiles(data: DataTransfer | null): File[] {
  return [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/'));
}
