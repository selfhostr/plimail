// Private keys unlocked with their passphrase, held in this tab's memory and nowhere else: not in
// localStorage, sessionStorage or IndexedDB, and never sent anywhere. A reload, a sign-out or closing the tab
// forgets them. A key is kept only when the user asked for it; otherwise the caller uses it once and lets it go.
import type { PrivateKey } from 'openpgp';

const unlocked = new Map<string, PrivateKey>();
const listeners = new Set<() => void>();

const norm = (fingerprint: string): string => fingerprint.toLowerCase();

export function rememberUnlockedKey(fingerprint: string, key: PrivateKey): void {
  unlocked.set(norm(fingerprint), key);
  for (const fn of [...listeners]) fn();
}

export function unlockedKey(fingerprint: string): PrivateKey | null {
  return unlocked.get(norm(fingerprint)) ?? null;
}

export function isUnlocked(fingerprint: string): boolean {
  return unlocked.has(norm(fingerprint));
}

export function forgetUnlockedKey(fingerprint: string): void {
  unlocked.delete(norm(fingerprint));
  for (const fn of [...listeners]) fn();
}

export function forgetUnlockedKeys(): void {
  unlocked.clear();
  for (const fn of [...listeners]) fn();
}

export function subscribeUnlocked(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The state's version, for `useSyncExternalStore`: it changes when a key is added or all are forgotten. */
export const unlockedCount = (): number => unlocked.size;
