// What the routes do to a card: apply a write's fields onto the card as read (what Plimail does not model
// stays as it was), and what the detail reads beyond the list fields (photo, addresses, birthday, note).
// @plimail/carddav keeps ADR, BDAY and NOTE verbatim in `extra`: they are read and rewritten here, line by
// line, so every other property of the card goes back to the server untouched.
import { type Contact, type ContactValue, escapeText, parseVCard, unescapeText } from '@plimail/carddav';

type ValueInput = { value: string; types?: string[] | undefined; pref?: boolean | undefined };

export type ContactInput = {
  formattedName?: string | undefined;
  name?:
    | {
        family?: string | undefined;
        given?: string | undefined;
        additional?: string | undefined;
        prefixes?: string | undefined;
        suffixes?: string | undefined;
      }
    | null
    | undefined;
  emails?: ValueInput[] | undefined;
  phones?: ValueInput[] | undefined;
  organization?: string | null | undefined;
  categories?: string[] | undefined;
  addresses?: AddressInput[] | undefined;
  birthday?: string | null | undefined;
  note?: string | null | undefined;
  photo?: string | null | undefined;
};

type AddressInput = {
  street?: string | undefined;
  city?: string | undefined;
  region?: string | undefined;
  postalCode?: string | undefined;
  country?: string | undefined;
  types?: string[] | undefined;
};

export type ContactAddress = {
  street: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
  types: string[];
};

/** A write the route answers 400 to, with this message. */
export class ContactInputError extends Error {}

// A value that was already on the card keeps its group prefix, so a label stored apart (`item1.X-ABLabel`)
// stays tied to it.
function values(input: ValueInput[], previous: ContactValue[]): ContactValue[] {
  return input.map((v) => {
    const held = previous.find((p) => p.value.trim().toLowerCase() === v.value.trim().toLowerCase());
    return {
      value: v.value.trim(),
      types: [...new Set((v.types ?? held?.types ?? []).map((t) => t.toLowerCase()))],
      pref: v.pref ?? false,
      ...(held?.group ? { group: held.group } : {}),
    };
  });
}

/** The card with the fields of `input` set; a field left out keeps its value. */
export function applyInput(contact: Contact, input: ContactInput): Contact {
  const next: Contact = { ...contact };
  if (input.name === null) next.name = null;
  else if (input.name) {
    const was = contact.name ?? { family: '', given: '', additional: '', prefixes: '', suffixes: '' };
    next.name = {
      family: input.name.family ?? was.family,
      given: input.name.given ?? was.given,
      additional: input.name.additional ?? was.additional,
      prefixes: input.name.prefixes ?? was.prefixes,
      suffixes: input.name.suffixes ?? was.suffixes,
    };
  }
  if (input.emails) next.emails = values(input.emails, contact.emails);
  if (input.phones) next.phones = values(input.phones, contact.phones);
  if (input.organization === null || input.organization === '') next.organization = null;
  else if (input.organization !== undefined) {
    next.organization = { name: input.organization, units: contact.organization?.units ?? [] };
  }
  if (input.categories) next.categories = [...new Set(input.categories)];
  if (input.formattedName !== undefined) next.formattedName = input.formattedName;
  // The detail shows only some photos (inline, raster, small enough). A write that sends back what the detail
  // showed keeps the card's photo as it is: null removes only a photo the detail could show, and the shown
  // data URI is neither checked again nor rewritten.
  const shown = shownPhoto(contact);
  if (input.photo === null) {
    if (shown !== null) next.photo = null;
  } else if (input.photo !== undefined && input.photo.trim() !== shown) {
    next.photo = { kind: 'inline', ...photoInput(input.photo) };
  }
  next.extra = applyExtras(contact, input);
  // FN is required: with none given, it is built from the name, the organization or the first address.
  if (!next.formattedName) {
    const n = next.name;
    next.formattedName =
      (n ? [n.prefixes, n.given, n.additional, n.family, n.suffixes].filter(Boolean).join(' ') : '') ||
      next.organization?.name ||
      next.emails[0]?.value ||
      '';
  }
  return next;
}

