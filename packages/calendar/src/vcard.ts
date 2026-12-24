// vCard reading and writing for the contacts API and the CardDAV server (specs/api/contacts.md).
//
// Reading accepts vCard 2.1, 3.0 (RFC 2426) and 4.0 (RFC 6350): folded lines, group prefixes
// (`item1.EMAIL`), quoted parameters and escaped values. Writing produces vCard 3.0, which every
// CardDAV client reads, folded at 75 octets.
//
// The group and category handling (KIND, MEMBER, CATEGORIES, generateGroupVCard) is ported from the
// old backend's utils/vcard.js, partly reused; the rest of that file is rewritten here from the spec.

import { Buffer } from 'node:buffer';

export type ContactEmail = { value: string; type: string; primary: boolean };
export type ContactPhone = { value: string; type: string };

export type ParsedVCard = {
  uid: string | null;
  displayName: string | null;
  firstName: string | null;
  lastName: string | null;
  emails: ContactEmail[];
  phones: ContactPhone[];
  organization: string | null;
  notes: string | null;
  /** A `data:` URI with an allowed image type, or null. */
  photoData: string | null;
  kind: 'individual' | 'group';
  members: string[];
  categories: string[];
};

// ── Lines ────────────────────────────────────────────────────────────────────

type ContentLine = { name: string; params: Map<string, string[]>; value: string };

/** Joins folded lines: a line break followed by a space or a tab continues the previous line. */
export function unfoldVCard(raw: string): string {
  return raw.replace(/\r?\n[ \t]/g, '');
}

// Splits `NAME;P=a,"b;c";Q=d:value` at the first colon outside double quotes.
function readLine(line: string): ContentLine | null {
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ':' && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const head = splitOutsideQuotes(line.slice(0, colon), ';');
  const fullName = (head[0] ?? '').trim().toUpperCase();
  const name = fullName.slice(fullName.lastIndexOf('.') + 1);
  if (!name) return null;
  const params = new Map<string, string[]>();
  for (const raw of head.slice(1)) {
    const eq = raw.indexOf('=');
    // vCard 2.1 writes a bare type: `TEL;WORK;VOICE:...`.
    const key = (eq < 0 ? 'TYPE' : raw.slice(0, eq)).trim().toUpperCase();
    const values = splitOutsideQuotes(eq < 0 ? raw : raw.slice(eq + 1), ',')
      // RFC 6350 also lists values inside quotes: TYPE="work,voice".
      .flatMap((v) =>
        v
          .trim()
          .replace(/^"(.*)"$/, '$1')
          .split(','),
      )
      .map((v) => v.trim())
      .filter(Boolean);
    const known = params.get(key);
    if (known) for (const v of values) known.push(v);
    else params.set(key, values);
  }
  return { name, params, value: line.slice(colon + 1) };
}

function splitOutsideQuotes(s: string, sep: string): string[] {
  const out: string[] = [];
  let quoted = false;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') quoted = !quoted;
    else if (s[i] === sep && !quoted) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

/** Splits a structured value (N, ORG) at the separators that are not escaped. */
function splitUnescaped(value: string, sep: ';' | ','): string[] {
  const out: string[] = [];
  let current = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length) {
      current += ch + value[i + 1];
      i++;
    } else if (ch === sep) {
      out.push(current);
      current = '';
    } else current += ch;
  }
  out.push(current);
  return out;
}

/** Undoes the text escapes of RFC 6350 3.4 in one pass, so `\\n` stays a backslash and an n. */
export function unescapeVCardText(value: string): string {
  return value.replace(/\\([\\;,:nN])/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch));
}

/** Escapes a text value: backslash, comma, semicolon and line breaks. */
export function escapeVCardText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\\;,]/g, (ch) => `\\${ch}`)
    .replace(/\n/g, '\\n');
}

