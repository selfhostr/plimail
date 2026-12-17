// The chat photo before it is sent: the square the server will keep, cut from the middle of the picture at a
// zoom the user chose. The server resizes anyway; cutting here is what makes the preview honest.
import { CHAT_PHOTO_MAX_BYTES } from '@plimail/contract';

export const PHOTO_TYPES = ['image/jpeg', 'image/png'] as const;
export const PHOTO_ZOOM_MAX = 3;
/** Side of the square sent, in pixels (the server keeps 256; twice that leaves it room to resize well). */
const SENT_SIDE = 512;
const DECODE_TIMEOUT_MS = 2500;

/** What is wrong with a file chosen as a photo, or null. */
export function photoProblem(file: Pick<File, 'type' | 'size'>): 'type' | 'too_large' | null {
  if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return 'type';
  if (file.size > CHAT_PHOTO_MAX_BYTES) return 'too_large';
  return null;
}

/** The square cut from the middle of a `width` x `height` picture at `zoom` (1: the largest square). */
export function cropRect(width: number, height: number, zoom: number) {
  const side = Math.min(width, height) / Math.min(Math.max(zoom, 1), PHOTO_ZOOM_MAX);
  return { sx: (width - side) / 2, sy: (height - side) / 2, side };
}

/** Reads the picture; a picture the browser does not decode in a few seconds counts as unreadable. */
function load(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const timer = setTimeout(() => reject(new Error('timeout')), DECODE_TIMEOUT_MS);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error('unreadable'));
    };
    img.src = src;
  });
}

/**
 * The picture cut to a square JPEG. Where the browser cannot (no canvas) the file goes as it is: the server
 * resizes it and keeps the middle too.
 */
export async function cropSquare(file: File, zoom: number): Promise<Blob> {
  if (typeof URL.createObjectURL !== 'function') return file;
  const canvas = document.createElement('canvas');
  canvas.width = SENT_SIDE;
  canvas.height = SENT_SIDE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = await load(url);
    const { sx, sy, side } = cropRect(img.naturalWidth, img.naturalHeight, zoom);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, SENT_SIDE, SENT_SIDE);
    ctx.drawImage(img, sx, sy, side, side, 0, 0, SENT_SIDE, SENT_SIDE);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
    return blob ?? file;
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}
