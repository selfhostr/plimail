// The view the settings opened from. Every address under /settings shows them in place of it, and closing them goes
// back there (to the mail when they arrive straight on it), with the keyboard where it was.
const DEFAULT_VIEW = '/mail';

let last = DEFAULT_VIEW;

/** Whether a path belongs to the settings rather than to a view of the app. */
export function isSettingsPath(pathname: string): boolean {
  return pathname === '/settings' || pathname.startsWith('/settings/');
}

/** Called by the shell on every location that is a view: the one to go back to. */
export function rememberView(href: string): void {
  last = href;
}

export function backgroundView(): string {
  return last;
}

let focused: HTMLElement | null = null;

/** What closes with a choice made in it, and the settings themselves: never where the keyboard goes back to. */
const PASSING =
  '[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], [data-settings-page]';

/** Follows the focus of the app, so that the settings opened from a menu go back to the button of that menu. */
export function followFocus(): () => void {
  const on = (e: FocusEvent) => {
    if (e.target instanceof HTMLElement && !e.target.closest(PASSING)) focused = e.target;
  };
  document.addEventListener('focusin', on);
  return () => document.removeEventListener('focusin', on);
}

export function lastFocus(): HTMLElement | null {
  return focused;
}

/** For the tests: each starts as a first visit. */
export function resetBackground(): void {
  last = DEFAULT_VIEW;
  focused = null;
}
