import { useEffect, useRef } from 'react';
import { shortcutsEnabled } from '../../shortcuts/enabled.ts';
import type { View } from './week.ts';

export type AgendaKeys = {
  today: () => void;
  next: () => void;
  previous: () => void;
  view: (v: View) => void;
};

/** True when the key is meant for something the user is typing into or a dialog that is open. */
function ignored(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return true;
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return true;
  // Inside a menu, a dialog or a popover the keys belong to it.
  return !!el.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]');
}

/** t today, j next, k previous, d day, w week, m month, l list (declared in shortcuts/registry.ts). Off while `enabled` is false (a form is open). */
export function useAgendaKeys(keys: AgendaKeys, enabled: boolean) {
  const ref = useRef(keys);
  ref.current = keys;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      // "Raccourcis clavier" in Réglages turns these off like the mail list's.
      if (!shortcutsEnabled() || ignored(e)) return;
      const k = ref.current;
      switch (e.key) {
        case 't':
          return k.today();
        case 'j':
          return k.next();
        case 'k':
          return k.previous();
        case 'd':
          return k.view('day');
        case 'w':
          return k.view('week');
        case 'm':
          return k.view('month');
        case 'l':
          return k.view('list');
        default:
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
}
