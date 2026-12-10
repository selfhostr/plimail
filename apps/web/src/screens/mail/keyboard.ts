// The list's single-key shortcuts, with the old app's defaults (docs/FRONTEND-PLAN.md §1): j and k move,
// Enter and o open, x selects, Escape clears the selection, e archives, # deletes, s stars, i shows the
// open message's remote images, Delete and Backspace delete too, * stars, u goes back to the list, Shift+I and
// Shift+U mark read and unread, ! reports junk, v moves, l labels, r, a and f reply, reply to all and forward
// in Écrire.
import { useEffect, useEffectEvent } from 'react';
import { customShortcutOf, movedAway } from '../../shortcuts/custom.ts';
import { shortcutsEnabled } from '../../shortcuts/enabled.ts';

export type Shortcut =
  | 'next'
  | 'previous'
  | 'open'
  | 'select'
  | 'clear'
  | 'archive'
  | 'delete'
  | 'star'
  | 'images'
  | 'reply'
  | 'replyAll'
  | 'forward'
  | 'back'
  | 'markRead'
  | 'markUnread'
  | 'junk'
  | 'move'
  | 'label';

type KeyLike = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'defaultPrevented' | 'isComposing'
> &
  Partial<Pick<KeyboardEvent, 'repeat'>> & {
    target: EventTarget | null;
  };

/** Where typing must not trigger anything: fields, editors, and open menus and dialogs. */
export function typingIn(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  return !!el.closest(
    'input, textarea, select, [contenteditable], [role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]',
  );
}

/** Links and buttons do their own thing on Enter. */
function activates(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  return !!(target as Element).closest('a[href], button, [role="button"], [role="menuitem"]');
}

/**
 * `#` is AltGr+3 on Swiss and French keyboards (Ctrl+Alt on Windows) and Option+3 on a Swiss Mac: for it,
 * the character typed is what counts, not the modifier that typed it.
 */
function modified(e: KeyLike): boolean {
  if (e.metaKey) return true;
  if (e.key === '#') return e.ctrlKey && !e.altKey;
  return e.ctrlKey || e.altKey;
}

/** A held key repeats: moving through the list may, acting on a message must not run down the list. */
const ONCE: ReadonlySet<Shortcut> = new Set([
  'open',
  'archive',
  'delete',
  'star',
  'reply',
  'replyAll',
  'forward',
  'markRead',
  'markUnread',
  'junk',
  'move',
  'label',
]);

export function shortcutOf(e: KeyLike): Shortcut | null {
  const shortcut = shortcutOfKey(e);
  return shortcut && e.repeat && ONCE.has(shortcut) ? null : shortcut;
}

function shortcutOfKey(e: KeyLike): Shortcut | null {
  if (e.defaultPrevented || e.isComposing || modified(e)) return null;
  if (typingIn(e.target)) return null;
  const chosen = customShortcutOf(e.key);
  if (chosen) return chosen;
  const byDefault = defaultShortcutOf(e);
  // A letter the user gave to another key does nothing any more.
  return byDefault && movedAway(byDefault, e.key) ? null : byDefault;
}

function defaultShortcutOf(e: KeyLike): Shortcut | null {
  switch (e.key) {
    case 'j':
      return 'next';
    case 'k':
      return 'previous';
    case 'o':
      return 'open';
    case 'Enter':
      return activates(e.target) ? null : 'open';
    case 'e':
      return 'archive';
    case '#':
    case 'Delete':
    case 'Backspace':
      return 'delete';
    case 's':
    case '*':
      return 'star';
    case 'x':
      return 'select';
    case 'Escape':
      return 'clear';
    case 'i':
      return 'images';
    case 'I':
      return 'markRead';
    case 'U':
      return 'markUnread';
    case 'u':
      return 'back';
    case '!':
      return 'junk';
    case 'v':
      return 'move';
    case 'l':
      return 'label';
    case 'r':
      return 'reply';
    case 'a':
      return 'replyAll';
    case 'f':
      return 'forward';
    default:
      return null;
  }
}

/**
 * Listens on the document (the message frame forwards its keys there) while the screen is shown. Several
 * parts listen; the one that returns `false` leaves the key to the others.
 */
/** As long as `GlobalKeys` waits for the second key of `g`, then a letter (go to an app or an account). */
const G_SEQUENCE_MS = 1200;
let gAt = 0;
const afterG = new WeakMap<Event, boolean>();

/**
 * The key after `g` belongs to `GlobalKeys` (g then a: the agenda, g then s: the settings): the list must not
 * also reply to all or star. Several parts listen to the same press, so it is decided once per event.
 */
export function followsG(e: KeyboardEvent): boolean {
  const known = afterG.get(e);
  if (known !== undefined) return known;
  const after = gAt > 0 && Date.now() - gAt < G_SEQUENCE_MS;
  gAt = e.key === 'g' && !e.ctrlKey && !e.metaKey && !e.altKey && !after ? Date.now() : 0;
  afterG.set(e, after);
  return after;
}

export function useShortcuts(handler: (shortcut: Shortcut) => boolean | undefined) {
  const onShortcut = useEffectEvent(handler);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!shortcutsEnabled() || followsG(e)) return;
      const shortcut = shortcutOf(e);
      if (!shortcut) return;
      if (onShortcut(shortcut) !== false) e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}

/** The keys that walk the list with the focus on it, and open each mail they stop at. */
const LIST_KEYS: ReadonlySet<string> = new Set(['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp']);

export function isListKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>) {
  return LIST_KEYS.has(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
}

/** Where a list key lands: the index of the row to go to, which stays put at either end. `from` -1 is no row yet. */
export function listTarget(key: string, from: number, count: number, page: number): number | null {
  if (count <= 0 || !LIST_KEYS.has(key)) return null;
  const last = count - 1;
  const clamp = (n: number) => Math.min(Math.max(n, 0), last);
  switch (key) {
    case 'ArrowDown':
      return from < 0 ? 0 : clamp(from + 1);
    case 'ArrowUp':
      return from < 0 ? last : clamp(from - 1);
    case 'PageDown':
      return clamp((from < 0 ? 0 : from) + Math.max(page, 1));
    case 'PageUp':
      return clamp((from < 0 ? 0 : from) - Math.max(page, 1));
    case 'Home':
      return 0;
    default:
      return last;
  }
}
