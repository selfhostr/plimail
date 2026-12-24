// What the browser reads of a message by itself, because the server never sees the plaintext of an OpenPGP one:
// where the ciphertext or the signature is in the raw source (RFC 3156), and the content of what was decrypted.
// Bytes are handled as a "binary string" (one char per byte) so that offsets survive: a multipart/signed signature
// covers the exact bytes of its first part.
/** Loaded when a message is first read: it is a parser the mail screen does not need until then. */
const postalMime = async () => (await import('postal-mime')).default;

export function bytesToBinary(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return out;
}

export function binaryToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

type Entity = {
  type: string;
  params: Record<string, string>;
  start: number;
  end: number;
  bodyStart: number;
  /**
   * Its header block has one reading only. Another parser (the mail server's, which decides what is shown) could take
   * another type or boundary from a block with a repeated Content-Type, a line that is no header or a sloppy boundary.
   */
  sure: boolean;
};

/** A boundary as RFC 2046 writes it: quoted, or a plain token. */
const BOUNDARY = /^(?:"[\w'()+,\-./:=? ]{0,69}[\w'()+,\-./:=?]"|[\w'+\-.]{1,70})$/;

function params(value: string): { type: string; params: Record<string, string>; sure: boolean } {
  const parts: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i] as string;
    if (c === '"' && value[i - 1] !== '\\') quoted = !quoted;
    if (c === ';' && !quoted) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  parts.push(cur);
  const [first = '', ...rest] = parts.map((p) => p.trim()).filter(Boolean);
  const out: Record<string, string> = {};
  // An escape in a quoted value is read in more than one way.
  let sure = !value.includes('\\');
  for (const p of rest) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    const v = p.slice(eq + 1).trim();
    const name = p.slice(0, eq).trim().toLowerCase();
    if (name.startsWith('boundary') && (name !== 'boundary' || 'boundary' in out || !BOUNDARY.test(v)))
      sure = false;
    out[name] = /^".*"$/s.test(v) ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v;
  }
  return { type: first.trim().toLowerCase(), params: out, sure };
}

/** The entity between `start` and `end`: its Content-Type and where its body starts. */
function readEntity(str: string, start: number, end: number): Entity {
  const sub = str.slice(start, end);
  let headEnd = sub.length;
  let bodyOffset = sub.length;
  const blank = /^\r?\n|\r?\n\r?\n/.exec(sub);
  if (blank) {
    headEnd = blank.index;
    bodyOffset = blank.index + blank[0].length;
  }
  const head = sub.slice(0, headEnd);
  const lines = head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/);
  const named = (re: RegExp) => lines.filter((l) => re.test(l));
  const types = named(/^content-type[ \t]*:/i);
  const encodings = named(/^content-transfer-encoding[ \t]*:/i);
  const line = types[0];
  const ct = params(line ? line.slice(line.indexOf(':') + 1) : 'text/plain');
  const type = ct.type || 'text/plain';
  const sure =
    ct.sure &&
    types.length <= 1 &&
    encodings.length <= 1 &&
    lines.every((l) => l === '' || /^[!-9;-~]+[ \t]*:/.test(l)) &&
    !/\n[ \t]+\r?(?:\n|$)/.test(head) &&
    (!type.startsWith('multipart/') || encodings.every((l) => /:\s*(?:7bit|8bit|binary)\s*$/i.test(l)));
  return { type, params: ct.params, start, end, bodyStart: start + bodyOffset, sure };
}

/** The [start, end) of each part of a multipart body; a part ends before the line break of the next delimiter. */
function splitMultipart(str: string, start: number, end: number, boundary: string): Array<[number, number]> {
  const delim = `--${boundary}`;
  const ranges: Array<[number, number]> = [];
  let pos = start;
  let partStart = -1;
  for (;;) {
    let idx = str.indexOf(delim, pos);
    while (idx >= 0 && idx < end && !(idx === start || str[idx - 1] === '\n'))
      idx = str.indexOf(delim, idx + 1);
    if (idx < 0 || idx >= end) {
      if (partStart >= 0) ranges.push([partStart, end]);
      break;
    }
    if (partStart >= 0) {
      let partEnd = idx;
      if (str[partEnd - 1] === '\n') partEnd -= 1;
      if (str[partEnd - 1] === '\r') partEnd -= 1;
      ranges.push([partStart, Math.max(partStart, partEnd)]);
    }
    const after = idx + delim.length;
    if (str.startsWith('--', after)) break;
    const eol = str.indexOf('\n', after);
    if (eol < 0 || eol >= end) break;
    partStart = eol + 1;
    pos = partStart;
  }
  return ranges;
}

