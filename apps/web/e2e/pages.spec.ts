// Help, About, 404 and the error page: captures in both themes (no mockup exists for them: the captures go
// to the PR) and axe on each.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'pages');
const NOW = new Date('2026-12-01T09:00:00+01:00');

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

async function start(page: Page, theme: 'dark' | 'light') {
  await page.clock.setFixedTime(NOW);
  await page.goto('/settings/general');
  await page.evaluate(() => document.fonts.ready);
  if (theme === 'light') {
    await page.getByText('Clair', { exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  }
  // Settings open as a window over the app, which stays inert behind it: leave it.
  await expect(page.getByRole('dialog', { name: 'Général' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** Through the profile menu, as a user does: the mock server keeps the saved theme only while the page lives. */
async function viaMenu(page: Page, item: 'Aide') {
  await page.getByRole('button', { name: 'Noé Profil et réglages' }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

/** À propos and Quoi de neuf live in Réglages > Système, no longer in the profile menu. */
async function viaSystem(page: Page) {
  await page.keyboard.press('Control+,');
  await page
    .getByRole('navigation', { name: 'Sections des réglages' })
    // Exact: « E-mail système » of the Administration group matches too otherwise.
    .getByRole('link', { name: 'Aide et à propos', exact: true })
    .click();
}

for (const theme of ['dark', 'light'] as const) {
  for (const [path, heading, item] of [['/help', 'Aide', 'Aide']] as const) {
    test(`${theme} ${path}: capture, axe, tab title`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await start(page, theme);
      await viaMenu(page, item);
      await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await expect(page).toHaveTitle(`${heading} — Plimail`);
      await page.screenshot({ path: join(outDir, `${theme}${path.replace('/', '-')}.png`) });
      expect(await violations(page)).toEqual([]);
    });
  }

  test(`${theme} 404: capture, axe, tab title`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await start(page, theme);
    // A path the router does not know, entered as the router's own history does.
    await page.evaluate(() => {
      history.pushState({ __TSR_index: 9, key: 'nope' }, '', '/nope');
      window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    });
    await expect(page.getByRole('heading', { level: 1, name: 'Page introuvable' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page).toHaveTitle('Page introuvable — Plimail');
    await page.screenshot({ path: join(outDir, `${theme}-404.png`) });
    expect(await violations(page)).toEqual([]);
  });

  test(`${theme} profile menu and what's new: capture, axe`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await start(page, theme);
    await page.getByRole('button', { name: 'Noé Profil et réglages' }).click();
    await expect(page.getByRole('menuitem', { name: 'Se déconnecter' })).toBeVisible();
    // Moved into Réglages > Système (retour 14).
    for (const gone of ['Quoi de neuf', 'À propos', 'Administration'])
      await expect(page.getByRole('menuitem', { name: gone })).toHaveCount(0);
    await page.screenshot({ path: join(outDir, `${theme}-profile-menu.png`) });
    await page.keyboard.press('Escape');
    await viaSystem(page);
    await expect(page.getByText(/^Version .* de l'application web\.$/)).toBeVisible();
    await page.screenshot({ path: join(outDir, `${theme}-whatsnew.png`) });
    expect(await violations(page)).toEqual([]);
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme} error page: capture, axe, details folded, nothing sent`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    // A body that breaks the shape the page reads makes React throw while rendering: the router's error page.
    await page.addInitScript(() => {
      const real = window.fetch.bind(window);
      window.fetch = async (input, init) =>
        String(input instanceof Request ? input.url : input).includes('/api/version')
          ? new Response('{"version":{"x":1},"sha":1}', { headers: { 'content-type': 'application/json' } })
          : real(input, init);
    });
    const posts: string[] = [];
    page.on('request', (req) => {
      if (req.method() !== 'GET') posts.push(req.url());
    });
    await start(page, theme);
    await viaSystem(page);
    await expect(
      page.getByRole('heading', { level: 1, name: "Quelque chose s'est mal passé" }),
    ).toBeVisible();
    await expect(page.getByText(/^E-[0-9a-f]{8}$/)).toBeHidden();
    await page.screenshot({ path: join(outDir, `${theme}-error.png`) });
    await page.getByText('Détails techniques').click();
    await expect(page.getByText(/^E-[0-9a-f]{8}$/)).toBeVisible();
    await page.screenshot({ path: join(outDir, `${theme}-error-details.png`) });
    expect(await violations(page)).toEqual([]);
    expect(posts.filter((u) => !u.includes('/api/auth/preferences'))).toEqual([]);
  });
}
