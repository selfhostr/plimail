// The list's single-key shortcuts, with the old app's defaults (docs/FRONTEND-PLAN.md §1): j and k move,
// Enter and o open, x selects, Escape clears the selection, e archives, # deletes, s stars, i shows the
// open message's remote images.
import { useEffect, useEffectEvent } from 'react';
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
  | 'images';

type KeyLike = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'defaultPrevented' | 'isComposing'
> & {
  target: EventTarget | null;
};

/** Where typing must not trigger anything: fields, editors, and open menus and dialogs. */
export function typingIn(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  return !!el.closest(
    'input, textarea, select, [contenteditable], [role="menu"], [role="dialog"], [role="listbox"]',
  );
}

/** Links and buttons do their own thing on Enter. */
function activates(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  return !!(target as Element).closest('a[href], button, [role="button"], [role="menuitem"]');
}

export function shortcutOf(e: KeyLike): Shortcut | null {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return null;
  if (typingIn(e.target)) return null;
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
      return 'delete';
    case 's':
      return 'star';
    case 'x':
      return 'select';
    case 'Escape':
      return 'clear';
    case 'i':
      return 'images';
    default:
      return null;
  }
}

/**
 * Listens on the document (the message frame forwards its keys there) while the screen is shown. Several
 * parts listen; the one that returns `false` leaves the key to the others.
 */
export function useShortcuts(handler: (shortcut: Shortcut) => boolean | undefined) {
  const onShortcut = useEffectEvent(handler);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!shortcutsEnabled()) return;
      const shortcut = shortcutOf(e);
      if (!shortcut) return;
      if (onShortcut(shortcut) !== false) e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
}
