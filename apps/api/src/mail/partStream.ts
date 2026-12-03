// An attachment streamed from IMAP to the HTTP answer, window by window (specs/api/mail-read.md#mailgetattachment).
//
// Each window is one partial FETCH on its own short lease (MailOps.readPartWindow), asked only when the HTTP
// side pulls: at most one window (PART_WINDOW_BYTES) and what its decoding yields sit in memory, whatever the
// part's size, and a slow client never holds an IMAP session. Ranges count decoded bytes:
// - a server with BINARY (RFC 3516, IMAP4rev2) removes the transfer encoding and takes decoded offsets;
// - a part sent as is (7bit, 8bit, binary) has the same offsets either way;
// - otherwise (base64 or quoted-printable on a server without BINARY) the part is decoded here from its
//   start and the bytes before the range are dropped.
// The decoded size is only known once a stream reached the end: callers keep it (PartSizes) for later
// ranges and for Content-Length, never trusting the BODYSTRUCTURE size (it counts encoded bytes).

/** One window, as MailOps.readPartWindow gives it (null: no such part). */
export type PartWindow = {
  bytes: Uint8Array;
  binary: boolean;
  meta?: { type: string; encoding: string | null; size: number | null };
};

export type ReadWindow = (
  start: number,
  length: number,
  opts: { binary: boolean; meta: boolean },
) => Promise<PartWindow | null>;

/** Encoded bytes asked per FETCH. */
export const PART_WINDOW_BYTES = 1024 * 1024;

export type OpenOptions = {
  /** First decoded byte to give. */
  offset?: number;
  /** Most decoded bytes to give (the end of a range). */
  limit?: number;
  windowBytes?: number;
  /** Called with the decoded size when the stream reached the part's end (not on a limit or an error). */
  onSize?: (size: number) => void;
};

const IDENTITY = new Set(['7bit', '8bit', 'binary', '']);

/**
 * The decoded bytes of a part from `offset`, as chunks of at most about one window. Reads the first window
 * before returning, so a missing part (null) or a refused fetch is known before any HTTP header is sent.
 */
export async function openPartStream(
  read: ReadWindow,
  opts: OpenOptions = {},
): Promise<AsyncGenerator<Uint8Array, void, undefined> | null> {
  const offset = Math.max(0, opts.offset ?? 0);
  const limit = opts.limit ?? Number.POSITIVE_INFINITY;
  const size = opts.windowBytes ?? PART_WINDOW_BYTES;

  let first: PartWindow | null;
  try {
    first = await read(offset, size, { binary: true, meta: true });
  } catch (err) {
    // Some servers refuse FETCH BINARY on a part they cannot decode ([UNKNOWN-CTE]): the plain path decodes it here.
    try {
      first = await read(offset, size, { binary: false, meta: true });
    } catch {
      throw err;
    }
  }
  if (!first) return null;
  const encoding = (first.meta?.encoding ?? '').toLowerCase();
  const direct = first.binary || IDENTITY.has(encoding) || !(encoding in DECODERS);
  return direct
    ? directChunks(read, first, offset, limit, size, opts.onSize)
    : decodedChunks(read, first, encoding as keyof typeof DECODERS, offset, limit, size, opts.onSize);
}

/** Windows whose offsets are decoded offsets (BINARY, or a part sent without transfer encoding). */
async function* directChunks(
  read: ReadWindow,
  first: PartWindow,
  offset: number,
  limit: number,
  size: number,
  onSize?: (n: number) => void,
): AsyncGenerator<Uint8Array, void, undefined> {
  let window = first;
  let pos = offset;
  let given = 0;
  for (;;) {
    let bytes = window.bytes;
    // A server that ignores the partial range answers the whole part every time: take it as complete.
    const whole = bytes.byteLength > size;
    if (whole) bytes = bytes.subarray(Math.min(pos, bytes.byteLength));
    const take = Math.min(bytes.byteLength, limit - given);
    if (take > 0) {
      given += take;
      yield take === bytes.byteLength ? bytes : bytes.subarray(0, take);
    }
    const end = whole || window.bytes.byteLength < size;
    if (end) {
      // the size is where this last window ends; unknown when the very first window, asked past 0, was empty
      const known = whole || window.bytes.byteLength > 0 || pos > offset || offset === 0;
      if (known) onSize?.(whole ? window.bytes.byteLength : pos + window.bytes.byteLength);
      return;
    }
    if (given >= limit) return;
    pos += window.bytes.byteLength;
    const next = await read(pos, size, { binary: first.binary, meta: false });
    if (!next) throw new Error('the part disappeared while it was being read');
    if (next.binary !== first.binary) throw new Error('the server changed how it sends the part');
    window = next;
  }
}

