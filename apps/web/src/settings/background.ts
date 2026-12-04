// The view the settings window opens over. Every address under /settings shows the window above whatever
// the user was on (the mail when they arrive straight on it), and closing it goes back there.
const DEFAULT_VIEW = '/mail';

let last = DEFAULT_VIEW;

/** Whether a path belongs to the settings window rather than to a view of the app. */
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

/** For the tests: each starts as a first visit. */
export function resetBackground(): void {
  last = DEFAULT_VIEW;
}
