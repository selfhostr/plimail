import { headerEnd, readHeaders } from './headers.ts';

export interface Leaf {
  /** IMAP-style part number: "1", "2.1", ... */
  partId: string;
  contentType: string;
  contentId: string | null;
  /** Content-Disposition value, lowercase, null when absent. */
  disposition: string | null;
  /** Content-Transfer-Encoding, lowercase, null when absent. */
  cte: string | null;
  /** The charset parameter, lowercase, null when absent. */
  charset: string | null;
  /** The part's header block as received (for a single-part message, the message's headers). */
  head: Uint8Array;
  /** The part's body as received, still transfer-encoded. */
  body: Uint8Array;
}

export interface Structure {
  leaves: Leaf[];
  /** What the walk had to guess or give up on. */
  warnings: string[];
}

const dec = new TextDecoder('latin1');
const MAX_DEPTH = 50;

export function paramBoundary(contentType: string): string | null {
  const m = /boundary\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(contentType);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function paramCharset(contentType: string): string | null {
  const m = /;\s*charset\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(contentType);
  return m ? (m[1] ?? m[2] ?? '').trim().toLowerCase() || null : null;
}

export function bodyOf(raw: Uint8Array): Uint8Array {
  return raw.subarray(headerEnd(raw).body);
}

// A delimiter is a whole line: "--" boundary, then "--" for the closing one, then only whitespace
// (RFC 2046 5.1.1). A line that merely starts with it, such as a nested part's "--b-inner" under
// "--b", is content.
function delimiterAt(
  text: string,
  lineStart: number,
  lineEnd: number,
  delim: string,
): 'open' | 'close' | null {
  if (!text.startsWith(delim, lineStart)) return null;
  let i = lineStart + delim.length;
  const close = text.startsWith('--', i);
  if (close) i += 2;
  for (; i < lineEnd; i++) {
    const c = text.charCodeAt(i);
    if (c !== 0x20 && c !== 0x09 && c !== 0x0d) return null;
  }
  return close ? 'close' : 'open';
}

interface Split {
  parts: Uint8Array[];
  closed: boolean;
  /** The epilogue, after the closing delimiter, holds more than blank lines. */
  textAfterClose: boolean;
}

function hasTextFrom(text: string, i: number): boolean {
  for (; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c !== 0x20 && c !== 0x09 && c !== 0x0d && c !== 0x0a) return true;
  }
  return false;
}

export function splitMultipart(body: Uint8Array, boundary: string): Split {
  const text = dec.decode(body); // latin1 keeps byte offsets
  const delim = `--${boundary}`;
  const parts: Uint8Array[] = [];
  let start = -1;
  let lineStart = 0;
  while (lineStart <= text.length) {
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl === -1 ? text.length : nl;
    const kind = delimiterAt(text, lineStart, lineEnd, delim);
    if (kind) {
      if (start !== -1) {
        // the line break before a delimiter belongs to the delimiter
        let end = Math.max(start, lineStart - 1);
        if (end > start && text[end - 1] === '\r') end--;
        parts.push(body.subarray(start, end));
      }
      // The epilogue is skipped, by postal-mime as by every parser. It is blank in sane mail; text
      // there is usually parts of a nested multipart that reused this boundary and closed it early.
      if (kind === 'close')
        return { parts, closed: true, textAfterClose: nl !== -1 && hasTextFrom(text, nl + 1) };
      start = nl === -1 ? text.length : nl + 1;
    }
    if (nl === -1) break;
    lineStart = nl + 1;
  }
  // never closed: the last part runs to the end
  if (start !== -1) parts.push(body.subarray(start));
  return { parts, closed: false, textAfterClose: false };
}

/**
 * Leaf parts in document order with IMAP part numbers. A message/rfc822 part is a leaf, followed by the
 * leaves of the message it carries (numbered under it, as IMAP does) unless that message is encoded.
 */
export function walkStructure(raw: Uint8Array): Structure {
  const leaves: Leaf[] = [];
  const warnings: string[] = [];
  const visit = (part: Uint8Array, id: string, depth: number) => {
    const h = readHeaders(part);
    const ct = (h.get('content-type') ?? 'text/plain').trim();
    const type = (ct.split(';')[0] ?? '').trim().toLowerCase();
    const boundary = type.startsWith('multipart/') ? paramBoundary(ct) : null;
    if (boundary && depth >= MAX_DEPTH) {
      warnings.push(
        `part ${id || '1'}: MIME nesting deeper than ${MAX_DEPTH} levels; the parts below are not numbered`,
      );
    } else if (boundary) {
      const { parts, closed, textAfterClose } = splitMultipart(bodyOf(part), boundary);
      if (parts.length === 0)
        warnings.push(`part ${id || '1'}: ${type} has no part delimited by its boundary`);
      else if (!closed) warnings.push(`part ${id || '1'}: ${type} is missing its closing boundary`);
      if (textAfterClose)
        warnings.push(`part ${id || '1'}: ${type} has text after its closing boundary; it is not shown`);
      parts.forEach((child, i) => {
        visit(child, id ? `${id}.${i + 1}` : `${i + 1}`, depth + 1);
      });
      return;
    }
    const cid = h.get('content-id')?.trim().replace(/^<|>$/g, '') || null;
    const disposition = h.get('content-disposition')?.split(';')[0]?.trim().toLowerCase() || null;
    const cte = h.get('content-transfer-encoding')?.trim().toLowerCase() || null;
    const partId = id || '1';
    leaves.push({
      partId,
      contentType: type,
      contentId: cid,
      disposition,
      cte,
      charset: paramCharset(ct),
      head: part.subarray(0, headerEnd(part).head),
      body: bodyOf(part),
    });
    if (type === 'message/rfc822' && cte !== 'base64' && cte !== 'quoted-printable' && depth < MAX_DEPTH) {
      const inner = bodyOf(part);
      const innerCt = (readHeaders(inner).get('content-type') ?? '').trim().toLowerCase();
      // A multipart message's parts are N.1, N.2, ...; a single-part message's body is N.1.
      visit(inner, innerCt.startsWith('multipart/') ? partId : `${partId}.1`, depth + 1);
    }
  };
  visit(raw, '', 0);
  return { leaves, warnings };
}

export function walkLeaves(raw: Uint8Array): Leaf[] {
  return walkStructure(raw).leaves;
}
