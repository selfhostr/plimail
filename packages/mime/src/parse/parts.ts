import { headerBlock, readHeaders } from './headers.ts';

export interface Leaf {
  /** IMAP-style part number: "1", "2.1", ... */
  partId: string;
  contentType: string;
  contentId: string | null;
}

const dec = new TextDecoder('latin1');

function paramBoundary(contentType: string): string | null {
  const m = /boundary\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(contentType);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function bodyOf(raw: Uint8Array): Uint8Array {
  const head = headerBlock(raw);
  let i = head.length;
  // skip the blank line that ends the header block
  if (raw[i] === 0x0d) i++;
  if (raw[i] === 0x0a) i++;
  if (raw[i] === 0x0d) i++;
  if (raw[i] === 0x0a) i++;
  return raw.subarray(Math.min(i, raw.length));
}

function splitMultipart(body: Uint8Array, boundary: string): Uint8Array[] {
  const text = dec.decode(body); // latin1 keeps byte offsets
  const delim = `--${boundary}`;
  const parts: Uint8Array[] = [];
  let pos = text.indexOf(delim);
  while (pos !== -1) {
    const after = pos + delim.length;
    if (text.startsWith('--', after)) break;
    const lineEnd = text.indexOf('\n', after);
    if (lineEnd === -1) break;
    const next = text.indexOf(`\n${delim}`, lineEnd);
    const end = next === -1 ? text.length : next;
    const stop = end > lineEnd + 1 && text[end - 1] === '\r' ? end - 1 : end;
    parts.push(body.subarray(lineEnd + 1, Math.max(lineEnd + 1, stop)));
    pos = next === -1 ? -1 : next + 1;
  }
  return parts;
}

/** Leaf parts in document order with IMAP part numbers. message/rfc822 is a leaf. */
export function walkLeaves(raw: Uint8Array): Leaf[] {
  const out: Leaf[] = [];
  const visit = (part: Uint8Array, id: string, depth: number) => {
    const h = readHeaders(part);
    const ct = (h.get('content-type') ?? 'text/plain').trim();
    const type = (ct.split(';')[0] ?? '').trim().toLowerCase();
    const boundary = type.startsWith('multipart/') ? paramBoundary(ct) : null;
    if (boundary && depth < 50) {
      splitMultipart(bodyOf(part), boundary).forEach((child, i) => {
        visit(child, id ? `${id}.${i + 1}` : `${i + 1}`, depth + 1);
      });
      return;
    }
    const cid = h.get('content-id')?.trim().replace(/^<|>$/g, '') || null;
    out.push({ partId: id || '1', contentType: type, contentId: cid });
  };
  visit(raw, '', 0);
  return out;
}
