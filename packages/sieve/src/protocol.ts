// The ManageSieve wire format (RFC 5804 section 4): responses parsed from a byte buffer that may
// hold only part of them, and the strings a client sends.
import { SieveError } from './errors.ts';

export type Token =
  | { kind: 'atom'; value: string }
  | { kind: 'string'; value: string }
  | { kind: 'list'; items: Token[] };

export type ResponseStatus = 'OK' | 'NO' | 'BYE';

export type Response = {
  status: ResponseStatus;
  /** The response code, upper-cased (`NONEXISTENT`, `QUOTA/MAXSIZE`, `WARNINGS`, ...), or null. */
  code: string | null;
  /** What follows the code name inside the parentheses (`SASL` data, `TAG`, ...). */
  codeArgs: string[];
  text: string;
  /** Data lines before the status line. */
  lines: Token[][];
  /** Bytes of the buffer this response used. */
  consumed: number;
};

const SP = 0x20;
const CR = 0x0d;
const LF = 0x0a;
const DQUOTE = 0x22;
const BACKSLASH = 0x5c;
const LBRACE = 0x7b;
const LPAREN = 0x28;
const RPAREN = 0x29;
const MAX_NESTING = 8;

/** Thrown inside the tokenizer when the buffer ends before the line does. */
class Incomplete extends Error {
  /** The length the buffer must reach (a literal was announced); null: until the next line break. */
  readonly need: number | null;
  constructor(need: number | null) {
    super('incomplete');
    this.need = need;
  }
}
const INCOMPLETE = new Incomplete(null);

function malformed(what: string): SieveError {
  return new SieveError('protocol', `Malformed ManageSieve response: ${what}`);
}

type Cursor = { buf: Buffer; i: number; maxLiteral: number };

function quoted(c: Cursor): Token {
  const { buf } = c;
  const parts: number[] = [];
  let i = c.i + 1;
  for (;;) {
    if (i >= buf.length) throw INCOMPLETE;
    const b = buf[i] as number;
    if (b === DQUOTE) break;
    if (b === CR || b === LF) throw malformed('line break in a quoted string');
    if (b === BACKSLASH) {
      if (i + 1 >= buf.length) throw INCOMPLETE;
      parts.push(buf[i + 1] as number);
      i += 2;
      continue;
    }
    parts.push(b);
    i++;
  }
  c.i = i + 1;
  return { kind: 'string', value: Buffer.from(parts).toString('utf8') };
}

function literal(c: Cursor): Token {
  const { buf } = c;
  let i = c.i + 1;
  let digits = '';
  while (i < buf.length && (buf[i] as number) >= 0x30 && (buf[i] as number) <= 0x39) {
    digits += String.fromCharCode(buf[i] as number);
    i++;
    if (digits.length > 10) throw malformed('literal size too long');
  }
  if (i < buf.length && buf[i] === 0x2b) i++; // "{n+}" is a client form, tolerated
  if (i >= buf.length) throw INCOMPLETE;
  if (buf[i] !== 0x7d || digits === '') throw malformed('bad literal header');
  i++;
  if (i < buf.length && buf[i] === CR) i++;
  if (i >= buf.length) throw INCOMPLETE;
  if (buf[i] !== LF) throw malformed('literal header not followed by a line break');
  i++;
  const size = Number(digits);
  if (size > c.maxLiteral)
    throw new SieveError('protocol', `ManageSieve literal of ${size} bytes is too large`);
  if (i + size > buf.length) throw new Incomplete(i + size);
  c.i = i + size;
  return { kind: 'string', value: buf.subarray(i, i + size).toString('utf8') };
}

function atom(c: Cursor): Token {
  const { buf } = c;
  let i = c.i;
  while (i < buf.length) {
    const b = buf[i] as number;
    if (b === SP || b === CR || b === LF || b === LPAREN || b === RPAREN || b === DQUOTE || b === LBRACE)
      break;
    i++;
  }
  if (i >= buf.length) throw INCOMPLETE;
  const value = buf.subarray(c.i, i).toString('utf8');
  c.i = i;
  return { kind: 'atom', value };
}

