// The keys the user chose for the mail list's single-key shortcuts (`shortcuts` of the preferences, the old
// app's `{ action: key }`). Key handlers read them at each press, without a hook, so the preferences query
// copies them here (settings/prefs.ts), as it does for `enabled.ts`. Only a single printable character can
// be chosen; Delete, Backspace and Enter keep their own meaning next to it.
import type { Shortcut } from '../screens/mail/keyboard.ts';

export type Customizable = {
  /** The name in the preferences: the old app's action names where it had one. */
  id: string;
  shortcut: Shortcut;
  /** The registry entry that shows it in the help window. */
  def: string;
  /** The key it has until the user picks another. */
  key: string;
};

export const customizable: readonly Customizable[] = [
  { id: 'nextMessage', shortcut: 'next', def: 'mail.next', key: 'j' },
  { id: 'prevMessage', shortcut: 'previous', def: 'mail.previous', key: 'k' },
  { id: 'openMessage', shortcut: 'open', def: 'mail.open', key: 'o' },
  { id: 'archive', shortcut: 'archive', def: 'mail.archive', key: 'e' },
  { id: 'delete', shortcut: 'delete', def: 'mail.delete', key: '#' },
  { id: 'toggleStar', shortcut: 'star', def: 'mail.star', key: 's' },
  { id: 'reply', shortcut: 'reply', def: 'mail.reply', key: 'r' },
  { id: 'replyAll', shortcut: 'replyAll', def: 'mail.replyAll', key: 'a' },
  { id: 'forward', shortcut: 'forward', def: 'mail.forward', key: 'f' },
  { id: 'back', shortcut: 'back', def: 'mail.back', key: 'u' },
  { id: 'junk', shortcut: 'junk', def: 'mail.junk', key: '!' },
  { id: 'move', shortcut: 'move', def: 'mail.move', key: 'v' },
  { id: 'label', shortcut: 'label', def: 'mail.label', key: 'l' },
];

/** Keys the rest of the app owns: choosing one would shadow it. */
const reserved: ReadonlySet<string> = new Set(['/', '?', 'c', 'g', 'x', 'i', 'I', 'U']);

let chosen: Readonly<Record<string, string>> = {};

/** A choice that can be used: one printable character, as the old app stored it. */
function usable(value: unknown): value is string {
  return typeof value === 'string' && value.length === 1 && value.trim() !== '' && !reserved.has(value);
}

export function setCustomKeys(prefs: unknown) {
  const next: Record<string, string> = {};
  if (prefs && typeof prefs === 'object') {
    for (const c of customizable) {
      const value = (prefs as Record<string, unknown>)[c.id];
      if (usable(value) && value !== c.key) next[c.id] = value;
    }
  }
  chosen = next;
}

/** The key an action has now. */
export function keyOf(id: string): string {
  return chosen[id] ?? customizable.find((c) => c.id === id)?.key ?? '';
}

/** The shortcut a pressed key means once the choices are applied, or `undefined` when they have no say. */
export function customShortcutOf(key: string): Shortcut | undefined {
  if (key.length !== 1) return undefined;
  for (const c of customizable) if (chosen[c.id] === key) return c.shortcut;
  return undefined;
}

/** Whether the shortcut's own letter was given another key, so that the letter no longer does it. */
export function movedAway(shortcut: Shortcut, key: string): boolean {
  if (key.length !== 1) return false;
  const c = customizable.find((x) => x.shortcut === shortcut);
  return !!c && c.id in chosen;
}

/** Why `key` cannot be given to `id`, or `null` when it can. */
export function refusal(id: string, key: string): 'reserved' | 'taken' | 'invalid' | null {
  if (key.length !== 1 || key.trim() === '') return 'invalid';
  if (reserved.has(key)) return 'reserved';
  const other = customizable.find((c) => c.id !== id && keyOf(c.id) === key);
  // A default letter or one the user gave to another action.
  return other ? 'taken' : null;
}

/** The registry's key sequences of an entry, with the user's key in place of the letters it replaces. */
export function keysFor(defId: string, keys: readonly (readonly string[])[]): readonly (readonly string[])[] {
  const c = customizable.find((x) => x.def === defId);
  if (!c || !(c.id in chosen)) return keys;
  return [
    ...keys.filter((seq) => seq.length !== 1 || (seq[0] as string).length !== 1),
    [chosen[c.id] as string],
  ];
}
