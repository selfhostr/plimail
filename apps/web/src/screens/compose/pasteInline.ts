// A selection copied from the reading frame carries its pictures as `/api/mail/inline/<hash>?s=<signature>`
// addresses of this session (app/bodyRequest.ts). In a message that leaves they would be broken images, so each
// one is fetched here (cookie, signed URL) and written into the text as the `data:` picture the composer takes
// for a pasted image, under the same limits. A picture that cannot be fetched is dropped and reported; one
// too large for the text or of a type it cannot hold is handed back to be attached, as a pasted file is.
import { INLINE_IMAGE_PATH } from '../../app/bodyRequest.ts';
import { INLINE_MAX_BYTES, INLINE_TYPES } from './files.ts';

/** Whether this HTML names a picture of the reading side at all (a cheap test before any parsing). */
export function hasInlineImage(html: string): boolean {
  return INLINE_IMAGE_PATH.test(html);
}

function isOwnInline(src: string, origin: string): boolean {
  try {
    const url = new URL(src, origin);
    return url.origin === origin && INLINE_IMAGE_PATH.test(url.pathname);
  } catch {
    return false;
  }
}

export type InlineResolution = {
  /** The pasted HTML, its own pictures now `data:` images (or gone). Still to be cleaned by `cleanPastedHtml`. */
  html: string;
  /** Pictures too large or of a kind the text cannot hold: they go to the attachments. */
  attach: Blob[];
  /** One entry per picture that could not be fetched or read: it is not in the HTML. */
  failed: number;
};

export type InlineDeps = {
  fetchImage: (src: string, signal?: AbortSignal) => Promise<Response>;
  /** Bytes the message can still take; asked again for each picture. */
  room: () => number;
  readDataUrl: (blob: Blob) => Promise<string>;
  origin: string;
  signal?: AbortSignal;
};

export async function resolveInlineImages(html: string, deps: InlineDeps): Promise<InlineResolution> {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const attach: Blob[] = [];
  let failed = 0;
  for (const img of [...doc.body.querySelectorAll('img[src]')]) {
    const src = img.getAttribute('src') ?? '';
    if (!isOwnInline(src, deps.origin)) continue;
    try {
      const res = await deps.fetchImage(src, deps.signal);
      // Only a full answer that is a picture: a refusal or an error page is never written into a message.
      const type = (res.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
      if (res.status !== 200 || !type.startsWith('image/')) throw new Error('refused');
      const typed = new Blob([await res.arrayBuffer()], { type });
      if (typed.size === 0) throw new Error('empty');
      if (!INLINE_TYPES.includes(type) || typed.size > INLINE_MAX_BYTES || typed.size > deps.room()) {
        attach.push(typed);
        img.remove();
        continue;
      }
      img.setAttribute('src', await deps.readDataUrl(typed));
    } catch {
      if (deps.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      failed++;
      img.remove();
    }
  }
  return { html: doc.body.innerHTML, attach, failed };
}
