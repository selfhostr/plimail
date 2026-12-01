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

export function decodeHeaderText(value: string | undefined): string {
  return value ? decodeWords(value).trim() : '';
}

/** Address list; groups are flattened and entries without an address are dropped. */
export function parseAddresses(value: string | undefined): Addr[] {
  if (!value) return [];
  let parsed: ReturnType<typeof addressParser>;
  try {
    parsed = addressParser(value.replaceAll('\n', ', '), { flatten: true });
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
