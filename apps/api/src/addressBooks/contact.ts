// What the routes do to a card: apply a write's fields onto the card as read (what Plimail does not model
// stays as it was), and the photo of the detail as a data URI.
import { type Contact, type ContactValue, parseVCard } from '@plimail/carddav';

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
};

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
  const photo = contact.photo;
  if (photo?.kind !== 'inline') return null;
  const type = photo.mediaType === 'image/jpg' ? 'image/jpeg' : photo.mediaType;
  if (photo.base64.length > PHOTO_MAX_BASE64) return null;
  if (!SAFE_PHOTO.has(type) || !/^[A-Za-z0-9+/=]+$/.test(photo.base64)) return null;
  return `data:${type};base64,${photo.base64}`;
}
