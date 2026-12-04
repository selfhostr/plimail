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
};

function params(value: string): { type: string; params: Record<string, string> } {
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
  for (const p of rest) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    const v = p.slice(eq + 1).trim();
    out[p.slice(0, eq).trim().toLowerCase()] = /^".*"$/s.test(v) ? v.slice(1, -1).replace(/\\(.)/g, '$1') : v;
  }
  return { type: first.trim().toLowerCase(), params: out };
}

/** The entity between `start` and `end`: its Content-Type and where its body starts. */
function readEntity(str: string, start: number, end: number): Entity {
  const sub = str.slice(start, end);
  const crlf = sub.indexOf('\r\n\r\n');
  const lf = sub.indexOf('\n\n');
  let headEnd = sub.length;
  let bodyOffset = sub.length;
  if (sub.startsWith('\r\n') || sub.startsWith('\n')) {
    headEnd = 0;
    bodyOffset = sub.startsWith('\r\n') ? 2 : 1;
  } else if (crlf >= 0 && (lf < 0 || crlf <= lf)) {
    headEnd = crlf;
    bodyOffset = crlf + 4;
  } else if (lf >= 0) {
    headEnd = lf;
    bodyOffset = lf + 2;
  }
  const unfolded = sub.slice(0, headEnd).replace(/\r?\n[ \t]+/g, ' ');
  const line = unfolded.split(/\r?\n/).find((l) => /^content-type:/i.test(l));
  const ct = params(line ? line.slice(line.indexOf(':') + 1) : 'text/plain');
  return { type: ct.type || 'text/plain', params: ct.params, start, end, bodyStart: start + bodyOffset };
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
    const sig = ARMORED_SIGNATURE.exec(bodyOf(str, readEntity(str, second[0], second[1])));
    if (!sig) return null;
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
 * say the message is signed; one over a part (a list footer added after it, a signed block quoted in a reply)
 * says nothing about the rest, so it is `partlySigned`.
 */
export async function analyzeRaw(raw: Uint8Array): Promise<Analyzed | null> {
  const str = bytesToBinary(raw);
  const root = readEntity(str, 0, str.length);
  const top = findPgpMime(str, root);
  if (top) return top;
  if (root.type === 'multipart/mixed' && root.params.boundary) {
    const first = splitMultipart(str, root.bodyStart, root.end, root.params.boundary)[0];
    if (first && findPgpMime(str, readEntity(str, first[0], first[1]))?.kind === 'signed') {
      return { kind: 'partlySigned' };
    }
  }
  const parsed = await (await postalMime()).parse(raw);
  const text = (parsed.text ?? '').trim();
  const enc = WHOLE_ENCRYPTED.exec(text);
  if (enc) return { kind: 'inlineEncrypted', armored: enc[0] };
  const sig = CLEARTEXT_SIGNED.exec(text);
  if (sig) {
    // Signed only when the signed text is all the reader shows: no HTML alternative, no other part.
    const whole =
      sig.index === 0 && sig[0].length === text.length && !parsed.html && parsed.attachments.length === 0;
    return whole ? { kind: 'inlineSigned', cleartext: sig[0] } : { kind: 'partlySigned' };
  }
  return null;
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
  };
}
