// The MIME entity an encrypted or signed message carries (RFC 3156): built here, in the browser, because it is
// encrypted and signed here and the server only ever sees the ciphertext (or, for a signed message, the entity
// byte for byte). CRLF line ends throughout, every part 7-bit safe (quoted-printable text, base64 files), so
// nothing on the way rewrites it.
const CRLF = '\r\n';
const encoder = new TextEncoder();

function randomBoundary(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `=_pm_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** base64 in 76-character lines. */
export function base64Lines(bytes: Uint8Array): string {
  return (bytesToBase64(bytes).match(/.{1,76}/g) ?? ['']).join(CRLF);
}

const hex = (b: number) => `=${b.toString(16).toUpperCase().padStart(2, '0')}`;

/** Quoted-printable (RFC 2045 6.7) of UTF-8 text, lines at most 76 characters, line breaks CRLF. */
export function quotedPrintable(text: string): string {
  return text
    .replace(/\r\n|\r|\n/g, '\n')
    .split('\n')
    .map((line) => {
      const bytes = encoder.encode(line);
      let out = '';
      let cur = '';
      bytes.forEach((b, i) => {
        const last = i === bytes.length - 1;
        let enc: string;
        if ((b === 0x20 || b === 0x09) && last) enc = hex(b);
        else if ((b >= 33 && b <= 126 && b !== 61) || b === 0x20 || b === 0x09) enc = String.fromCharCode(b);
        else enc = hex(b);
        // Never at the very start of a line: a leading "From " or "." can be mangled in transit.
        if (cur.length === 0 && (enc === '.' || enc === 'F')) enc = hex(b);
        if (cur.length + enc.length > 75) {
          out += `${cur}=${CRLF}`;
          cur = '';
        }
        cur += enc;
      });
      return out + cur;
    })
    .join(CRLF);
}

const needsEncoding = (s: string) => /[^\x20-\x7e]/.test(s);

/** A header value as RFC 2047 encoded-words when it is not plain ASCII. */
export function encodeHeaderWord(value: string): string {
  const s = value.replace(/[\r\n]+/g, ' ');
  if (!needsEncoding(s)) return s;
  const words: string[] = [];
  let chunk = '';
  for (const ch of s) {
    if (encoder.encode(chunk + ch).length > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${bytesToBase64(encoder.encode(w))}?=`).join(`${CRLF} `);
}

export type Address = { name?: string | null; email: string };

/** "Name <addr>" with the name quoted or encoded as needed. */
export function formatAddress({ name, email }: Address): string {
  const addr = email.replace(/[\r\n<>]/g, '');
  if (!name) return addr;
  const n = name.replace(/[\r\n]/g, ' ');
  const shown = needsEncoding(n) ? encodeHeaderWord(n) : `"${n.replace(/["\\]/g, '\\$&')}"`;
  return `${shown} <${addr}>`;
}

