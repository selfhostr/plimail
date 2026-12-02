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

export function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // storage blocked: the theme still applies, just not before first paint next time
  }
}
