// Reads an .mbox file (mboxo / mboxrd) one message at a time, from slices of the file, so a multi-gigabyte
// export never sits in memory whole. A message starts at a `From ` line that follows a blank line (or opens
// the file) and looks like an envelope line; `>From ` lines in bodies are unescaped one level (mboxrd).
export type MboxMessage = {
  raw: Uint8Array;
  messageId: string | null;
  subject: string;
};

const SLICE = 4 * 1024 * 1024;
const ENVELOPE = /^From \S+\s+\S.*\d{2}:\d{2}(:\d{2})?.*\d{4}\s*$|^From \S+\s+\S.*\d{4}\s*$/;
const NL = 10;
const latin1 = new TextDecoder('latin1');

function isBlank(line: Uint8Array): boolean {
  return line.length === 0 || (line.length === 1 && line[0] === 13);
}

function startsWithFrom(line: Uint8Array): boolean {
  return line[0] === 70 && line[1] === 114 && line[2] === 111 && line[3] === 109 && line[4] === 32;
}

/** `>From x` → `From x`, `>>From x` → `>From x`. */
function unescapeFrom(line: Uint8Array): Uint8Array {
  if (line[0] !== 62) return line;
  let i = 0;
  while (line[i] === 62) i++;
  return startsWithFrom(line.subarray(i)) ? line.subarray(1) : line;
}

function header(raw: Uint8Array, name: string): string | null {
  const end = findHeaderEnd(raw);
  const text = latin1.decode(raw.subarray(0, end)).replace(/\r?\n[ \t]+/g, ' ');
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0 && line.slice(0, colon).toLowerCase() === name) return line.slice(colon + 1).trim();
  }
  return null;
}

function findHeaderEnd(raw: Uint8Array): number {
  for (let i = 0; i < raw.length - 1; i++) {
    if (raw[i] === NL && (raw[i + 1] === NL || (raw[i + 1] === 13 && raw[i + 2] === NL))) return i;
  }
  return raw.length;
}

function concat(lines: Uint8Array[]): Uint8Array {
  // Drop the blank line that separates this message from the next envelope.
  while (lines.length > 0 && isBlank(lines[lines.length - 1] as Uint8Array)) lines.pop();
  let size = 0;
  for (const l of lines) size += l.length + 1;
  const out = new Uint8Array(size);
  let at = 0;
  for (const l of lines) {
    out.set(l, at);
    at += l.length;
    out[at++] = NL;
  }
  return out;
}

function build(lines: Uint8Array[]): MboxMessage | null {
  const raw = concat(lines);
  if (raw.length === 0) return null;
  const id = header(raw, 'message-id');
  const subject = header(raw, 'subject') ?? '';
  return { raw, messageId: id ? id.replace(/^<|>$/g, '').trim() || null : null, subject };
}

export async function* readMbox(file: Blob): AsyncGenerator<MboxMessage> {
  let current: Uint8Array[] | null = null;
  let prevBlank = true;
  let carry: Uint8Array = new Uint8Array(0);

  function* line(l: Uint8Array): Generator<MboxMessage> {
    if (prevBlank && startsWithFrom(l) && ENVELOPE.test(latin1.decode(l))) {
      if (current) {
        const done = build(current);
        if (done) yield done;
      }
      current = [];
      prevBlank = false;
      return;
    }
    prevBlank = isBlank(l);
    // Text before the first envelope line is not a message.
    if (current) current.push(unescapeFrom(l));
  }

  for (let offset = 0; offset < file.size; offset += SLICE) {
    const chunk = new Uint8Array(await file.slice(offset, offset + SLICE).arrayBuffer());
    const data = new Uint8Array(carry.length + chunk.length);
    data.set(carry, 0);
    data.set(chunk, carry.length);
    let start = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i] === NL) {
        yield* line(data.subarray(start, i));
        start = i + 1;
      }
    }
    carry = data.slice(start);
  }
  if (carry.length > 0) yield* line(carry);
  if (current) {
    const done = build(current);
    if (done) yield done;
  }
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
