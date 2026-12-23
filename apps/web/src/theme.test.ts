// Signed out, the page follows the computer; signed in, it is in the chosen theme. theme-init.js decides before the
// first paint, the rest once the app runs.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { applyTheme, rememberTheme, showChosenTheme, showSignedOutTheme } from './theme.ts';

const root = document.documentElement;
const init = readFileSync(join(import.meta.dirname, '..', 'theme-init.js'), 'utf8');

/** What theme-init.js puts on <html> for a page opened at `path`. */
function first(path: string): string | undefined {
  delete root.dataset.theme;
  new Function('location', init)({ pathname: path });
  return root.dataset.theme;
}

beforeEach(() => {
  localStorage.clear();
  delete root.dataset.theme;
});

describe('the theme of the first paint', () => {
  it('is the chosen one in the app, dark when none was', () => {
    localStorage.setItem('plimail-offline-user', 'u1');
    expect(first('/mail')).toBeUndefined();
    rememberTheme('light');
    expect(first('/mail')).toBe('light');
    rememberTheme('system');
    expect(first('/settings/general')).toBe('system');
  });

  it('follows the computer on a sign-in page, whatever was chosen', () => {
    localStorage.setItem('plimail-offline-user', 'u1');
    rememberTheme('light');
    for (const path of ['/login', '/login/', '/register', '/forgot', '/reset'])
      expect(first(path)).toBe('system');
    expect(first('/loginx')).toBe('light');
  });

  it('follows the computer where nobody is signed in: any page leads to the sign-in page', () => {
    rememberTheme('light');
    expect(first('/mail')).toBe('system');
  });
});

describe('the theme of the running app', () => {
  it('forgets nothing while a sign-in page is shown', () => {
    applyTheme('light');
    showSignedOutTheme();
    expect(root.dataset.theme).toBe('system');
    showChosenTheme();
    expect(root.dataset.theme).toBe('light');
  });

  it('keeps a choice without painting it', () => {
    showSignedOutTheme();
    rememberTheme('dark');
    expect(root.dataset.theme).toBe('system');
    showChosenTheme();
    expect(root.dataset.theme).toBe('dark');
  });
});