/** Encoded windows from the part's start, decoded here; the bytes before `offset` are dropped. */
async function* decodedChunks(
  read: ReadWindow,
  first: PartWindow,
  encoding: keyof typeof DECODERS,
  offset: number,
  limit: number,
  size: number,
  onSize?: (n: number) => void,
): AsyncGenerator<Uint8Array, void, undefined> {
  const decoder = DECODERS[encoding]();
  // The first window was asked at `offset` in decoded terms: useless as encoded bytes unless it starts at 0.
  let window: PartWindow | null = offset === 0 ? first : await read(0, size, { binary: false, meta: false });
  let encodedPos = 0;
  let decodedPos = 0;
  let given = 0;
  for (;;) {
    if (!window) throw new Error('the part disappeared while it was being read');
    const whole = window.bytes.byteLength > size;
    const end = whole || window.bytes.byteLength < size;
    const out = concat(decoder.push(window.bytes), end ? decoder.end() : EMPTY);
    // Drop what lies before the range, then give at most what is left of it.
    const from = Math.max(0, Math.min(out.byteLength, offset - decodedPos));
    decodedPos += out.byteLength;
    const take = Math.min(out.byteLength - from, limit - given);
    if (take > 0) {
      given += take;
      yield out.subarray(from, from + take);
    }
    if (end) {
      if (decodedPos > offset || offset === 0) onSize?.(decodedPos);
      return;
    }
    if (given >= limit) return;
    encodedPos += window.bytes.byteLength;
    window = await read(encodedPos, size, { binary: false, meta: false });
  }
}

const EMPTY = new Uint8Array(0);

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (b.byteLength === 0) return a;
  if (a.byteLength === 0) return b;
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

type Decoder = { push(bytes: Uint8Array): Uint8Array; end(): Uint8Array };

const DECODERS = {
  base64: base64Decoder,
  'quoted-printable': qpDecoder,
} as const;

/** Streaming base64: anything outside the alphabet is skipped, a trailing partial quantum waits for more. */
export function base64Decoder(): Decoder {
  let carry = '';
  const clean = (bytes: Uint8Array) =>
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      .toString('latin1')
      .replace(/[^A-Za-z0-9+/]/g, '');
  return {
    push(bytes) {
      const text = carry + clean(bytes);
      const cut = text.length - (text.length % 4);
      carry = text.slice(cut);
      return new Uint8Array(Buffer.from(text.slice(0, cut), 'base64'));
    },
    end() {
      const rest = carry;
      carry = '';
      // 2 or 3 leftover characters still hold 1 or 2 bytes (missing padding); a single one holds none.
      return rest.length > 1 ? new Uint8Array(Buffer.from(rest, 'base64')) : EMPTY;
    },
  };
}

/**
 * Streaming quoted-printable (RFC 2045 6.7): `=XX` escapes, `=` soft line breaks (CRLF or a bare LF), and
 * whitespace before a line end dropped. A malformed `=` is kept as is, as most readers do.
 */
