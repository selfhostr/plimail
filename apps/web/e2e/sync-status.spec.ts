// État de la synchronisation, the account dots and the notification centre at 1440×900, with every case at
// once (`window.__mockSync = 'trouble'`): an account in error, one polled, one stuck, one backfilling, one
// disabled. No mockup draws them: the captures are for review, in both themes, and axe runs on each.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'sync-status');
const NOW = new Date('2026-11-30T09:00:00+01:00');
const GMAIL = '00000000-0000-4000-8000-000000000103';

async function trouble(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __mockSync: string }).__mockSync = 'trouble';
  });
  await page.clock.setFixedTime(NOW);
}

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

/** Picks the light theme in Réglages as a user does, then comes back to `path` inside the app. */
async function light(page: Page) {
  await page.goto('/settings/general');
  await page.getByText('Clair', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
}

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForLoadState('networkidle');
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: the status page, axe`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await trouble(page);
    if (theme === 'light') {
      await light(page);
      // The status page has no entry in the settings window any more: go there as the router does, so that
      // the light theme (kept only while the page lives) stays.
      await page.evaluate(() => {
        window.history.pushState({}, '', '/status');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
    } else {
      await page.goto('/status');
    }
    await expect(page.getByRole('heading', { level: 1, name: 'État de la synchronisation' })).toBeVisible();
    await expect(page.getByText('Sondage toutes les 60 s').first()).toBeVisible();
    await expect(page.getByRole('progressbar', { name: "Récupération de l'historique" })).toBeVisible();
    await settle(page);
    await page.screenshot({ path: join(outDir, `status-${theme}.png`) });
    await page.screenshot({ path: join(outDir, `status-${theme}-full.png`), fullPage: true });
    // The folder table of an account, opened from its notice.
    const perso = page.getByRole('region', { name: 'Perso' });
    await perso.getByRole('button', { name: /^Dossiers/ }).click();
    await expect(perso.getByRole('table')).toBeVisible();
    await perso.screenshot({ path: join(outDir, `status-folders-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });

  test(`${theme}: the account dots and their tooltip, the notification centre, axe`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await trouble(page);
    if (theme === 'light') {
      await light(page);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page
        .getByRole('navigation', { name: 'Applications' })
        .getByRole('link', { name: 'Courrier' })
        .click();
    } else {
      await page.goto('/mail');
    }
    const nav = page.getByRole('navigation', { name: 'Boîtes aux lettres' });
    const gmail = nav.getByRole('button', { name: /^Gmail/ });
    await expect(gmail).toHaveAccessibleDescription('Mot de passe refusé');
    await settle(page);
    await page.mouse.move(900, 600);
    await gmail.hover();
    await expect(page.getByRole('tooltip')).toHaveText('Mot de passe refusé');
    await page.screenshot({
      path: join(outDir, `dots-${theme}.png`),
      clip: { x: 0, y: 0, width: 620, height: 420 },
    });
    expect(await violations(page)).toEqual([]);

    await page.mouse.move(900, 600);
    await page.getByRole('button', { name: /^Notifications ?, 4 non lues$/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Notifications' });
    await expect(dialog.getByText('Gmail : Mot de passe refusé')).toBeVisible();
    await settle(page);
    await page.screenshot({ path: join(outDir, `notifications-${theme}.png`) });
    expect(await violations(page)).toEqual([]);

    await dialog.getByRole('link', { name: 'Voir : Gmail : Mot de passe refusé' }).click();
    await expect(page).toHaveURL(new RegExp(`/status\\?account=${GMAIL}$`));
    await expect(page.getByRole('heading', { level: 2, name: 'Gmail' })).toBeFocused();
  });
}

test('the dots follow the page clock: an account that stops syncing turns orange without any event', async ({
  page,
}) => {
  await page.clock.install({ time: NOW });
  await page.goto('/mail');
  const perso = page
    .getByRole('navigation', { name: 'Boîtes aux lettres' })
    .getByRole('button', { name: /^Perso/ });
  await expect(perso).toHaveAccessibleDescription(/^Synchronisé/);
  // The mock server stops moving the last sync forward: 20 minutes later nothing has synced.
  await page.evaluate(() => {
    (window as unknown as { __mockSyncFrozen: boolean }).__mockSyncFrozen = true;
  });
  await page.clock.runFor(20 * 60_000);
  await expect(perso).toHaveAccessibleDescription(/^Aucune synchronisation réussie depuis 2\d min\.$/);
});
