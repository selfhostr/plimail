import { locale } from '../../i18n/core.ts';
import type { Contact } from './routes.ts';

const collator = () => new Intl.Collator(locale(), { sensitivity: 'base' });

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0];
  if (!first) return '?';
  const last = words.length > 1 ? words[words.length - 1] : undefined;
  return ((first[0] ?? '') + (last?.[0] ?? '')).toUpperCase();
}

export function displayName(c: Contact): string {
  return c.formattedName.trim() || c.emails[0]?.value || c.phones[0]?.value || '';
}

/** The section letter of a name: its first letter without accent, `#` for anything else. */
export function letterOf(name: string): string {
  const l = name.trim().normalize('NFD').replace(/\p{M}/gu, '').charAt(0).toUpperCase();
  return /\p{L}/u.test(l) ? l : '#';
}

export function sortContacts(list: Contact[]): Contact[] {
  const c = collator();
  return [...list].sort((a, b) => c.compare(displayName(a), displayName(b)));
}

export type Section = { letter: string; people: Contact[] };

export function sections(list: Contact[]): Section[] {
  const out: Section[] = [];
  for (const c of sortContacts(list)) {
    const letter = letterOf(displayName(c));
    const last = out.at(-1);
    if (last?.letter === letter) last.people.push(c);
    else out.push({ letter, people: [c] });
  }
  return out;
}

/** Local search over what the list shows: name, e-mails, phones, organisation and groups. */
export function matches(c: Contact, query: string): boolean {
  const q = query.trim().toLocaleLowerCase(locale());
  if (!q) return true;
  const digits = q.replace(/[\s.()-]/g, '');
  return [
    displayName(c),
    c.organization ?? '',
    ...c.emails.map((e) => e.value),
    ...c.categories,
    ...c.phones.map((p) => p.value),
    ...(digits ? c.phones.map((p) => p.value.replace(/[\s.()-]/g, '')) : []),
  ].some((v) => v.toLocaleLowerCase(locale()).includes(q) || (digits && v.includes(digits)));
}

export type Group = { name: string; count: number };

/** The groups of the cards (their vCard categories), with how many cards each holds. */
export function groupsOf(list: Contact[], extra: readonly string[] = []): Group[] {
  const counts = new Map<string, number>();
  for (const c of list) for (const g of new Set(c.categories)) counts.set(g, (counts.get(g) ?? 0) + 1);
  for (const g of extra) if (!counts.has(g)) counts.set(g, 0);
  const c = collator();
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => c.compare(a.name, b.name));
}

/** The reserved group that holds the favourites: a vCard has no flag for it, so a card is one by its category. */
export const FAVORITES = 'Favoris';

export const isFavorite = (c: Contact): boolean => c.categories.includes(FAVORITES);

/** The groups the user manages: the favourites have their own entry in the column. */
export function userGroups(groups: Group[]): Group[] {
  return groups.filter((g) => g.name !== FAVORITES);
}