export function qpDecoder(): Decoder {
  let carry: number[] = [];
  let spaces: number[] = [];
  const hex = (c: number) =>
    c >= 0x30 && c <= 0x39
      ? c - 0x30
      : c >= 0x41 && c <= 0x46
        ? c - 55
        : c >= 0x61 && c <= 0x66
          ? c - 87
          : -1;
  const run = (input: number[], final: boolean): Uint8Array => {
    const out: number[] = [];
    let i = 0;
    while (i < input.length) {
      const c = input[i] as number;
      if (c === 0x3d) {
        // '=': an escape or a soft break; wait for more bytes unless this is the end
        if (!final && i + 2 >= input.length) {
          carry = input.slice(i);
          return Uint8Array.from(out);
        }
        const a = input[i + 1];
        const b = input[i + 2];
        // a soft break: the whitespace before it is content (the encoder put the `=` to keep it)
        if (a === 0x0a) {
          out.push(...spaces);
          spaces = [];
          i += 2;
          continue;
        }
        if (a === 0x0d && b === 0x0a) {
          out.push(...spaces);
          spaces = [];
          i += 3;
          continue;
        }
        const hi = a === undefined ? -1 : hex(a);
        const lo = b === undefined ? -1 : hex(b);
        out.push(...spaces);
        spaces = [];
        if (hi >= 0 && lo >= 0) {
          out.push(hi * 16 + lo);
          i += 3;
        } else {
          out.push(c);
          i += 1;
        }
        continue;
      }
      if (c === 0x20 || c === 0x09) {
        spaces.push(c);
        i += 1;
        continue;
      }
      if (c === 0x0d || c === 0x0a) {
        // trailing whitespace before a hard line end is padding, not content
        spaces = [];
        out.push(c);
        i += 1;
        continue;
      }
      out.push(...spaces, c);
      spaces = [];
      i += 1;
    }
    carry = [];
    if (final) {
      out.push(...spaces);
      spaces = [];
    }
    return Uint8Array.from(out);
  };
  return {
    push(bytes) {
      const input = carry.concat(Array.from(bytes));
      carry = [];
      return run(input, false);
    },
    end() {
      const input = carry;
      carry = [];
      return run(input, true);
    },
  };
}

/**
 * Decoded sizes learned from streams that reached their end, keyed by the attachment's identity (its ETag):
 * what a later range or Content-Length relies on. In memory, per process, oldest first out.
 */
export class PartSizes {
  private readonly sizes = new Map<string, number>();
  private readonly max: number;

  constructor(max = 5000) {
    this.max = max;
  }

  get(key: string): number | null {
    const size = this.sizes.get(key);
    if (size === undefined) return null;
    this.sizes.delete(key);
    this.sizes.set(key, size);
    return size;
  }

  set(key: string, size: number): void {
    this.sizes.delete(key);
    this.sizes.set(key, size);
    if (this.sizes.size > this.max) {
      const oldest = this.sizes.keys().next().value;
      if (oldest !== undefined) this.sizes.delete(oldest);
    }
  }
}

/** A single `bytes=` range of a `Range` header; null for anything else (then the whole part is sent). */
export type ByteRange = { start: number; end: number | null } | { suffix: number };

export function parseRange(header: string | undefined): ByteRange | null {
  if (!header) return null;
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!m) return null;
  const [, a = '', b = ''] = m;
  if (a === '' && b === '') return null;
  if (a === '') {
    const suffix = Number(b);
    return Number.isSafeInteger(suffix) && suffix > 0 ? { suffix } : null;
  }
  const start = Number(a);
  const end = b === '' ? null : Number(b);
  if (!Number.isSafeInteger(start) || (end !== null && (!Number.isSafeInteger(end) || end < start)))
    return null;
  return { start, end };
}

/** The range resolved against the decoded size: first and last byte, or 'unsatisfiable' (416). */
export function resolveRange(
  range: ByteRange,
  total: number,
): { first: number; last: number } | 'unsatisfiable' {
  if ('suffix' in range) {
    if (total === 0) return 'unsatisfiable';
    return { first: Math.max(0, total - range.suffix), last: total - 1 };
  }
  if (range.start >= total) return 'unsatisfiable';
  return { first: range.start, last: Math.min(total - 1, range.end ?? total - 1) };
}

/** Whether an `If-None-Match` header names `etag` (weak comparison, `*` included). */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true;
  const bare = etag.replace(/^W\//, '');
  return header.split(',').some((tag) => tag.trim().replace(/^W\//, '') === bare);
}

/** A ReadableStream that pulls the generator only when the HTTP side asks (no read-ahead). */
export function pullStream(chunks: AsyncGenerator<Uint8Array, void, undefined>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const next = await chunks.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        } catch (err) {
          controller.error(err);
        }
      },
      async cancel() {
        await chunks.return(undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

/** Reads a stream whole, refusing more than `max` bytes ('too_large'). */
export async function collect(
  chunks: AsyncGenerator<Uint8Array, void, undefined>,
  max: number,
): Promise<Uint8Array | 'too_large'> {
  const parts: Uint8Array[] = [];
  let n = 0;
  for await (const chunk of chunks) {
    n += chunk.byteLength;
    if (n > max) {
      await chunks.return(undefined);
      return 'too_large';
    }
    parts.push(chunk);
  }
  const out = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}
