// The list's single-key shortcuts, the same keys as Courrier (j and k move, o opens, Enter opens from a row,
// s stars, # deletes) with x to finish a task. They hold while the « Raccourcis clavier » setting is on.
import { useEffect, useEffectEvent } from 'react';

export type TaskShortcut = 'next' | 'previous' | 'open' | 'toggle' | 'star' | 'delete';

type KeyLike = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'defaultPrevented' | 'isComposing'
> & { target: EventTarget | null };

/** Where typing must not trigger anything: fields, editors, and open menus and dialogs (as in Courrier). */
function typingIn(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  return !!el.closest(
    'input, textarea, select, [contenteditable], [role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]',
  );
}

export function shortcutOf(e: KeyLike): TaskShortcut | null {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return null;
  if (typingIn(e.target)) return null;
  switch (e.key) {
    case 'j':
      return 'next';
    case 'k':
      return 'previous';
    case 'o':
      return 'open';
    case 'x':
      return 'toggle';
    case 's':
      return 'star';
    case '#':
      return 'delete';
    default:
      return null;
  }
}

export function useTaskShortcuts(enabled: boolean, handler: (shortcut: TaskShortcut) => void) {
  const onShortcut = useEffectEvent(handler);
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const shortcut = shortcutOf(e);
      if (!shortcut) return;
      e.preventDefault();
      onShortcut(shortcut);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled]);
}

/** The id of the task a row (or anything in it) shows. */
export function taskIdOf(el: Element | null): string | null {
  const row = el?.closest('[role="row"]');
  return row?.querySelector<HTMLElement>('[data-task-id]')?.dataset.taskId ?? null;
}
