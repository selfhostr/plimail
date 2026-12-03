// INV-13 for body parts: a text part whose charset label is unknown or bogus (`x-unknown`,
// `unknown-8bit`, a typo), or us-ascii, is read as UTF-8 when its bytes are valid UTF-8, else as
// windows-1252.
// postal-mime reads any label it does not know as windows-1252, so the label is rewritten in the
// bytes handed to it, to the charset the part's own bytes call for.
import { ASCII_LABEL, isKnownCharset } from './headers.ts';
import type { Leaf } from './parts.ts';

export type Fallback = 'utf-8' | 'windows-1252';

/** The label says nothing a decoder can use as is: unknown, bogus, or us-ascii. */
export function needsFallback(label: string): boolean {
  const key = label.trim().toLowerCase();
  return ASCII_LABEL.test(key) || !isKnownCharset(key);
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const latin1 = new TextDecoder('latin1');

export function isUtf8(bytes: Uint8Array): boolean {
  try {
    utf8.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

const win1252 = new TextDecoder('windows-1252');

/**
 * Text whose charset label says nothing usable (none, us-ascii, unknown): UTF-8 when the bytes are
 * valid UTF-8, else windows-1252 (INV-13). A UTF-8 sequence cut at the very end, as by a size limit on
 * a download, still counts as UTF-8 and is left out.
 */
export function decodeUndeclared(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return win1252.decode(bytes);
  }
}

/**
 * Whether a charset label means windows-1252 to a browser. WHATWG reads iso-8859-1, latin1 and us-ascii
 * (and their aliases) as windows-1252, as mail clients do: Outlook labels windows-1252 text iso-8859-1, so
 * a 0x92 byte is a right single quote, not the C1 control U+0092.
 */
export function isWindows1252Label(label: string | null | undefined): boolean {
  if (!label) return false;
  try {
    return new TextDecoder(label.trim()).encoding === 'windows-1252';
  } catch {
    return false;
  }
}

// The windows-1252 character of each byte 0x80-0x9F; the five bytes it leaves undefined stay C1 controls.
const C1_AS_WINDOWS_1252 = new Map<string, string>();
for (let b = 0x80; b <= 0x9f; b++) {
  C1_AS_WINDOWS_1252.set(String.fromCharCode(b), win1252.decode(Uint8Array.of(b)));
}
const C1 = /[\u0080-\u009f]/g;

/**
 * Text decoded as true ISO-8859-1 (bytes 0x80-0x9F became C1 controls), read again as windows-1252, as
 * WHATWG decodes it: what a decoder like iconv-lite gives for an `iso-8859-1` part, fixed after the fact.
 */
export function c1ToWindows1252(text: string): string {
  return text.replace(C1, (c) => C1_AS_WINDOWS_1252.get(c) ?? c);
}

/**
 * UTF-8 bytes without an incomplete character at the very end, as left by a download cut at a size limit,
 * so decoding them never ends in U+FFFD. Only a truncated tail is removed: an invalid sequence elsewhere,
 * or a complete one at the end, is kept.
 */
export function trimPartialUtf8(bytes: Uint8Array): Uint8Array {
  const n = bytes.length;
  // a character is at most 4 bytes: look back at most 3 continuation bytes for its lead byte
  for (let i = n - 1; i >= 0 && i >= n - 4; i--) {
    const b = bytes[i] ?? 0;
    if ((b & 0xc0) === 0x80) continue; // continuation byte
    const need = b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 1;
    if (need === 1 || n - i >= need) return bytes;
    return bytes.subarray(0, i);
  }
  return bytes;
}

function hexValue(c: number | undefined): number {
  if (c === undefined) return -1;
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  const lower = c | 0x20;
  return lower >= 0x61 && lower <= 0x66 ? lower - 0x57 : -1;
}

function quotedPrintable(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length);
  let j = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i] ?? 0;
    if (c !== 0x3d) {
      out[j++] = c;
      continue;
    }
    // soft line break: "=" then optional spaces, then (CR)LF
    let k = i + 1;
    while (body[k] === 0x20 || body[k] === 0x09) k++;
    if (body[k] === 0x0d) k++;
    if (body[k] === 0x0a || k >= body.length) {
      i = k;
      continue;
    }
    const hi = hexValue(body[i + 1]);
    const lo = hexValue(body[i + 2]);
    if (hi >= 0 && lo >= 0) {
      out[j++] = hi * 16 + lo;
      i += 2;
    } else out[j++] = c;
  }
  return out.subarray(0, j);
}

