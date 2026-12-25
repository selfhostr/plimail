// Files added to a message: read into base64 with progress, cancellable while they are read. "Uploading" a file is
// reading it here; it reaches the server with the next save (uploads.ts) or send.

/** 25 MB over every file of a message (spec, "The send input"). */
export const TOTAL_MAX_BYTES = 25 * 1024 * 1024;
/** A pasted image above this size is attached instead of being put in the text. */
export const INLINE_MAX_BYTES = 2 * 1024 * 1024;
export const INLINE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

export class ReadCancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'ReadCancelled';
  }
}

/** The data URL of a file, read with `onProgress(0..1)`; rejects with `ReadCancelled` once `signal` aborts. */
export function readDataUrl(
  file: Blob,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ReadCancelled());
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal?.addEventListener('abort', abort, { once: true });
    reader.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    reader.onload = () => {
      signal?.removeEventListener('abort', abort);
      onProgress(1);
      resolve(String(reader.result));
    };
    reader.onabort = () => reject(new ReadCancelled());
    reader.onerror = () => {
      signal?.removeEventListener('abort', abort);
      reject(reader.error ?? new Error('read failed'));
    };
    reader.readAsDataURL(file);
  });
}

export function base64Of(dataUrl: string): string {
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

/** Decoded bytes of base64 text, as the server counts them (`ceil(len * 0.75)`). */
export function decodedSize(base64: string): number {
  return Math.ceil(base64.length * 0.75);
}

/** A `data:` image in the editor's HTML: where its address starts and ends, its type, and where its base64 starts. */
export type InlineImage = { from: number; to: number; type: string; content: number };

/** The `data:` images of the editor's HTML, found without copying them: they are megabytes long. */
export function inlineImagesOf(html: string): InlineImage[] {
  const out: InlineImage[] = [];
  const open = 'src="data:';
  for (let at = html.indexOf(open); at >= 0; at = html.indexOf(open, at + 1)) {
    const from = at + 'src="'.length;
    const head = /^data:([^;"]+);base64,/.exec(html.slice(from, from + 200));
    if (!head) continue;
    const content = from + head[0].length;
    const to = html.indexOf('"', content);
    if (to > content) out.push({ from, to, type: head[1] ?? '', content });
  }
  return out;
}

/**
 * Those of `inlineImagesOf` that an `<img>` really shows. The text of a mail may hold the same letters, typed or pasted
 * as code: the HTML alone cannot tell them apart, its document can.
 */
export function shownImagesOf(html: string): InlineImage[] {
  const found = inlineImagesOf(html);
  if (found.length === 0) return found;
  const box = document.implementation.createHTMLDocument().createElement('div');
  box.innerHTML = html;
  const shown = new Set(Array.from(box.querySelectorAll('img'), (img) => img.getAttribute('src')));
  return found.filter((i) => shown.has(html.slice(i.from, i.to)));
}

/** Bytes of the `data:` images written in the editor's HTML: they travel with the message too. */
export function inlineImageBytes(html: string): number {
  return inlineImagesOf(html).reduce((n, i) => n + Math.ceil((i.to - i.content) * 0.75), 0);
}

/** What is left under the limit, given what the message already carries. */
export function roomLeft(usedBytes: number): number {
  return Math.max(0, TOTAL_MAX_BYTES - usedBytes);
}

/** A file name the server takes: at most 200 characters, no `/`, `\` nor control characters. */
export function safeFilename(name: string, fallback = 'fichier'): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed.
  const clean = name.replace(/[/\\\u0000-\u001f\u007f]/g, '_').trim();
  if (!clean) return fallback;
  if (clean.length <= 200) return clean;
  const dot = clean.lastIndexOf('.');
  const ext = dot > 0 && clean.length - dot <= 10 ? clean.slice(dot) : '';
  return clean.slice(0, 200 - ext.length) + ext;
}

/** The name of a pasted image, which has none of its own (`image.png` for every paste). */
export function pastedName(type: string, at: Date): string {
  const ext = type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png';
  const p = (n: number) => String(n).padStart(2, '0');
  return `image-${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}.${ext}`;
}