/** True when the card has something to show: a name, an organization, an address or a number. */
export const hasContent = (c: Contact): boolean =>
  !!(c.formattedName || c.organization?.name || c.emails.length || c.phones.length);

const SAFE_PHOTO = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** The largest photo the detail returns, in base64 characters (about 384 KB of image); a larger one is null. */
export const PHOTO_MAX_BASE64 = 512 * 1024;

/**
 * The card's photo as a `data:` URI, only inline, of a raster type and at most PHOTO_MAX_BASE64: a remote
 * link is never followed.
 */
export function photoDataUri(vcard: string): string | null {
  let contact: Contact;
  try {
    contact = parseVCard(vcard);
  } catch {
    return null;
  }
  return shownPhoto(contact);
}

/** The photo the detail shows for this card, as photoDataUri, or null. */
function shownPhoto(contact: Contact): string | null {
  const photo = contact.photo;
  if (photo?.kind !== 'inline') return null;
  const type = photo.mediaType === 'image/jpg' ? 'image/jpeg' : photo.mediaType;
  if (photo.base64.length > PHOTO_MAX_BASE64) return null;
  if (!SAFE_PHOTO.has(type) || !/^[A-Za-z0-9+/=]+$/.test(photo.base64)) return null;
  return `data:${type};base64,${photo.base64}`;
}

// ── Photo input ──

const PHOTO_INPUT = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const PHOTO_REFUSED = `photo must be a data: URI of a PNG, JPEG, GIF or WebP image, at most ${PHOTO_MAX_BASE64} characters of base64`;

/** The first bytes each accepted type starts with: the declared type alone is not trusted. */
function magicMatches(type: string, head: Buffer): boolean {
  switch (type) {
    case 'image/png':
      return head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case 'image/jpeg':
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
    case 'image/gif':
      return /^GIF8[79]a/.test(head.subarray(0, 6).toString('latin1'));
    case 'image/webp':
      return (
        head.subarray(0, 4).toString('latin1') === 'RIFF' &&
        head.subarray(8, 12).toString('latin1') === 'WEBP'
      );
    default:
      return false;
  }
}

/** A photo given as a data URI, checked: raster type, size cap, first bytes. Throws ContactInputError. */
export function photoInput(uri: string): { mediaType: string; base64: string } {
  const m = PHOTO_INPUT.exec(uri.trim());
  if (!m || (m[2] as string).length > PHOTO_MAX_BASE64) throw new ContactInputError(PHOTO_REFUSED);
  const [, mediaType, base64] = m as unknown as [string, string, string];
  if (!magicMatches(mediaType, Buffer.from(base64.slice(0, 24), 'base64'))) {
    throw new ContactInputError(PHOTO_REFUSED);
  }
  return { mediaType, base64 };
}

// ── ADR, BDAY and NOTE, in `extra` ──

type ExtraLine = {
  group: string | null;
  name: string;
  types: string[];
  params: Map<string, string[]>;
  value: string;
};

/** Reads an unfolded content line: `group.NAME;param=a,"b";bare:value`. Null when it has no value. */
function readLine(text: string): ExtraLine | null {
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === ':' && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const head = text.slice(0, colon).split(';');
  const full = head[0] ?? '';
  const dot = full.lastIndexOf('.');
  const params = new Map<string, string[]>();
  for (const raw of head.slice(1)) {
    const eq = raw.indexOf('=');
    const key = (eq < 0 ? 'TYPE' : raw.slice(0, eq)).toUpperCase();
    const values = (eq < 0 ? raw : raw.slice(eq + 1))
      .split(',')
      .map((v) => v.replace(/"/g, '').trim())
      .filter(Boolean);
    params.set(key, [...(params.get(key) ?? []), ...values]);
  }
  const types = (params.get('TYPE') ?? []).map((t) => t.toLowerCase()).filter((t) => t !== 'pref');
  return {
    group: dot > 0 ? full.slice(0, dot) : null,
    name: full.slice(dot + 1).toUpperCase(),
    types: [...new Set(types)],
    params,
    value: text.slice(colon + 1),
  };
}

/** Splits on a separator not escaped with a backslash, then unescapes each part. */
function splitParts(value: string, sep: string): string[] {
  const out: string[] = [];
  let current = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] as string;
    if (ch === '\\' && i + 1 < value.length) {
      current += ch + value[i + 1];
      i++;
    } else if (ch === sep) {
      out.push(current);
      current = '';
    } else current += ch;
  }
  out.push(current);
  return out.map((p) => unescapeText(p).trim());
}

