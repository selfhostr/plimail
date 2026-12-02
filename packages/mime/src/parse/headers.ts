import { addressParser, decodeWords } from 'postal-mime';

export interface Addr {
  name: string;
  email: string;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const win1252 = new TextDecoder('windows-1252');

// A header line should be ASCII, but senders put raw 8-bit bytes in Subject and display
// names. Choose per line (a UTF-8 sequence never contains 0x0A): UTF-8 if valid, else
// Windows-1252, so a Latin-1 line never becomes U+FFFD and never poisons its neighbours.
export function decodeLine(bytes: Uint8Array): string {
  try {
    return utf8.decode(bytes);
  } catch {
    return win1252.decode(bytes);
  }
}

/**
 * Where the top-level header block ends (`head`) and the body starts (`body`). The blank line between
 * them is one with nothing but CRs before its LF: postal-mime drops every CR before a line feed, so
 * "\r\r\n" ends its headers too, and the structure walk must cut the message at the same place.
 */
export function headerEnd(raw: Uint8Array): { head: number; body: number } {
  let lineStart = 0;
  while (lineStart < raw.length) {
    let i = lineStart;
    while (raw[i] === 0x0d) i++;
    if (raw[i] === 0x0a) return { head: Math.max(0, lineStart - 1), body: i + 1 };
    const nl = raw.indexOf(0x0a, i);
    if (nl === -1) break;
    lineStart = nl + 1;
  }
  return { head: raw.length, body: raw.length };
}

/** Raw bytes of the top-level header block (up to the first blank line). */
export function headerBlock(raw: Uint8Array): Uint8Array {
  return raw.subarray(0, headerEnd(raw).head);
}

/** Unfolded, line-decoded header values by lowercase name; repeated headers join with "\n". */
export function readHeaders(raw: Uint8Array): Map<string, string> {
  const block = headerBlock(raw);
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i <= block.length; i++) {
    if (i !== block.length && block[i] !== 0x0a) continue;
    let end = i;
    if (end > start && block[end - 1] === 0x0d) end--;
    const line = decodeLine(block.subarray(start, end));
    if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += ` ${line.trim()}`;
    else lines.push(line);
    start = i + 1;
  }
  const out = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 1) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    const prev = out.get(name);
    out.set(name, prev === undefined ? value : `${prev}\n${value}`);
  }
  return out;
}

// UTF-7 (RFC 2152): "+" opens modified base64 of UTF-16BE code units, up to "-" or the first other
// character; "+-" is a literal "+".
function decodeUtf7(s: string): string {
  return s.replace(/\+([A-Za-z0-9+/]*)-?/g, (match, b64: string) => {
    if (!b64) return match === '+-' ? '+' : match;
    const bytes = Buffer.from(b64, 'base64');
    let out = '';
    for (let i = 0; i + 1 < bytes.length; i += 2)
      out += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
    return out;
  });
}

const UTF7_WORD = /=\?(?:utf-7|unicode-1-1-utf-7)(?:\*[^?]*)?\?([bq])\?([^?]*)\?=/gi;

