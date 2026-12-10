import { locale } from '../../i18n/core.ts';
import { displayName } from './model.ts';
import type { Address, Contact, ContactDetail, ContactWriteT } from './routes.ts';

export type DuplicateSet = { email: string; contacts: Contact[] };

/**
 * The cards of one book that share an e-mail address, grouped transitively: A and B share one address, B and C
 * another, so the three are one set. A card is never in two sets, and cards of different books stay apart
 * because a merge writes to one book.
 */
export function findDuplicates(list: Contact[]): DuplicateSet[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r) as string;
    parent.set(x, r);
    return r;
  };
  for (const c of list) parent.set(c.id, c.id);
  const byEmail = new Map<string, Contact>();
  const sharedBy = new Map<string, string>();
  for (const c of list) {
    for (const e of c.emails) {
      const key = `${c.bookId}\u0000${e.value.trim().toLocaleLowerCase(locale())}`;
      if (!e.value.trim()) continue;
      const other = byEmail.get(key);
      if (other && other.id !== c.id) {
        parent.set(find(c.id), find(other.id));
        if (!sharedBy.has(find(other.id)))
          sharedBy.set(find(other.id), e.value.trim().toLocaleLowerCase(locale()));
      } else if (!other) byEmail.set(key, c);
    }
  }
  const sets = new Map<string, Contact[]>();
  for (const c of list) sets.set(find(c.id), [...(sets.get(find(c.id)) ?? []), c]);
  const out: DuplicateSet[] = [];
  for (const [root, members] of sets) {
    if (members.length < 2) continue;
    const email = sharedBy.get(root) ?? members[0]?.emails[0]?.value ?? '';
    out.push({ email, contacts: members });
  }
  return out;
}

function unionBy<T>(items: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = key(i).trim().toLocaleLowerCase(locale());
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

const addressKey = (a: Address) => [a.street, a.postalCode, a.city, a.country].join('|');

/**
 * The card a set merges into. The kept card is the one with the most to say (name, e-mails, phones); the rest
 * only fill what it lacks, and lists are united without repeats.
 */
export function mergePlan(cards: ContactDetail[]): {
  keep: ContactDetail;
  remove: ContactDetail[];
  write: ContactWriteT;
} {
  const score = (c: ContactDetail) =>
    c.emails.length +
    c.phones.length +
    (c.formattedName ? 2 : 0) +
    (c.organization ? 1 : 0) +
    (c.photo ? 1 : 0);
  const sorted = [...cards].sort((a, b) => score(b) - score(a));
  const [keep, ...remove] = sorted as [ContactDetail, ...ContactDetail[]];
  const firstOf = <T>(pick: (c: ContactDetail) => T | null | undefined | ''): T | null =>
    (sorted.map(pick).find((v) => v) as T | undefined) ?? null;
  const write: ContactWriteT = {
    formattedName: firstOf((c) => c.formattedName) ?? '',
    name: firstOf((c) => c.name),
    emails: unionBy(
      sorted.flatMap((c) => c.emails),
      (e) => e.value,
    ),
    phones: unionBy(
      sorted.flatMap((c) => c.phones),
      (p) => p.value.replace(/[\s.()-]/g, ''),
    ),
    addresses: unionBy(
      sorted.flatMap((c) => c.addresses),
      addressKey,
    ),
    organization: firstOf((c) => c.organization),
    birthday: firstOf((c) => c.birthday),
    note: [...new Set(sorted.map((c) => c.note?.trim()).filter(Boolean))].join('\n\n') || null,
    categories: [...new Set(sorted.flatMap((c) => c.categories))],
    photo: firstOf((c) => c.photo),
  };
  return { keep, remove, write };
}

export function labelOf(c: Contact): string {
  return displayName(c) || c.emails[0]?.value || '';
}