type ReadAddress = ContactAddress & { group: string | null; poBox: string; extended: string };

function readAddress(line: ExtraLine): ReadAddress {
  const [poBox = '', extended = '', street = '', city = '', region = '', postalCode = '', country = ''] =
    splitParts(line.value, ';');
  return { street, city, region, postalCode, country, types: line.types, group: line.group, poBox, extended };
}

/** `YYYY-MM-DD` or `--MM-DD` of a BDAY line, or null when it is no date (a text birthday, a bad value). */
function readBirthday(line: ExtraLine): string | null {
  if ((line.params.get('VALUE')?.[0] ?? '').toLowerCase() === 'text') return null;
  const v = line.value.trim();
  const noYear = /^--(\d{2})-?(\d{2})$/.exec(v);
  if (noYear) return validDate(null, noYear[1] as string, noYear[2] as string);
  const full = /^(\d{4})-?(\d{2})-?(\d{2})(?:T.*)?$/.exec(v);
  if (!full) return null;
  // Apple writes a birthday without a year as that year with X-APPLE-OMIT-YEAR.
  const omit = line.params.get('X-APPLE-OMIT-YEAR')?.[0];
  const year = omit && omit === full[1] ? null : (full[1] as string);
  return validDate(year, full[2] as string, full[3] as string);
}

