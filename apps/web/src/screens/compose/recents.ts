// Recent recipients: the addresses this browser sent to, newest first. They are offered when a recipient
// field is empty, and ahead of the contact suggestions when they match what is typed. Kept in this
// browser only: the contract has no route for them, and `search.contacts` already ranks by use.
import { RECIPIENTS } from '../../app/storedKeys.ts';
import type { Recipient } from './draft.ts';

/** One list per user: the next one of this browser is not offered the addresses of the one before. */
const keyOf = (user: string) => RECIPIENTS + user;
export const RECENTS_MAX = 30;

type Stored = { email: string; name: string | null };

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function readRecents(user: string | undefined): Recipient[] {
  if (!user) return [];
  try {
    const raw = storage()?.getItem(keyOf(user));
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(list)) return [];
    return list
      .filter((r): r is Stored => !!r && typeof (r as Stored).email === 'string')
      .map((r) => ({ email: r.email, name: typeof r.name === 'string' ? r.name : null }));
  } catch {
    return [];
  }
}

/** Puts the addresses of a sent message first, without duplicates, keeping the newest name. */
export function rememberRecipients(user: string, sent: Recipient[]) {
  if (!sent.length) return;
  const seen = new Set<string>();
  const next: Stored[] = [];
  for (const r of [...sent, ...readRecents(user)]) {
    const k = r.email.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    next.push({ email: r.email, name: r.name });
  }
  try {
    storage()?.setItem(keyOf(user), JSON.stringify(next.slice(0, RECENTS_MAX)));
  } catch {
    // A full or blocked storage only loses the suggestion.
  }
}

/** The recents matching `q` (start of a word of the name, or anywhere in the address). */
export function matchRecents(list: Recipient[], q: string): Recipient[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return list;
  return list.filter(
    (r) =>
      r.email.toLowerCase().includes(needle) ||
      (r.name ?? '')
        .toLowerCase()
        .split(/\s+/)
        .some((w) => w.startsWith(needle)),
  );
}
