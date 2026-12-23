// The theme of the page. `data-theme` on <html> is `dark`, `light` or `system`; the tokens stylesheet does
// the rest (`system` follows `prefers-color-scheme` in CSS). The choice is cached in localStorage so that
// public/theme-init.js can apply it before the first paint, ahead of the preferences request.
export type Theme = 'dark' | 'light' | 'system';

const KEY = 'plimail.theme';

/** The stored `theme` preference to a theme; the older server values `selfhostr` / `selfhostr-light` map too. */
export function toTheme(stored: string | undefined): Theme {
  if (stored === 'light' || stored === 'selfhostr-light') return 'light';
  if (stored === 'system') return 'system';
  return 'dark';
}

/** Keeps the choice for the next page load and for the next time the app is shown, without painting it now. */
export function rememberTheme(theme: Theme) {
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // storage blocked: the theme still applies, just not before first paint next time
  }
}

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  rememberTheme(theme);
}

/** Signed out, the page follows the computer of whoever is in front of it, whatever was chosen here before. */
export function showSignedOutTheme() {
  document.documentElement.dataset.theme = 'system';
}

/** The app of a signed-in user comes on screen: in the theme they chose, as it was last known here. */
export function showChosenTheme() {
  let stored: string | undefined;
  try {
    stored = localStorage.getItem(KEY) ?? undefined;
  } catch {
    // storage blocked: the default, until the preferences arrive
  }
  document.documentElement.dataset.theme = toTheme(stored);
}