// A parameter value cannot be escaped in vCard 3.0, so what would end it is dropped.
const paramValue = (value: string): string => value.replace(/[\r\n;:,"]/g, '');

/** Folds a line at 75 octets without splitting a UTF-8 sequence; continuation lines start with a space. */
export function foldVCardLine(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return `${line}\r\n`;
  const pieces: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + (pieces.length ? 74 : 75), bytes.length);
    while (end < bytes.length && end > start && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
    pieces.push(bytes.subarray(start, end).toString('utf8'));
    start = end;
  }
  return `${pieces.join('\r\n ')}\r\n`;
}

// ── Photos ───────────────────────────────────────────────────────────────────

const ALLOWED_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const PHOTO_TYPE_NAMES: Record<string, string> = {
  JPEG: 'image/jpeg',
  JPG: 'image/jpeg',
  PNG: 'image/png',
  GIF: 'image/gif',
  WEBP: 'image/webp',
};

/**
 * The Content-Type a stored photo is served with. The photo route answers on the app's own origin,
 * so only plain raster types pass; anything else (SVG, HTML, a typo) is served as JPEG, which the
 * browser sniffs from the bytes when it is a real image and refuses otherwise.
 */
export function photoContentType(declared: string | null | undefined): string {
  const type = String(declared ?? '')
    .trim()
    .toLowerCase();
  return ALLOWED_PHOTO_TYPES.has(type) ? type : 'image/jpeg';
}

function photoFrom(line: ContentLine): string | null {
  const value = line.value.trim();
  if (!value) return null;
  const data = /^data:([^;,]*)(.*)$/is.exec(value);
  if (data) return `data:${photoContentType(data[1])}${data[2]}`;
  // Base64 has no colon, so this is a URI: a remote photo would make every viewer's browser, or
  // this server, call a third party. It is dropped.
  if (value.includes(':')) return null;
  const declared = [...(line.params.get('TYPE') ?? []), ...(line.params.get('MEDIATYPE') ?? [])]
    .map((t) => t.toUpperCase().replace(/^IMAGE\//, ''))
    .find((t) => t in PHOTO_TYPE_NAMES);
  return `data:${PHOTO_TYPE_NAMES[declared ?? 'JPEG']};base64,${value.replace(/\s+/g, '')}`;
}

/**
 * A stored `photo_data` as bytes to serve: a base64 `data:` URI, or bare base64 read as JPEG.
 * Null for a malformed data URI (the photo route answers 404).
 */
export function decodePhoto(photoData: string | null | undefined): { type: string; bytes: Buffer } | null {
  if (!photoData) return null;
  if (!photoData.startsWith('data:')) {
    const bytes = Buffer.from(photoData, 'base64');
    return bytes.length ? { type: 'image/jpeg', bytes } : null;
  }
  const m = /^data:([^;,]*)((?:;[^;,]*)*?);base64,([A-Za-z0-9+/=\s]*)$/i.exec(photoData);
  if (!m) return null;
  const bytes = Buffer.from(m[3] ?? '', 'base64');
  return bytes.length ? { type: photoContentType(m[1]), bytes } : null;
}

// ── Reading ──────────────────────────────────────────────────────────────────

const IGNORED_TYPES = new Set(['pref', 'internet', 'x400']);

function typeOf(line: ContentLine): string {
  const type = (line.params.get('TYPE') ?? []).map((t) => t.toLowerCase()).find((t) => !IGNORED_TYPES.has(t));
  return type || 'other';
}

const textValue = (line: ContentLine): string => unescapeVCardText(line.value).trim();
const orNull = (s: string | undefined): string | null => (s ? s : null);

/** The fields Plimail keeps of a vCard. Unknown properties are ignored; the card itself is stored verbatim. */
export function parseVCard(raw: string | null | undefined): ParsedVCard {
  const card: ParsedVCard = {
    uid: null,
    displayName: null,
    firstName: null,
    lastName: null,
    emails: [],
    phones: [],
    organization: null,
    notes: null,
    photoData: null,
    kind: 'individual',
    members: [],
    categories: [],
  };
  for (const text of unfoldVCard(raw ?? '').split(/\r?\n/)) {
    const line = readLine(text.trim());
    if (!line) continue;
    switch (line.name) {
      case 'UID':
        card.uid = textValue(line);
        break;
      case 'FN':
        card.displayName = orNull(textValue(line));
        break;
      case 'N': {
        const [last, first] = splitUnescaped(line.value, ';').map((p) => unescapeVCardText(p).trim());
        card.lastName = orNull(last);
        card.firstName = orNull(first);
        break;
      }
      case 'EMAIL': {
        const value = textValue(line)
          .replace(/^mailto:/i, '')
          .toLowerCase();
        if (value) card.emails.push({ value, type: typeOf(line), primary: card.emails.length === 0 });
        break;
      }
      case 'TEL': {
        const value = textValue(line);
        if (value) card.phones.push({ value, type: typeOf(line) });
        break;
      }
      case 'ORG':
        card.organization = orNull(unescapeVCardText(splitUnescaped(line.value, ';')[0] ?? '').trim());
        break;
      case 'NOTE':
        card.notes = orNull(textValue(line));
        break;
      case 'PHOTO':
        card.photoData = photoFrom(line);
        break;
      // RFC 6350 KIND:group with MEMBER; Apple's vCard 3.0 spelling is X-ADDRESSBOOKSERVER-*.
      case 'KIND':
      case 'X-ADDRESSBOOKSERVER-KIND':
        if (textValue(line).toLowerCase() === 'group') card.kind = 'group';
        break;
      case 'MEMBER':
      case 'X-ADDRESSBOOKSERVER-MEMBER': {
        const member = textValue(line).replace(/^(urn:uuid:|uid:)/i, '');
        if (member) card.members.push(member);
        break;
      }
      case 'CATEGORIES':
        // A comma separates categories; \, is a comma inside one, so split before unescaping.
        for (const part of line.value.split(/(?<!\\),/)) {
          const cat = unescapeVCardText(part).trim();
          if (cat) card.categories.push(cat);
        }
        break;
    }
  }
  return card;
}

// ── Writing ──────────────────────────────────────────────────────────────────

export type VCardContact = {
  uid: string;
  displayName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  emails?: { value?: string | null; type?: string | null }[];
  phones?: { value?: string | null; type?: string | null }[];
  organization?: string | null;
  notes?: string | null;
  categories?: string[];
};

/**
 * A vCard 3.0 for a contact edited on the web. FN falls back to the name, then to the first
 * address, as vCard requires one. No PHOTO: a web edit never carries one (contacts.update).
 */
export function generateVCard(contact: VCardContact): string {
  const emails = contact.emails ?? [];
  const phones = contact.phones ?? [];
  const name = [contact.firstName, contact.lastName].filter(Boolean).join(' ');
  const fn = contact.displayName || name || emails[0]?.value || '';
  const lines = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `UID:${escapeVCardText(contact.uid)}`,
    `FN:${escapeVCardText(fn)}`,
  ];
  if (contact.firstName || contact.lastName) {
    lines.push(`N:${escapeVCardText(contact.lastName ?? '')};${escapeVCardText(contact.firstName ?? '')};;;`);
  }
  for (const e of emails) {
    lines.push(
      `EMAIL;TYPE=${paramValue((e.type || 'other').toUpperCase())}:${escapeVCardText(e.value ?? '')}`,
    );
  }
  for (const p of phones) {
    lines.push(`TEL;TYPE=${paramValue((p.type || 'voice').toUpperCase())}:${escapeVCardText(p.value ?? '')}`);
  }
  if (contact.organization) lines.push(`ORG:${escapeVCardText(contact.organization)}`);
  if (contact.notes) lines.push(`NOTE:${escapeVCardText(contact.notes)}`);
  const categories = contact.categories ?? [];
  if (categories.length) lines.push(`CATEGORIES:${categories.map(escapeVCardText).join(',')}`);
  lines.push('END:VCARD');
  return lines.map(foldVCardLine).join('');
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A group card the way Apple Contacts and Nextcloud read it: vCard 4.0 with KIND:group and one
 * MEMBER:urn:uuid:<contact uid> per member (RFC 6350 6.1.4, 6.6.5). A member uid that is not a UUID
 * is written as a uid: URI, which parseVCard reads back. Contact groups are V1.1.
 */
export function generateGroupVCard({
  uid,
  name,
  memberUids = [],
}: {
  uid: string;
  name: string;
  memberUids?: string[];
}): string {
  const lines = [
    'BEGIN:VCARD',
    'VERSION:4.0',
    'KIND:group',
    `UID:${escapeVCardText(uid || '')}`,
    `FN:${escapeVCardText(name || '')}`,
    ...memberUids.map((m) => `MEMBER:${UUID_RE.test(m) ? 'urn:uuid:' : 'uid:'}${m}`),
    'END:VCARD',
  ];
  return lines.map(foldVCardLine).join('');
}
