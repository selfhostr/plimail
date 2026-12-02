// Recipient autocompletion over the contacts synced from CardDAV. Case and accents do not matter:
// "jose" finds "José". Every word typed must match the start of a word of the name, the
// organization, or the address (its local part is split on . _ - +), or failing that appear
// inside the address.

import type { Contact } from './vcard.ts';

export type RecipientSuggestion = {
  name: string;
  email: string;
  uid: string | null;
};

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const words = (s: string): string[] =>
  fold(s)
    .split(/[\s.,;:_+@()"'-]+/)
    .filter(Boolean);

function displayName(contact: Contact): string {
  if (contact.formattedName) return contact.formattedName;
  const n = contact.name;
  return n ? [n.given, n.family].filter(Boolean).join(' ') : '';
}

// Lower is better: 0 the whole address, 1 the start of the address, 2 the start of a word, 3 inside the address.
function score(tokens: string[], name: string, org: string, email: string): number | null {
  const address = fold(email);
  const query = tokens.join(' ');
  if (address === query) return 0;
  if (tokens.length === 1 && address.startsWith(query)) return 1;
  const pool = [...words(name), ...words(org), ...words(email)];
  let worst = 2;
  for (const token of tokens) {
    if (pool.some((w) => w.startsWith(token))) continue;
    if (address.includes(token)) {
      worst = 3;
      continue;
    }
    return null;
  }
  return worst;
}

/**
 * The recipients matching `query`, best first, one per address. A contact with several matching
 * addresses offers its preferred one first. `exclude` holds addresses already in the recipient list.
 */
export function suggestRecipients(
  contacts: Iterable<Contact>,
  query: string,
  { limit = 10, exclude = [] }: { limit?: number; exclude?: Iterable<string> } = {},
): RecipientSuggestion[] {
  const tokens = words(query);
  if (!tokens.length || limit <= 0) return [];
  const skip = new Set([...exclude].map((e) => e.trim().toLowerCase()));
  const found = new Map<string, RecipientSuggestion & { score: number; pref: boolean }>();
  for (const contact of contacts) {
    const name = displayName(contact);
    const org = contact.organization?.name ?? '';
    for (const email of contact.emails) {
      const key = email.value.trim().toLowerCase();
      if (!key.includes('@') || skip.has(key)) continue;
      const s = score(tokens, name, org, email.value);
      if (s === null) continue;
      const held = found.get(key);
      if (held && (held.score < s || (held.score === s && held.name))) continue;
      found.set(key, { name, email: email.value.trim(), uid: contact.uid, score: s, pref: email.pref });
    }
  }
  return [...found.values()]
    .sort(
      (a, b) =>
        a.score - b.score ||
        Number(b.pref) - Number(a.pref) ||
        (a.name || a.email).localeCompare(b.name || b.email) ||
        a.email.localeCompare(b.email),
    )
    .slice(0, limit)
    .map(({ name, email, uid }) => ({ name, email, uid }));
}
