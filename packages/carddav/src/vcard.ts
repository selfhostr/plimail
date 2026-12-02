// vCard 3.0 (RFC 2426) and 4.0 (RFC 6350) reading and writing for cards pulled from a CardDAV server.
//
// A card goes back to the server it came from, where other clients keep their own fields. So
// everything this model does not read is kept verbatim in `extra` and written back unchanged: an
// edit made here must never drop a birthday or an address another client stored.

export type VCardVersion = '3.0' | '4.0';

/** An email address or phone number. `types` are lowercased (`work`, `cell`, ...), `pref` aside. */
export type ContactValue = {
  value: string;
  types: string[];
  pref: boolean;
  /** The group prefix (`item1` in `item1.EMAIL`), which ties the value to a label stored apart. */
  group?: string;
};

export type ContactName = {
  family: string;
  given: string;
  additional: string;
  prefixes: string;
  suffixes: string;
};

export type ContactPhoto =
  | { kind: 'uri'; uri: string }
  | { kind: 'inline'; mediaType: string; base64: string };

export type Contact = {
  version: VCardVersion;
  uid: string | null;
  formattedName: string;
  name: ContactName | null;
  emails: ContactValue[];
  phones: ContactValue[];
  organization: { name: string; units: string[] } | null;
  photo: ContactPhoto | null;
  categories: string[];
  /** Unfolded content lines of every property not read above, in their original order. */
  extra: string[];
};

export class VCardParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VCardParseError';
  }
}

// ── Content lines ────────────────────────────────────────────────────────────

type ContentLine = { group: string | null; name: string; params: Map<string, string[]>; value: string };

/** A line break followed by a space or a tab continues the previous line. */
export function unfold(raw: string): string[] {
  return raw
    .replace(/\r\n|\r/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')
    .filter((l) => l.trim() !== '');
}

// name;param=a,"b;c";param2=x:value. Quoted parameter values may hold ':' and ';'.
function parseLine(line: string): ContentLine | null {
  let i = 0;
  let quoted = false;
  const segments: string[] = [];
  let start = 0;
  for (; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === ';') {
      segments.push(line.slice(start, i));
      start = i + 1;
    } else if (!quoted && ch === ':') break;
  }
  if (i >= line.length) return null;
  segments.push(line.slice(start, i));
  const [fullName = '', ...rawParams] = segments;
  const dot = fullName.lastIndexOf('.');
  const group = dot > 0 ? fullName.slice(0, dot) : null;
  const name = fullName.slice(dot + 1).toUpperCase();
  if (!name) return null;
  const params = new Map<string, string[]>();
  for (const raw of rawParams) {
    const eq = raw.indexOf('=');
    // vCard 2.1 writes bare types: TEL;CELL:...
    const key = (eq < 0 ? 'TYPE' : raw.slice(0, eq)).toUpperCase();
    const values = splitParamValues(eq < 0 ? raw : raw.slice(eq + 1));
    params.set(key, [...(params.get(key) ?? []), ...values]);
  }
  return { group, name, params, value: line.slice(i + 1) };
}

function splitParamValues(raw: string): string[] {
  const out: string[] = [];
  let current = '';
  let quoted = false;
  for (const ch of raw) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) {
      out.push(current);
      current = '';
    } else current += ch;
  }
  out.push(current);
  return out.filter((v) => v !== '');
}

