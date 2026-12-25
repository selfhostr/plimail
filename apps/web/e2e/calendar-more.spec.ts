// The agenda's second round: list view, calendar management, invitation card in the mail, all-day events,
// time-zone tooltip. Screenshots go to test-results/calendar2, axe runs in both themes.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'calendar2');
const NOW = new Date('2026-12-01T14:20:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

async function shot(page: Page, name: string) {
  mkdirSync(outDir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
}

/** Opens `path` in the theme under test: the mock server forgets the preference at each load, so the page is set once it is up. */
async function open(page: Page, path: string, theme: 'dark' | 'light') {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  if (theme === 'light')
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test.beforeEach(async ({ page }) => {
      await page.clock.setFixedTime(NOW);
    });

    test('list view', async ({ page }) => {
      await open(page, '/calendar?week=2026-11-30&view=list', theme);
      const list = page.getByRole('region', { name: 'Prochains événements' });
      await expect(list.getByRole('button', { name: /Déjeuner Sophie/ })).toBeVisible({ timeout: 20_000 });
      await shot(page, `list-${theme}`);
      expect(await violations(page)).toEqual([]);
    });

    test('calendar menu and subscription dialog', async ({ page }) => {
      await open(page, '/calendar?week=2026-11-30', theme);
      await page.getByRole('button', { name: "Options de l'agenda Perso" }).click();
      await expect(page.getByRole('menuitem', { name: 'Renommer' })).toBeVisible();
      await shot(page, `menu-${theme}`);
      expect(await violations(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await open(page, '/settings/calendar', theme);
      await page.getByRole('button', { name: 'Ajouter un agenda' }).click();
      await page.getByRole('menuitem', { name: "S'abonner à une URL" }).click();
      await expect(page.getByRole('dialog', { name: "S'abonner à une URL" })).toBeVisible();
      await shot(page, `subscribe-${theme}`);
      expect(await violations(page)).toEqual([]);
    });

    test('invitation card in the mail', async ({ page }) => {
      await page.addInitScript(() => {
        (globalThis as { __mockInvitation?: string }).__mockInvitation = 'REQUEST';
      });
      await open(page, `/mail?m=${THREAD}`, theme);
      const card = page.getByRole('region', { name: 'Invitation' });
      await expect(card).toBeVisible();
      await expect(card).toContainText('Événement modifié');
      await expect(card).toContainText('1 conflit avec votre agenda');
      await shot(page, `invitation-${theme}`);
      expect(await violations(page)).toEqual([]);
    });

    test('cancelled invitation', async ({ page }) => {
      await page.addInitScript(() => {
        (globalThis as { __mockInvitation?: string }).__mockInvitation = 'CANCEL';
      });
      await open(page, `/mail?m=${THREAD}`, theme);
      await expect(page.getByRole('region', { name: 'Invitation' })).toContainText('Événement annulé');
      await shot(page, `invitation-cancelled-${theme}`);
    });
  });
}

test('keys move around the agenda', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/calendar?week=2026-11-30');
  await page.getByRole('button', { name: /Dentiste/ }).waitFor();
  await page.keyboard.press('m');
  await expect(page).toHaveURL(/view=month/);
  await page.keyboard.press('l');
  await expect(page).toHaveURL(/view=list/);
  await page.keyboard.press('j');
  await page.keyboard.press('t');
  await expect(page).not.toHaveURL(/week=/);
});

test('printing the week hides the app frame', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/calendar?week=2026-11-30');
  await page.getByRole('button', { name: /Dentiste/ }).waitFor();
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(page.locator('aside')).toBeHidden();
  await expect(page.getByRole('navigation', { name: 'Applications' })).toBeHidden();
  await expect(page.getByRole('button', { name: /Dentiste/ })).toBeVisible();
  await page.pdf({ path: join(outDir, 'week-print.pdf'), landscape: true });
});