/** Tokens up to the end of the line (depth 0) or the closing parenthesis. */
function tokens(c: Cursor, depth: number): Token[] {
  const out: Token[] = [];
  const { buf } = c;
  for (;;) {
    if (c.i >= buf.length) throw INCOMPLETE;
    const b = buf[c.i] as number;
    if (b === SP) {
      c.i++;
    } else if (b === CR || b === LF) {
      if (depth > 0) throw malformed('unclosed parenthesis');
      if (b === CR) {
        if (c.i + 1 >= buf.length) throw INCOMPLETE;
        if (buf[c.i + 1] !== LF) throw malformed('CR without LF');
        c.i += 2;
      } else {
        c.i++;
      }
      return out;
    } else if (b === RPAREN) {
      if (depth === 0) throw malformed('unexpected ")"');
      c.i++;
      return out;
    } else if (b === LPAREN) {
      if (depth >= MAX_NESTING) throw malformed('nested too deep');
      c.i++;
      out.push({ kind: 'list', items: tokens(c, depth + 1) });
    } else if (b === DQUOTE) {
      out.push(quoted(c));
    } else if (b === LBRACE) {
      out.push(literal(c));
    } else {
      out.push(atom(c));
    }
  }
}

/** One line from `pos`: its tokens and where the next line starts, or null if it is not all there yet. */
export function parseLine(buf: Buffer, pos = 0, maxLiteral = Number.MAX_SAFE_INTEGER) {
  const c: Cursor = { buf, i: pos, maxLiteral };
  try {
    const t = tokens(c, 0);
    return { tokens: t, next: c.i };
  } catch (err) {
    if (err instanceof Incomplete) return null;
    throw err;
  }
}

const tokenText = (t: Token): string => (t.kind === 'list' ? '' : t.value);

/**
 * Reads responses (data lines, then the OK, NO or BYE line that ends each) from the bytes of a socket. A status line
 * starts with an atom; a data line starts with a string, so a script named "OK" cannot end the response early.
 *
 * The server chooses how it cuts its bytes, so no byte is read again because another one came: a complete line is
 * kept as read, and an incomplete one is tried again only when it can be complete (a line break arrived, or the
 * whole literal it announced). What is read again all the same is limited (`REREAD_MAX`).
 */
export class ResponseReader {
  private chunks: Buffer[] = [];
  /** Bytes not used yet. */
  private length = 0;
  private lines: Token[][] = [];
  /** Bytes of the lines above. */
  private used = 0;
  private reread = 0;
  private need: number | null = 0;
  private lineBreak = false;

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.length += chunk.length;
    if (chunk.includes(LF)) this.lineBreak = true;
  }

  /** Bytes that arrived and belong to no complete response. */
  get pending(): number {
    return this.used + this.length;
  }

  /**
   * The next response, or null when it has not all arrived. With `sasl`, a first line that is only a string is a
   * continuation of the server (RFC 5804 2.1).
   */
  next(maxLiteral = Number.MAX_SAFE_INTEGER, sasl = false): Response | { challenge: string } | null {
    if (this.need === null ? !this.lineBreak : this.length < this.need) return null;
    const buf = this.chunks.length === 1 ? (this.chunks[0] as Buffer) : Buffer.concat(this.chunks);
    let pos = 0;
    const keep = () => {
      this.chunks = pos < buf.length ? [buf.subarray(pos)] : [];
      this.length = buf.length - pos;
      this.need = 0;
    };
    for (;;) {
      const c: Cursor = { buf, i: pos, maxLiteral };
      let line: Token[];
      try {
        line = tokens(c, 0);
      } catch (err) {
        if (!(err instanceof Incomplete)) throw err;
        const { need } = err;
        this.used += pos;
        keep();
        this.need = need === null ? null : need - pos;
        this.lineBreak = false;
        // the literals of the line are skipped, not read: counted all the same, no honest line comes near
        this.reread += this.length;
        if (this.reread > REREAD_MAX) throw malformed('sent in too many pieces');
        return null;
      }
      pos = c.i;
      const [first, ...rest] = line;
      if (sasl && this.lines.length === 0 && first?.kind === 'string' && rest.length === 0) {
        keep();
        return { challenge: first.value };
      }
      if (first?.kind === 'atom') {
        const { lines } = this;
        const consumed = this.used + pos;
        keep();
        this.lines = [];
        this.used = 0;
        this.reread = 0;
        return { ...statusLine(first.value, rest), lines, consumed };
      }
      if (line.length > 0) this.lines.push(line);
    }
  }
}