/** Splits on separators that are not escaped with a backslash, leaving the escapes in place. */
function splitUnescaped(value: string, sep: ',' | ';'): string[] {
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

export function unescapeText(value: string): string {
  return value.replace(/\\([\\,;nN])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

// Every line break the parser splits on (CRLF, lone CR, lone LF) becomes `\n`: a raw CR left in a value
// would start a new property for the reader (`FN:Ann\rEMAIL:...`).
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

// ── Reading ──────────────────────────────────────────────────────────────────

function typesAndPref(params: Map<string, string[]>): { types: string[]; pref: boolean } {
  const all = (params.get('TYPE') ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
  const types = all.filter((t) => t !== 'pref' && t !== 'internet');
  const pref = all.includes('pref') || (params.get('PREF') ?? []).some((p) => p.trim() === '1');
  return { types: [...new Set(types)], pref };
}

const URI_RE = /^[a-z][a-z0-9+.-]*:/i;

function readPhoto(line: ContentLine): ContactPhoto | null {
  const value = line.value.trim();
  const encoding = (line.params.get('ENCODING')?.[0] ?? '').toLowerCase();
  if (encoding === 'b' || encoding === 'base64') {
    const declared = (line.params.get('TYPE')?.[0] ?? '').trim().toLowerCase();
    const mediaType = declared.includes('/') ? declared : `image/${declared || 'jpeg'}`;
    return { kind: 'inline', mediaType, base64: value.replace(/\s+/g, '') };
  }
  // Values are escaped like text by many writers, Radicale among them (`data:image/png\;base64\,...`).
  const uri = value.replace(/\\([\\,;])/g, '$1');
  const data = /^data:([^;,]*)(;[^,]*)?,(.*)$/is.exec(uri);
  if (data) {
    if (!/;base64/i.test(data[2] ?? '')) return { kind: 'uri', uri };
    return {
      kind: 'inline',
      mediaType: (data[1] || 'image/jpeg').toLowerCase(),
      base64: (data[3] ?? '').replace(/\s+/g, ''),
    };
  }
  return URI_RE.test(uri) ? { kind: 'uri', uri } : null;
}

/** Reads the first vCard in `raw`. Throws VCardParseError when there is none. */
export function parseVCard(raw: string): Contact {
  const lines = unfold(raw);
  const begin = lines.findIndex((l) => /^BEGIN:VCARD\s*$/i.test(l));
  if (begin < 0) throw new VCardParseError('No BEGIN:VCARD');
  const end = lines.findIndex((l, i) => i > begin && /^END:VCARD\s*$/i.test(l));
  if (end < 0) throw new VCardParseError('No END:VCARD');

  const contact: Contact = {
    version: '3.0',
    uid: null,
    formattedName: '',
    name: null,
    emails: [],
    phones: [],
    organization: null,
    photo: null,
    categories: [],
    extra: [],
  };
  let haveFn = false;
  for (const text of lines.slice(begin + 1, end)) {
    const line = parseLine(text);
    if (!line) {
      contact.extra.push(text);
      continue;
    }
    const group = line.group ? { group: line.group } : {};
    switch (line.name) {
      case 'VERSION':
        contact.version = line.value.trim() === '4.0' ? '4.0' : '3.0';
        continue;
      case 'UID':
        if (contact.uid !== null) break;
        contact.uid = unescapeText(line.value.trim()) || null;
        continue;
      case 'FN':
        if (haveFn) break;
        haveFn = true;
        contact.formattedName = unescapeText(line.value).trim();
        continue;
      case 'N': {
        if (contact.name) break;
        const [family = '', given = '', additional = '', prefixes = '', suffixes = ''] = splitUnescaped(
          line.value,
          ';',
        ).map((part) => unescapeText(part).trim());
        contact.name = { family, given, additional, prefixes, suffixes };
        continue;
      }
      case 'EMAIL': {
        const value = line.value.trim().replace(/^mailto:/i, '');
        if (!value) continue;
        contact.emails.push({ value: unescapeText(value), ...typesAndPref(line.params), ...group });
        continue;
      }
      case 'TEL': {
        const value = unescapeText(line.value.trim().replace(/^tel:/i, ''));
        if (!value) continue;
        contact.phones.push({ value, ...typesAndPref(line.params), ...group });
        continue;
      }
      case 'ORG': {
        if (contact.organization) break;
        const [name = '', ...units] = splitUnescaped(line.value, ';').map((p) => unescapeText(p).trim());
        contact.organization = { name, units: units.filter(Boolean) };
        continue;
      }
      case 'PHOTO': {
        if (contact.photo) break;
        const photo = readPhoto(line);
        if (!photo) break;
        contact.photo = photo;
        continue;
      }
      case 'CATEGORIES':
        for (const cat of splitUnescaped(line.value, ',')) {
          const name = unescapeText(cat).trim();
          if (name && !contact.categories.includes(name)) contact.categories.push(name);
        }
        continue;
    }
    contact.extra.push(text);
  }
  return contact;
}

// ── Writing ──────────────────────────────────────────────────────────────────

/** Folds a content line at 75 octets without splitting a UTF-8 sequence. */
export function foldLine(line: string): string {
  const out: string[] = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    // The first line holds 75 octets; continuation lines hold 74 after their leading space.
    if (size + bytes > (out.length ? 74 : 75)) {
      out.push(current);
      current = '';
      size = 0;
    }
    current += ch;
    size += bytes;
  }
  out.push(current);
  return out.join('\r\n ');
}

function paramValue(v: string): string {
  return /[:;,]/.test(v) ? `"${v.replace(/"/g, '')}"` : v;
}

function valueLine(name: string, v: ContactValue, version: VCardVersion, value: string): string {
  const params: string[] = [];
  const types = v.types.filter((t) => t && t !== 'pref');
  if (version === '3.0') {
    const all = v.pref ? [...types, 'pref'] : types;
    if (all.length) params.push(`TYPE=${all.map(paramValue).join(',')}`);
  } else {
    if (types.length) params.push(`TYPE=${types.map(paramValue).join(',')}`);
    if (v.pref) params.push('PREF=1');
  }
  const prefix = v.group ? `${v.group}.` : '';
  return `${prefix}${name}${params.map((p) => `;${p}`).join('')}:${value}`;
}

function photoLine(photo: ContactPhoto, version: VCardVersion): string {
  if (photo.kind === 'uri') return version === '3.0' ? `PHOTO;VALUE=uri:${photo.uri}` : `PHOTO:${photo.uri}`;
  // RFC 6350 3.4 has every comma escaped, single values included. Radicale cuts the photo at an
  // unescaped one, and readers that do not unescape a URI are rarer than servers that mangle it.
  if (version === '4.0') return `PHOTO:data:${photo.mediaType};base64\\,${photo.base64}`;
  const sub = photo.mediaType.replace(/^image\//, '').toUpperCase();
  return `PHOTO;ENCODING=b;TYPE=${paramValue(sub)}:${photo.base64}`;
}

function fallbackName(contact: Contact): string {
  const n = contact.name;
  const fromName = n
    ? [n.prefixes, n.given, n.additional, n.family, n.suffixes].filter(Boolean).join(' ')
    : '';
  return fromName || contact.organization?.name || contact.emails[0]?.value || '';
}

/** Writes `contact` as a vCard of its `version`, CRLF line endings, folded at 75 octets. */
export function serializeVCard(contact: Contact): string {
  const v = contact.version;
  const lines = ['BEGIN:VCARD', `VERSION:${v}`];
  if (contact.uid) lines.push(`UID:${v === '4.0' ? contact.uid : escapeText(contact.uid)}`);
  lines.push(`FN:${escapeText(contact.formattedName || fallbackName(contact))}`);
  // N is required in 3.0 and optional in 4.0.
  const n = contact.name;
  if (n || v === '3.0') {
    const parts = n ? [n.family, n.given, n.additional, n.prefixes, n.suffixes] : ['', '', '', '', ''];
    lines.push(`N:${parts.map(escapeText).join(';')}`);
  }
  const org = contact.organization;
  if (org && (org.name || org.units.length)) {
    lines.push(`ORG:${[org.name, ...org.units].map(escapeText).join(';')}`);
  }
  for (const email of contact.emails) lines.push(valueLine('EMAIL', email, v, escapeText(email.value)));
  for (const phone of contact.phones) lines.push(valueLine('TEL', phone, v, escapeText(phone.value)));
  if (contact.photo) lines.push(photoLine(contact.photo, v));
  if (contact.categories.length) lines.push(`CATEGORIES:${contact.categories.map(escapeText).join(',')}`);
  lines.push(...contact.extra);
  lines.push('END:VCARD');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

/** A new contact with no fields set beyond `uid`, to fill in and serialize. */
export function emptyContact(uid: string, version: VCardVersion = '3.0'): Contact {
  return {
    version,
    uid,
    formattedName: '',
    name: null,
    emails: [],
    phones: [],
    organization: null,
    photo: null,
    categories: [],
    extra: [],
  };
}