/**
 * The multipart is its two parts and nothing else, for every parser: two delimiters then the closing one (or the
 * end), each alone on its line. A third part, a part after the closing delimiter, or a line that only starts like
 * the delimiter would be shown by one parser and not seen by another.
 */
function onlyTwoParts(str: string, start: number, end: number, boundary: string): boolean {
  const delim = `--${boundary}`;
  const seen: string[] = [];
  for (let at = str.indexOf(delim, start); at >= 0 && at < end; at = str.indexOf(delim, at + 1)) {
    if (at !== start && str[at - 1] !== '\n') continue;
    const eol = str.indexOf('\n', at);
    const line = str.slice(at, eol < 0 || eol > end ? end : eol).replace(/[ \t\r]+$/, '');
    seen.push(line === delim ? 'part' : line === `${delim}--` ? 'close' : 'other');
    if (seen.length > 3) return false;
  }
  return /^part,part(?:,close)?$/.test(seen.join());
}

const ARMORED_MESSAGE = /-----BEGIN PGP MESSAGE-----[\s\S]*?-----END PGP MESSAGE-----/;
// Inline PGP is a body that IS an armored block: one quoted or pasted in the middle of ordinary mail is that
// mail's text, not an encrypted or signed message.
const WHOLE_ENCRYPTED = /^-----BEGIN PGP MESSAGE-----[\s\S]*?-----END PGP MESSAGE-----/;
const CLEARTEXT_SIGNED = /-----BEGIN PGP SIGNED MESSAGE-----[\s\S]*?-----END PGP SIGNATURE-----/;
const ARMORED_SIGNATURE = /-----BEGIN PGP SIGNATURE-----[\s\S]*?-----END PGP SIGNATURE-----/;

/** The body of a leaf part, as text, headers cut off (a PGP/MIME part is 7-bit). */
function bodyOf(str: string, e: Entity): string {
  return str.slice(e.bodyStart, e.end);
}

export type Analyzed =
  | { kind: 'encrypted'; armored: string }
  | { kind: 'signed'; signedBytes: Uint8Array; signature: string }
  | { kind: 'inlineEncrypted'; armored: string }
  | { kind: 'inlineSigned'; cleartext: string }
  | { kind: 'partlySigned' };

const lower = (v: string | undefined) => (v ?? '').toLowerCase();

function findPgpMime(str: string, node: Entity): Analyzed | null {
  const boundary = node.params.boundary;
  if (!boundary) return null;
  const protocol = lower(node.params.protocol);
  if (node.type === 'multipart/encrypted' && protocol === 'application/pgp-encrypted') {
    const parts = splitMultipart(str, node.bodyStart, node.end, boundary);
    const second = parts[1];
    if (!second) return null;
    const m = ARMORED_MESSAGE.exec(bodyOf(str, readEntity(str, second[0], second[1])));
    return m ? { kind: 'encrypted', armored: m[0] } : null;
  }
  if (node.type === 'multipart/signed' && protocol === 'application/pgp-signature') {
    const parts = splitMultipart(str, node.bodyStart, node.end, boundary);
    const [first, second] = parts;
    if (!first || !second) return null;
    const sigPart = readEntity(str, second[0], second[1]);
    const sig = ARMORED_SIGNATURE.exec(bodyOf(str, sigPart));
    if (!sig) return null;
    const whole =
      node.sure &&
      onlyTwoParts(str, node.bodyStart, node.end, boundary) &&
      sigPart.sure &&
      sigPart.type === 'application/pgp-signature' &&
      bodyOf(str, sigPart).trim() === sig[0];
    if (!whole) return { kind: 'partlySigned' };
    return {
      kind: 'signed',
      signedBytes: binaryToBytes(str.slice(first[0], first[1]).replace(/\r?\n/g, '\r\n')),
      signature: sig[0],
    };
  }
  return null;
}

/**
 * The OpenPGP content of a message's raw source, or null. Only a signature over everything the reader shows can
 * say the message is signed; one over a part (a list footer added after it, a third part beside it, a signed block
 * quoted in a reply) says nothing about the rest, so it is `partlySigned`. In doubt about what is shown, too.
 */
