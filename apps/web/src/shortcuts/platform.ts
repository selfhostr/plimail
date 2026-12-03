/** True on Apple platforms, where the shortcut key is ⌘; elsewhere it is Ctrl. */
export function isMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgent);
}

/** A shortcut as shown to the user: `shortcutLabel('K')` is "⌘K" on a Mac and "Ctrl K" elsewhere. */
export function shortcutLabel(key: string): string {
  return isMac() ? `⌘${key}` : `Ctrl ${key}`;
}
