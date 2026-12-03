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

const norm = (v: ContactWriteT[keyof ContactWriteT]): string => JSON.stringify(v ?? null);

/**
 * Only what differs from `prev`. A write that carries a field replaces it on the server, so a field the UI
 * cannot show faithfully (a photo that is a link, a birthday in text, a P.O. box address) must never be sent
 * back as the UI sees it: it would erase what the card holds. The server keeps whatever is left out.
 */
export function changedFields(prev: ContactDetail, w: ContactWriteT): ContactWriteT {
  const value = (v: ContactWriteT['emails']) =>
    v?.map((e) => ({ value: e.value, types: e.types, pref: e.pref }));
  const was: ContactWriteT = {
    formattedName: prev.formattedName,
    name: prev.name,
    emails: value(prev.emails),
    phones: value(prev.phones),
    addresses: prev.addresses,
    organization: prev.organization,
    birthday: prev.birthday,
    note: prev.note,
    categories: prev.categories,
    photo: prev.photo,
  };
  const out: ContactWriteT = {};
  for (const key of Object.keys(w) as (keyof ContactWriteT)[]) {
    const next = key === 'emails' || key === 'phones' ? value(w[key]) : w[key];
    if (next === undefined) continue;
    const empty = (v: unknown) => v === null || v === '' || v === undefined;
    if (norm(next) === norm(was[key]) || (empty(next) && empty(was[key]))) continue;
    (out as Record<string, unknown>)[key] = w[key];
  }
  return out;
}

/**
 * The write of a form: only the fields the user changed. `previous` is the card being edited; its
 * other addresses and the parts of the name the form does not show are kept as they were.
 */
export function writeOf(f: FormState, previous?: ContactDetail): ContactWriteT {
  const given = f.given.trim();
  const family = f.family.trim();
  const clean = (lines: Line[], was: ContactDetail['emails'] = []) => {
    const out = lines
      .filter((l) => l.value.trim())
      .map((l) => {
        const value = l.value.trim();
        const old = was.find((w) => w.value === value);
        // A value that is still there keeps the label the server had unless the user picked another one.
        const types = old && typeOf(old.types, 'other') === l.type ? old.types : [l.type];
        return { value, types, pref: old?.pref ?? false };
      });
    return out.length && !out.some((l) => l.pref) ? out.map((l, i) => ({ ...l, pref: i === 0 })) : out;
  };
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
  const emails = clean(f.emails, previous?.emails);
  const org = f.organization.trim();
  const write: ContactWriteT = {
    formattedName: [given, family].filter(Boolean).join(' ') || org || emails[0]?.value || '',
    name:
      given || family
        ? { ...(previous?.name ?? { additional: '', prefixes: '', suffixes: '' }), given, family }
        : null,
    emails,
    phones: clean(f.phones, previous?.phones),
    addresses: [...first, ...rest],
    organization: org || null,
    birthday: f.birthday || null,
    note: f.note.trim() || null,
    photo: f.photo,
  };
  if (!previous) return write;
  const before = formOf(previous);
  // Names: an unchanged name keeps the card's own formatted name ("Dr Ann M. Lee"), not one built from the form.
  const named = Boolean(f.given.trim() || f.family.trim());
  if (
    before.given === f.given &&
    before.family === f.family &&
    (named || before.organization === f.organization)
  ) {
    write.formattedName = previous.formattedName;
    write.name = previous.name;
  }
  // A birthday or a photo the form could not show is as it was unless the user touched it.
  if (f.birthday === before.birthday) write.birthday = previous.birthday;
  if (f.photo === before.photo) write.photo = previous.photo;
  if (
    a.street === before.address.street &&
    a.postalCode === before.address.postalCode &&
    a.city === before.address.city &&
    a.country === before.address.country
  )
    write.addresses = previous.addresses;
  return changedFields(previous, write);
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