function validDate(year: string | null, month: string, day: string): string | null {
  const m = Number(month);
  const d = Number(day);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${year ?? '-'}-${month}-${day}`;
}

/** What the detail returns beyond the list fields, read from the card's other properties. */
export function readDetails(vcard: string): {
  addresses: ContactAddress[];
  birthday: string | null;
  note: string | null;
} {
  let contact: Contact;
  try {
    contact = parseVCard(vcard);
  } catch {
    return { addresses: [], birthday: null, note: null };
  }
  const addresses: ContactAddress[] = [];
  let birthday: string | null = null;
  let note: string | null = null;
  let sawBirthday = false;
  for (const text of contact.extra) {
    const line = readLine(text);
    if (!line) continue;
    if (line.name === 'ADR') {
      const { group: _g, poBox: _p, extended: _e, ...a } = readAddress(line);
      if (isShown(a)) addresses.push(a);
    } else if (line.name === 'BDAY' && !sawBirthday) {
      sawBirthday = true;
      birthday = readBirthday(line);
    } else if (line.name === 'NOTE' && note === null) {
      note = unescapeText(line.value) || null;
    }
  }
  return { addresses, birthday, note };
}

const isShown = (a: ContactAddress): boolean =>
  !!(a.street || a.city || a.region || a.postalCode || a.country);

const addressKey = (a: {
  street?: string;
  city?: string;
  region?: string;
  postalCode?: string;
  country?: string;
}) =>
  [a.street, a.city, a.region, a.postalCode, a.country]
    .map((p) => (p ?? '').trim().toLowerCase())
    .join('\u0000');

/** Apple keeps the label and the country code of an address in properties of the same group. */
const ADDRESS_COMPANIONS = new Set(['X-ABLABEL', 'X-ABADR']);

/**
 * The card's `extra` with ADR, BDAY and NOTE set from `input`. A field left out keeps its lines verbatim; one
 * given with the value the card already has too (an Apple birthday without a year keeps its own form).
 */
function applyExtras(contact: Contact, input: ContactInput): string[] {
  let extra = [...contact.extra];
  const lines = extra.map((text) => ({ text, line: readLine(text) }));
  const replace = (name: string, next: string[]) => {
    const at = lines.findIndex((l) => l.line?.name === name);
    const kept = lines.filter((l) => l.line?.name !== name);
    const pos = at < 0 ? kept.length : lines.slice(0, at).filter((l) => l.line?.name !== name).length;
    kept.splice(pos, 0, ...next.map((text) => ({ text, line: readLine(text) })));
    lines.splice(0, lines.length, ...kept);
  };
  const v4 = contact.version === '4.0';

  if (input.addresses) {
    const adr = lines.filter((l) => l.line?.name === 'ADR');
    const old = adr.map((l) => ({ ...readAddress(l.line as ExtraLine), text: l.text }));
    // An address the detail does not show (only a PO box or an extended part) stays as it is.
    const hidden = old.filter((o) => !isShown(o));
    const shownOld = old.filter(isShown);
    const used = new Set<ReadAddress>();
    // Matched first by value, then, for an address that was edited, by its position in the detail.
    const heldOf = input.addresses.map((a) => {
      const held = shownOld.find((o) => !used.has(o) && addressKey(o) === addressKey(a));
      if (held) used.add(held);
      return held;
    });
    input.addresses.forEach((_, i) => {
      const atPos = shownOld[i];
      if (!heldOf[i] && atPos && !used.has(atPos)) {
        heldOf[i] = atPos;
        used.add(atPos);
      }
    });
    for (const h of hidden) used.add(h);
    const next = input.addresses
      .map((a, i) => ({ a, held: heldOf[i] }))
      .filter(({ a }) => [a.street, a.city, a.region, a.postalCode, a.country].some((p) => p?.trim()))
      .map(({ a, held }) => {
        const types = [...new Set((a.types ?? held?.types ?? []).map((t) => t.toLowerCase()))];
        const parts = [
          held?.poBox ?? '',
          held?.extended ?? '',
          a.street ?? '',
          a.city ?? '',
          a.region ?? '',
          a.postalCode ?? '',
          a.country ?? '',
        ].map((p) => escapeText(p.trim()));
        const group = held?.group ? `${held.group}.` : '';
        return `${group}ADR${types.length ? `;TYPE=${types.join(',')}` : ''}:${parts.join(';')}`;
      });
    // The label lines of an address that goes go with it.
    const dropped = new Set(
      old.filter((o) => !used.has(o) && o.group).map((o) => (o.group as string).toLowerCase()),
    );
    const companions = lines.filter(
      (l) => l.line?.group && dropped.has(l.line.group.toLowerCase()) && ADDRESS_COMPANIONS.has(l.line.name),
    );
    for (const c of companions) lines.splice(lines.indexOf(c), 1);
    replace('ADR', [...next, ...hidden.map((h) => h.text)]);
  }

  if (input.birthday !== undefined) {
    const current = lines.find((l) => l.line?.name === 'BDAY');
    const now = current?.line ? readBirthday(current.line) : null;
    const wanted = input.birthday || null;
    // A birthday the detail could not read (a text one, a reduced date) shows as null: null keeps it.
    if (wanted !== now) {
      if (!wanted) replace('BDAY', []);
      else {
        // vCard 4.0 writes the basic form (`19800203`, `--0203`); 3.0 the extended one.
        const value = !v4
          ? wanted
          : wanted.startsWith('--')
            ? `--${wanted.slice(2).replace('-', '')}`
            : wanted.replaceAll('-', '');
        replace('BDAY', [`BDAY:${value}`]);
      }
    }
  }

  if (input.note !== undefined) {
    const wanted = input.note?.trim() ? input.note : null;
    const current = lines.find((l) => l.line?.name === 'NOTE');
    const now = current?.line ? unescapeText(current.line.value) || null : null;
    if (wanted !== now || (wanted === null && current))
      replace('NOTE', wanted ? [`NOTE:${escapeText(wanted)}`] : []);
  }

  extra = lines.map((l) => l.text);
  return extra;
}