/** What an incomplete line may cost in all. A script is one literal: its line is read twice. */
const REREAD_MAX = 32 * 1024 * 1024;

function statusLine(word: string, rest: Token[]): Omit<Response, 'lines' | 'consumed'> {
  const status = word.toUpperCase();
  if (status !== 'OK' && status !== 'NO' && status !== 'BYE') {
    throw malformed(`unknown status "${word.slice(0, 40)}"`);
  }
  if (rest[0]?.kind !== 'list')
    return { status, code: null, codeArgs: [], text: rest.map(tokenText).join(' ') };
  const [name, ...args] = rest[0].items;
  return {
    status,
    code: name ? tokenText(name).toUpperCase() : null,
    codeArgs: args.map(tokenText),
    text: rest.slice(1).map(tokenText).join(' '),
  };
}

/** The response at the start of `buf`, or null when it has not all arrived. */
export function parseResponse(buf: Buffer, maxLiteral = Number.MAX_SAFE_INTEGER): Response | null {
  const reader = new ResponseReader();
  reader.push(buf);
  return reader.next(maxLiteral) as Response | null;
}

export type Capabilities = {
  implementation: string | null;
  /** Sieve extensions the server supports, lower-cased (`fileinto`, `vacation`, `date`, ...). */
  sieve: string[];
  /** SASL mechanisms, upper-cased. Empty when the server offers none (yet: some only after STARTTLS). */
  sasl: string[];
  starttls: boolean;
  version: string | null;
  maxRedirects: number | null;
  owner: string | null;
  /** Every capability as sent, keyed by its upper-cased name. */
  raw: Record<string, string>;
};

/** The capability lines of a greeting, a STARTTLS answer or CAPABILITY. */
export function parseCapabilities(lines: Token[][]): Capabilities {
  const raw: Record<string, string> = {};
  for (const line of lines) {
    const [name, value] = line;
    if (!name || name.kind === 'list') continue;
    raw[name.value.toUpperCase()] = value && value.kind !== 'list' ? value.value : '';
  }
  const words = (s: string | undefined) => (s ?? '').split(/\s+/).filter(Boolean);
  const maxRedirects = raw.MAXREDIRECTS === undefined ? null : Number.parseInt(raw.MAXREDIRECTS, 10);
  return {
    implementation: raw.IMPLEMENTATION ?? null,
    sieve: words(raw.SIEVE).map((w) => w.toLowerCase()),
    sasl: words(raw.SASL).map((w) => w.toUpperCase()),
    starttls: 'STARTTLS' in raw,
    version: raw.VERSION ?? null,
    maxRedirects: Number.isFinite(maxRedirects) ? maxRedirects : null,
    owner: raw.OWNER ?? null,
    raw,
  };
}

const QUOTED_MAX = 1024;

/**
 * A string as a client argument: quoted when short and free of line breaks, otherwise a
 * non-synchronizing literal, which RFC 5804 lets a client always use. NUL is refused.
 */
export function encodeString(value: string): Buffer {
  if (value.includes('\0'))
    throw new SieveError('invalid_argument', 'A ManageSieve string cannot contain NUL');
  const bytes = Buffer.from(value, 'utf8');
  if (bytes.length <= QUOTED_MAX && !/[\r\n]/.test(value)) {
    return Buffer.from(`"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`, 'utf8');
  }
  return Buffer.concat([Buffer.from(`{${bytes.length}+}\r\n`), bytes]);
}

const MAX_NAME_CHARS = 512;

/**
 * Script names are Net-Unicode without control characters (RFC 5804 1.6). Checked before anything
 * is sent, so a name with a line break cannot smuggle a second command.
 */
export function checkScriptName(name: string, { allowEmpty = false } = {}): void {
  if (typeof name !== 'string' || (name === '' && !allowEmpty) || name.length > MAX_NAME_CHARS) {
    throw new SieveError('invalid_argument', 'Invalid script name');
  }
  for (const ch of name) {
    const cp = ch.codePointAt(0) as number;
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029) {
      throw new SieveError('invalid_argument', 'A script name cannot contain control characters');
    }
  }
}