export async function analyzeRaw(raw: Uint8Array): Promise<Analyzed | null> {
  const str = bytesToBinary(raw);
  const root = readEntity(str, 0, str.length);
  const top = findPgpMime(str, root);
  if (top) return top;
  if (root.type === 'multipart/mixed' && root.params.boundary) {
    const first = splitMultipart(str, root.bodyStart, root.end, root.params.boundary)[0];
    const inner = first ? findPgpMime(str, readEntity(str, first[0], first[1])) : null;
    if (inner?.kind === 'signed' || inner?.kind === 'partlySigned') return { kind: 'partlySigned' };
  }
  const parsed = await (await postalMime()).parse(raw);
  const text = (parsed.text ?? '').trim();
  const enc = WHOLE_ENCRYPTED.exec(text);
  if (enc) return { kind: 'inlineEncrypted', armored: enc[0] };
  const sig = CLEARTEXT_SIGNED.exec(text);
  if (sig) {
    // Signed only when the signed text is all the reader shows: no HTML alternative, no other part.
    const whole =
      root.sure &&
      root.type === 'text/plain' &&
      sig.index === 0 &&
      sig[0].length === text.length &&
      !parsed.html &&
      parsed.attachments.length === 0;
    return whole ? { kind: 'inlineSigned', cleartext: sig[0] } : { kind: 'partlySigned' };
  }
  return null;
}

/**
 * Whether an inline signed block shows lines its signature does not cover: the headers of the signature's armor
 * (`Comment:`, `Version:`), which anyone can write.
 */
export function hasArmorHeaders(cleartext: string): boolean {
  const armor = cleartext.slice(cleartext.lastIndexOf('-----BEGIN PGP SIGNATURE-----'));
  return /^[^\n]*\n[ \t]*\S/.test(armor);
}

/** The addresses the message was delivered to, from its own headers, for choosing a key. */
export function deliveryAddresses(raw: Uint8Array): string[] {
  const str = bytesToBinary(raw.subarray(0, 64 * 1024));
  const end = str.search(/\r?\n\r?\n/);
  const head = (end < 0 ? str : str.slice(0, end)).replace(/\r?\n[ \t]+/g, ' ');
  const out = new Set<string>();
  for (const line of head.split(/\r?\n/)) {
    const m = /^(to|cc|delivered-to|x-original-to):(.*)$/i.exec(line);
    if (!m) continue;
    for (const a of (m[2] ?? '').matchAll(/[^\s<>,;:"]+@[^\s<>,;:"]+/g)) out.add(a[0].toLowerCase());
  }
  return [...out];
}

const looksLikeMime = (bytes: Uint8Array): boolean => {
  const head = bytesToBinary(bytes.subarray(0, 4096));
  return (
    /^(?:[!-9;-~]+:[^\r\n]*\r?\n(?:[ \t][^\r\n]*\r?\n)*)+\r?\n/.test(head) && /^content-type:/im.test(head)
  );
};

export type Opened = {
  text: string;
  subject: string | null;
  attachments: Array<{ filename: string; mimeType: string; bytes: Uint8Array }>;
  /** The decrypted entity is itself multipart/signed: what to verify (sign, then encrypt). */
  signed: { signedBytes: Uint8Array; signature: string } | null;
  /** It holds a signature that covers a part of it only. */
  partlySigned: boolean;
};

const BLOCKS = 'p,div,li,tr,h1,h2,h3,h4,blockquote,table';

/** An HTML body as text, through an inert document: nothing runs, nothing loads, and no markup is kept. */
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const br of doc.body.querySelectorAll('br')) br.replaceWith('\n');
  for (const el of doc.body.querySelectorAll(BLOCKS)) el.after('\n');
  return (doc.body.textContent ?? '')
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * What a decrypted message shows: its text (never its HTML: the plaintext is not sanitized by the server, so it
 * is only ever put on the page as text), its files and its protected Subject. A PGP/MIME plaintext is a MIME
 * entity; an inline one is text.
 */
export async function openPlaintext(data: Uint8Array): Promise<Opened> {
  if (!looksLikeMime(data)) {
    return {
      text: new TextDecoder('utf-8', { fatal: false }).decode(data),
      subject: null,
      attachments: [],
      signed: null,
      partlySigned: false,
    };
  }
  const inner = await analyzeRaw(data);
  const parsed = await (await postalMime()).parse(data);
  const text = parsed.text?.trim() ? parsed.text : parsed.html ? htmlToText(parsed.html) : '';
  return {
    text,
    subject: parsed.subject ?? null,
    attachments: parsed.attachments.map((a) => ({
      filename: a.filename ?? 'attachment',
      mimeType: a.mimeType,
      bytes:
        typeof a.content === 'string'
          ? new TextEncoder().encode(a.content)
          : new Uint8Array(a.content as ArrayBuffer),
    })),
    signed: inner?.kind === 'signed' ? { signedBytes: inner.signedBytes, signature: inner.signature } : null,
    partlySigned: inner?.kind === 'partlySigned',
  };
}