// postal-mime's decoder has no UTF-7 (TextDecoder does not know it), so such words are rewritten as
// the UTF-8 words they stand for before it runs.
function utf7WordsAsUtf8(value: string): string {
  if (!/utf-7/i.test(value)) return value;
  return value.replace(UTF7_WORD, (_, mode: string, payload: string) => {
    const ascii =
      mode.toLowerCase() === 'b'
        ? Buffer.from(payload, 'base64').toString('latin1')
        : payload
            .replace(/_/g, ' ')
            .replace(/=([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    return `=?utf-8?B?${Buffer.from(decodeUtf7(ascii), 'utf8').toString('base64')}?=`;
  });
}

export type Warn = (message: string) => void;

// postal-mime reads a charset it does not know as windows-1252 and says nothing. Its alias table is
// not exported, so ask it: a probe of every high byte comes back exactly as windows-1252 reads it
// only when the label fell back (or names windows-1252 or a label the standard folds into it).
const PROBE = Buffer.from(Array.from({ length: 128 }, (_, i) => 0x80 + i)).toString('base64');
const PROBE_1252 = win1252.decode(Buffer.from(PROBE, 'base64'));
const charsetKnown = new Map<string, boolean>();

export function isKnownCharset(label: string): boolean {
  const key = label.trim().toLowerCase();
  if (!/^[\w.:()+-]{1,64}$/.test(key)) return false;
  const cached = charsetKnown.get(key);
  if (cached !== undefined) return cached;
  let known = decodeWords(`=?${key}?B?${PROBE}?=`) !== PROBE_1252;
  if (!known) {
    try {
      known = new TextDecoder(key).encoding === 'windows-1252';
    } catch {
      known =
        /^(?:x-|cs)?(?:(?:cp|windows|ms|ibm)[-_]?1252|latin[-_]?1|l1|iso[-_]?8859[-_]?1|us[-_]?ascii|ascii)$/.test(
          key,
        );
    }
  }
  if (charsetKnown.size < 1024) charsetKnown.set(key, known);
  return known;
}

const WORD = /=\?([^?\s]+)\?([bBqQ])\?([^?]*)\?=/g;
// Encoded-words postal-mime would get wrong without a word: a B payload that is not base64
// decodes to nothing (the word vanished from the subject), so it is kept as written; an unknown
// charset is said here, and read as UTF-8 else windows-1252 (INV-13) by unknownCharsetsAsUtf8.
// A kept word has its "=?" replaced by a shield, a private-use character postal-mime leaves alone.
// The shield is chosen per header among the characters the sender did not use, so a sender's own
// U+E000 can neither be turned into "=?" nor switch the guard off.
type Guarded = { text: string; shield: string };

function unusedPrivateUse(value: string): string {
  const used = new Set<string>();
  for (const ch of value) if (ch >= '\uE000' && ch <= '\uF8FF') used.add(ch);
  for (let code = 0xe000; code <= 0xf8ff; code++) {
    const ch = String.fromCharCode(code);
    if (!used.has(ch)) return ch;
  }
  return '';
}

function guardWords(value: string, warn: Warn | undefined): Guarded {
  if (!value.includes('=?')) return { text: value, shield: '' };
  let shield: string | undefined;
  const text = utf7WordsAsUtf8(value).replace(WORD, (word, label: string, mode: string, payload: string) => {
    const charset = label.split('*')[0] ?? '';
    if (mode.toLowerCase() === 'b' && !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) {
      warn?.(`encoded-word ${word.slice(0, 80)} is not valid base64; kept as written`);
      shield ??= unusedPrivateUse(value);
      return shield ? shield + word.slice(2) : word;
    }
    if (!isKnownCharset(charset))
      warn?.(`encoded-word charset "${charset.slice(0, 64)}" is unknown; read as UTF-8, else windows-1252`);
    return word;
  });
  return { text, shield: shield ?? '' };
}

const unshield = (s: string, shield: string): string => (shield ? s.replaceAll(shield, '=?') : s);

const JOIN_WORD = /=\?([^?\s*]+)(?:\*[^?\s]*)?\?([bq])\?([^?\s]*)\?=/gi;

function wordBytes(mode: string, payload: string): Buffer | null {
  if (mode.toLowerCase() === 'b')
    return /^[A-Za-z0-9+/]*={0,2}$/.test(payload) ? Buffer.from(payload, 'base64') : null;
  const bytes: number[] = [];
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    const hex = c === 0x3d ? payload.slice(i + 1, i + 3) : '';
    if (/^[0-9a-f]{2}$/i.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      i += 2;
    } else if (c > 0xff) return null;
    else bytes.push(c === 0x5f ? 0x20 : c);
  }
  return Buffer.from(bytes);
}

// RFC 2047 says each encoded word stands alone, but mailers cut a long header between the bytes of
// one character (=?UTF-8?Q?caf=C3?= =?UTF-8?Q?=A9?=). Adjacent words of one charset, B or Q, become
// one word holding all their bytes, so the character is decoded whole. postal-mime joins only words
// whose charset is spelled the same, and splits them again as soon as anything else in the header
// does not decode.
function joinAdjacentWords(value: string): string {
  let out = '';
  let last = 0;
  let run: { start: number; end: number; charset: string; bytes: Buffer[] } | null = null;
  const flush = () => {
    if (!run) return;
    out +=
      run.bytes.length > 1
        ? `=?${run.charset}?B?${Buffer.concat(run.bytes).toString('base64')}?=`
        : value.slice(run.start, run.end);
    last = run.end;
    run = null;
  };
  for (const m of value.matchAll(JOIN_WORD)) {
    const start = m.index;
    const charset = m[1] ?? '';
    const bytes = wordBytes(m[2] ?? '', m[3] ?? '');
    const joins =
      run !== null &&
      bytes !== null &&
      run.charset.toLowerCase() === charset.toLowerCase() &&
      /^\s*$/.test(value.slice(run.end, start));
    if (run && joins && bytes) {
      run.bytes.push(bytes);
      run.end = start + m[0].length;
      continue;
    }
    flush();
    out += value.slice(last, start);
    last = start;
    if (bytes) run = { start, end: start + m[0].length, charset, bytes: [bytes] };
  }
  flush();
  return out + value.slice(last);
}

// INV-13: an encoded-word whose charset is unknown or bogus (x-unknown, unknown-8bit, a typo) is read
// as UTF-8 when its bytes are valid UTF-8, else as windows-1252, and handed to postal-mime as the UTF-8
// word it stands for (postal-mime alone reads every unknown label as windows-1252). It runs after the
// join, so a UTF-8 character split between two such words is decoded whole.
function unknownCharsetsAsUtf8(value: string): string {
  if (!value.includes('=?')) return value;
  return value.replace(LABELLED_WORD, (word, label: string, mode: string, payload: string) => {
    const charset = (label.split('*')[0] ?? '').toLowerCase();
    if (isKnownCharset(charset) && !ASCII_LABEL.test(charset)) return word;
    const bytes = wordBytes(mode, payload);
    if (!bytes) return word;
    return `=?utf-8?B?${Buffer.from(decodeLine(bytes), 'utf8').toString('base64')}?=`;
  });
}

// us-ascii is read as UTF-8 (INV-13): mailers label 8-bit text so, and ASCII is a subset of UTF-8.
// The WHATWG table that postal-mime follows folds it into windows-1252 instead.
export const ASCII_LABEL =
  /^(?:us-?ascii|ascii|ansi_x3\.4-19(?:68|86)|iso646-us|iso-ir-6|cp367|ibm367|csascii)$/;

const LABELLED_WORD = /=\?([^?\s]+)\?([bq])\?([^?\s]*)\?=/gi;

// Shielded words keep their "=?" hidden, so neither the join nor the charset fallback reaches them.
function prepareWords(value: string, warn: Warn | undefined): Guarded {
  const { text, shield } = guardWords(value, warn);
  return { text: unknownCharsetsAsUtf8(joinAdjacentWords(text)), shield };
}

export function decodeHeaderText(value: string | undefined, warn?: Warn): string {
  if (!value) return '';
  const { text, shield } = prepareWords(value, warn);
  return unshield(decodeWords(text), shield).trim();
}

/** Address list; groups are flattened and entries without an address are dropped. */
export function parseAddresses(value: string | undefined, warn?: Warn): Addr[] {
  if (!value) return [];
  let parsed: ReturnType<typeof addressParser>;
  let shield = '';
  try {
    const prepared = prepareWords(value.replaceAll('\n', ', '), warn);
    shield = prepared.shield;
    parsed = addressParser(prepared.text, { flatten: true });
  } catch (err) {
    warn?.(`address list could not be parsed (${err instanceof Error ? err.message : String(err)})`);
    return [];
  }
  const out: Addr[] = [];
  for (const a of parsed) {
    // addressParser already decodes encoded-words in names. Anything without a single
    // well-formed "@" is not an address a user could reply to.
    if (/^[^@\s]+@[^@\s]+$/.test(a.address ?? ''))
      out.push({ name: unshield(a.name ?? '', shield).trim(), email: a.address ?? '' });
  }
  return out;
}
