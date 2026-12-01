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
function decodeLine(bytes: Uint8Array): string {
  try {
    return utf8.decode(bytes);
  } catch {
    return win1252.decode(bytes);
  }
}

/** Raw bytes of the top-level header block (up to the first blank line). */
export function headerBlock(raw: Uint8Array): Uint8Array {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== 0x0a) continue;
    if (raw[i + 1] === 0x0a) return raw.subarray(0, i);
    if (raw[i + 1] === 0x0d && raw[i + 2] === 0x0a) return raw.subarray(0, i);
  }
  return raw;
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

export function decodeHeaderText(value: string | undefined): string {
  return value ? decodeWords(utf7WordsAsUtf8(value)).trim() : '';
}

/** Address list; groups are flattened and entries without an address are dropped. */
export function parseAddresses(value: string | undefined): Addr[] {
  if (!value) return [];
  let parsed: ReturnType<typeof addressParser>;
  try {
    parsed = addressParser(utf7WordsAsUtf8(value.replaceAll('\n', ', ')), { flatten: true });
  } catch {
    return [];
  }
  const out: Addr[] = [];
  for (const a of parsed) {
    // addressParser already decodes encoded-words in names. Anything without a single
    // well-formed "@" is not an address a user could reply to.
    if (/^[^@\s]+@[^@\s]+$/.test(a.address ?? ''))
      out.push({ name: (a.name ?? '').trim(), email: a.address ?? '' });
  }
  return out;
}