/** The part's bytes once its transfer encoding is undone: what its charset applies to. */
export function transferDecoded(leaf: Leaf): Uint8Array {
  if (leaf.cte === 'base64')
    return Buffer.from(latin1.decode(leaf.body).replace(/[^A-Za-z0-9+/]/g, ''), 'base64');
  if (leaf.cte === 'quoted-printable') return quotedPrintable(leaf.body);
  return leaf.body;
}

// The charset parameter of the Content-Type field, located in the raw header block. The field ends
// at the first line that does not start with a space or a tab.
const CONTENT_TYPE = /(?:^|\n)content-type[ \t]*:/i;
const CHARSET_PARAM = /;\s*charset\s*=\s*("[^"]*"|[^;\s]+)/i;

function charsetSpan(head: Uint8Array): { start: number; end: number; label: string } | null {
  const text = latin1.decode(head);
  const field = CONTENT_TYPE.exec(text);
  if (!field) return null;
  const from = field.index + field[0].length;
  const next = /\n(?![ \t])/.exec(text.slice(from));
  const value = text.slice(from, next ? from + next.index : text.length);
  const m = CHARSET_PARAM.exec(value);
  const quoted = m?.[1];
  if (!m || quoted === undefined) return null;
  const start = from + m.index + m[0].length - quoted.length;
  return { start, end: start + quoted.length, label: quoted.replace(/^"|"$/g, '').trim() };
}

const ANY_CHARSET = /charset\s*=\s*"?([^\s";]+)/gi;

/**
 * Whether any charset parameter in the message calls for a fallback: a cheap scan, so a message with none (most
 * mail) skips the structure walk of `resolveUnknownCharsets`, whose cost on a message with very many parts would
 * add to postal-mime's peak memory.
 */
export function mayNeedFallback(raw: Uint8Array): boolean {
  const text = latin1.decode(raw);
  for (const m of text.matchAll(ANY_CHARSET)) {
    if (needsFallback(m[1] ?? '')) return true;
  }
  return false;
}

const isText = (leaf: Leaf) => leaf.contentType === 'text/plain' || leaf.contentType === 'text/html';

/**
 * The message with the charset label of every text part whose label is unknown (or us-ascii) replaced by the one
 * its bytes call for, and that choice per part number. Leaves must come from `walkStructure(raw)`.
 */
export function resolveUnknownCharsets(
  raw: Uint8Array,
  leaves: readonly Leaf[],
): { raw: Uint8Array; chosen: Map<string, Fallback> } {
  const chosen = new Map<string, Fallback>();
  const edits: { at: number; end: number; label: Fallback }[] = [];
  for (const leaf of leaves) {
    if (!leaf.charset || !isText(leaf) || !needsFallback(leaf.charset)) continue;
    if (leaf.head.buffer !== raw.buffer) continue;
    const span = charsetSpan(leaf.head);
    if (!span || !needsFallback(span.label)) continue;
    const label: Fallback = isUtf8(transferDecoded(leaf)) ? 'utf-8' : 'windows-1252';
    const base = leaf.head.byteOffset - raw.byteOffset;
    edits.push({ at: base + span.start, end: base + span.end, label });
    chosen.set(leaf.partId, label);
  }
  if (edits.length === 0) return { raw, chosen };
  edits.sort((a, b) => a.at - b.at);
  const chunks: Uint8Array[] = [];
  let last = 0;
  for (const e of edits) {
    chunks.push(raw.subarray(last, e.at), new TextEncoder().encode(e.label));
    last = e.end;
  }
  chunks.push(raw.subarray(last));
  return { raw: Buffer.concat(chunks), chosen };
}