function quotedParam(name: string, value: string): string {
  const v = value.replace(/[\r\n]/g, ' ');
  if (!needsEncoding(v) && !/["\\]/.test(v)) return `${name}="${v}"`;
  // RFC 2231 for readers that follow it.
  const pct = Array.from(encoder.encode(v), (b) =>
    /[A-Za-z0-9!#$&+.^_`|~-]/.test(String.fromCharCode(b))
      ? String.fromCharCode(b)
      : `%${b.toString(16).toUpperCase().padStart(2, '0')}`,
  ).join('');
  return `${name}*=UTF-8''${pct}`;
}

function textPart(type: string, text: string): string {
  return [
    `Content-Type: ${type}; charset=utf-8`,
    'Content-Transfer-Encoding: quoted-printable',
    '',
    quotedPrintable(text),
  ].join(CRLF);
}

export type FilePart = {
  filename: string;
  mimeType: string;
  data: Uint8Array;
  contentId?: string | null;
  inline?: boolean;
};

function filePart({ filename, mimeType, data, contentId = null, inline = false }: FilePart): string {
  const type = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(mimeType)
    ? mimeType
    : 'application/octet-stream';
  const name = filename || 'attachment';
  return [
    `Content-Type: ${type};${CRLF} ${quotedParam('name', name)}`,
    `Content-Disposition: ${inline ? 'inline' : 'attachment'};${CRLF} ${quotedParam('filename', name)}`,
    'Content-Transfer-Encoding: base64',
    ...(contentId ? [`Content-ID: <${contentId.replace(/[<>\r\n]/g, '')}>`] : []),
    '',
    base64Lines(data),
  ].join(CRLF);
}

function multipart(subtype: string, parts: string[], extraParams = '') {
  const boundary = randomBoundary();
  return {
    header: `Content-Type: multipart/${subtype};${CRLF} boundary="${boundary}"${extraParams}`,
    body: `${parts.map((p) => `--${boundary}${CRLF}${p}${CRLF}`).join('')}--${boundary}--`,
  };
}

/** `data:` images in the HTML become multipart/related parts referred to by cid:, as the server does. */
export function extractDataImages(html: string): { html: string; images: FilePart[] } {
  const images: FilePart[] = [];
  let n = 0;
  const out = html.replace(
    /(<img\b[^>]*?\bsrc\s*=\s*)(["'])data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)\2/gi,
    (_m, pre: string, q: string, type: string, b64: string) => {
      const bytes = Uint8Array.from(atob(b64.replace(/\s+/g, '')), (c) => c.charCodeAt(0));
      const id = `img${++n}.${randomBoundary().slice(5, 17)}@plimail`;
      images.push({
        filename: `image${n}.${(type.split('/')[1] ?? 'png').replace('+xml', '')}`,
        mimeType: type,
        data: bytes,
        contentId: id,
        inline: true,
      });
      return `${pre}${q}cid:${id}${q}`;
    },
  );
  return { html: out, images };
}

export type EntityInput = {
  html?: string | null;
  text?: string;
  attachments?: FilePart[];
  /** The protected headers (draft-ietf-lamps-header-protection): what a reader that supports them shows. */
  headers?: { from?: Address; to?: Address[]; cc?: Address[]; subject?: string } | null;
};

/** The whole entity, as text with CRLF line ends. */
export function buildMimeEntity({
  html = null,
  text = '',
  attachments = [],
  headers = null,
}: EntityInput): string {
  const textNode = textPart('text/plain', text);
  let bodyPart: string;
  if (html) {
    const { html: cidHtml, images } = extractDataImages(html);
    const alt = multipart('alternative', [textNode, textPart('text/html', cidHtml)]);
    const body = images.length
      ? multipart('related', [`${alt.header}${CRLF}${CRLF}${alt.body}`, ...images.map(filePart)])
      : alt;
    bodyPart = `${body.header}${CRLF}${CRLF}${body.body}`;
  } else {
    bodyPart = textNode;
  }
  const protectedHeaders = headers
    ? [
        ...(headers.from ? [`From: ${formatAddress(headers.from)}`] : []),
        ...(headers.to?.length ? [`To: ${headers.to.map(formatAddress).join(`,${CRLF} `)}`] : []),
        ...(headers.cc?.length ? [`Cc: ${headers.cc.map(formatAddress).join(`,${CRLF} `)}`] : []),
        `Subject: ${encodeHeaderWord(headers.subject ?? '')}`,
      ]
    : [];
  // multipart/mixed whenever there is anything next to the body, and always with protected headers, which
  // belong on a multipart.
  const mixed = multipart(
    'mixed',
    [bodyPart, ...attachments.map(filePart)],
    headers ? `;${CRLF} protected-headers="v1"` : '',
  );
  return [mixed.header, ...protectedHeaders, 'MIME-Version: 1.0', '', mixed.body, ''].join(CRLF);
}

export const entityBytes = (entity: string): Uint8Array => encoder.encode(entity);
