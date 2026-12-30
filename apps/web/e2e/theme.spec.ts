// The light theme: a screenshot of every screen on main (there is no light mockup, the captures go to the PR),
// axe in both themes, `system` following the browser, and the theme applied before the app has rendered.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'light');
const NOW = new Date('2026-12-01T09:00:00+01:00');
const screens = ['/mail', '/calendar', '/contacts', '/settings'];
const appLink: Record<string, string> = {
  '/mail': 'Courrier',
  '/calendar': 'Agenda',
  '/contacts': 'Contacts',
};

async function open(page: Page, path: string) {
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await ready(page);
}

async function ready(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await expect(
    page
      .getByRole('heading', { level: 1 })
      .or(page.getByRole('link', { name: /Réception/ }))
      .first(),
  ).toBeVisible();
  await page.waitForLoadState('networkidle');
}

/**
 * Picks `theme` in Réglages, as a user does (the server's preference wins over the cached one), then goes to
 * `path` through the app switcher: the mock server keeps the preference only while the page lives. Contacts is
 * not in the switcher since 60485a402: it opens from the profile menu.
 */
async function openWithTheme(page: Page, path: string, theme: 'Clair' | 'Système') {
  await open(page, '/settings/general');
  await page.locator('[data-settings-page] label').getByText(theme, { exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-settings-page]')).toHaveCount(0);
  const link = appLink[path];
  if (link)
    await page.getByRole('navigation', { name: 'Applications' }).getByRole('link', { name: link }).click();
  await ready(page);
  // « Exporter » is greyed until the address books are here: axe would measure its colour half-way.
  if (path === '/contacts') await expect(page.getByRole('button', { name: 'Exporter' })).toBeEnabled();
}

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

for (const path of screens) {
  const name = path.slice(1);
  test(`light ${path}: screenshot, axe`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await openWithTheme(page, path, 'Clair');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    // The preference is saved, then read again: wait for the page to settle on it.
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe('rgb(252, 252, 252)');
    await page.screenshot({ path: join(outDir, `${name}.png`) });
    expect(await violations(page)).toEqual([]);
  });

  test(`dark ${path}: axe`, async ({ page }) => {
    await open(page, path);
    expect(await violations(page)).toEqual([]);
  });
}

test('system follows prefers-color-scheme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openWithTheme(page, '/mail', 'Système');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(
    'rgb(252, 252, 252)',
  );
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe('rgb(7, 8, 10)');
});

test('the theme is set before the app renders', async ({ page }) => {
  // Signed in: a browser where nobody is known follows the computer (theme-init.js), whatever was saved.
  await page.addInitScript(() => {
    localStorage.setItem('plimail-offline-user', 'u1');
    localStorage.setItem('plimail.theme', 'light');
  });
  await page.route('**/src/main.tsx*', (r) => r.abort()); // no app: only the blocking head script ran
  await page.route('**/assets/*.js', (r) => r.abort());
  await page.goto('/mail');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => document.getElementById('root')?.childElementCount)).toBe(0);
});
