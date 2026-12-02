import type { Address, ContactDetail, ContactWriteT } from './routes.ts';

export type Line = { value: string; type: string };

export type FormState = {
  given: string;
  family: string;
  organization: string;
  emails: Line[];
  phones: Line[];
  address: { street: string; postalCode: string; city: string; country: string };
  birthday: string;
  note: string;
  photo: string | null;
};

const typeOf = (types: string[], fallback: string) =>
  types.map((x) => x.toLowerCase()).find((x) => ['work', 'home', 'cell', 'other'].includes(x)) ?? fallback;

export const emptyForm = (): FormState => ({
  given: '',
  family: '',
  organization: '',
  emails: [{ value: '', type: 'work' }],
  phones: [{ value: '', type: 'cell' }],
  address: { street: '', postalCode: '', city: '', country: '' },
  birthday: '',
  note: '',
  photo: null,
});

export function formOf(c: ContactDetail): FormState {
  const [given, family] = c.name
    ? [c.name.given, c.name.family]
    : (() => {
        const w = c.formattedName.trim().split(/\s+/);
        return [w.slice(0, -1).join(' ') || w[0] || '', w.length > 1 ? (w.at(-1) ?? '') : ''];
      })();
  const a = c.addresses[0];
  return {
    given,
    family,
    organization: c.organization ?? '',
    emails: c.emails.length
      ? c.emails.map((e) => ({ value: e.value, type: typeOf(e.types, 'other') }))
      : [{ value: '', type: 'work' }],
    phones: c.phones.length
      ? c.phones.map((p) => ({ value: p.value, type: typeOf(p.types, 'other') }))
      : [{ value: '', type: 'cell' }],
    address: {
      street: a?.street ?? '',
      postalCode: a?.postalCode ?? '',
      city: a?.city ?? '',
      country: a?.country ?? '',
    },
    // Kept as it is, even `--MM-DD` (no year): the date field shows only a full date but does not drop the other.
    birthday: c.birthday ?? '',
    note: c.note ?? '',
    photo: c.photo,
  };
}

/** What the form needs to be saved: a name, a company or an e-mail to be told apart in the list. */
export function isSavable(f: FormState): boolean {
  return Boolean(
    f.given.trim() || f.family.trim() || f.organization.trim() || f.emails.some((e) => e.value.trim()),
  );
}

/**
 * The write of a form. `previous` is the card being edited: the parts the form does not show (extra
 * addresses, the other name parts, the groups) are kept as they were.
 */
export function writeOf(f: FormState, previous?: ContactDetail): ContactWriteT {
  const given = f.given.trim();
  const family = f.family.trim();
  const clean = (lines: Line[]) =>
    lines
      .filter((l) => l.value.trim())
      .map((l, i) => ({ value: l.value.trim(), types: [l.type], pref: i === 0 }));
  const a = f.address;
  const hasAddress = Boolean(a.street.trim() || a.postalCode.trim() || a.city.trim() || a.country.trim());
  const rest: Address[] = previous?.addresses.slice(1) ?? [];
  const first: Address[] = hasAddress
    ? [
        {
          street: a.street.trim(),
          postalCode: a.postalCode.trim(),
          city: a.city.trim(),
          region: previous?.addresses[0]?.region ?? '',
          country: a.country.trim(),
          types: previous?.addresses[0]?.types ?? ['home'],
        },
      ]
    : [];
  const emails = clean(f.emails);
  const org = f.organization.trim();
  return {
    formattedName: [given, family].filter(Boolean).join(' ') || org || emails[0]?.value || '',
    name:
      given || family
        ? { ...(previous?.name ?? { additional: '', prefixes: '', suffixes: '' }), given, family }
        : null,
    emails,
    phones: clean(f.phones),
    addresses: [...first, ...rest],
    organization: org || null,
    birthday: f.birthday || null,
    note: f.note.trim() || null,
    photo: f.photo,
  };
}

/** A card as a write, to put it back after a delete: the same fields, in a new card. */
export function writeFromDetail(c: ContactDetail): ContactWriteT {
  return {
    formattedName: c.formattedName,
    name: c.name,
    emails: c.emails,
    phones: c.phones,
    addresses: c.addresses,
    organization: c.organization,
    birthday: c.birthday,
    note: c.note,
    categories: c.categories,
    photo: c.photo,
  };
}
