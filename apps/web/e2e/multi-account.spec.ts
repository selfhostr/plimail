// Several accounts without confusion, at 1440×900 in both themes: the colour of each account in the left
// column and on the rows, the quick filter, the order of the accounts, "Aller au compte", and the colour
// choice in Réglages > Comptes. axe on each; the captures go to test-results/multi-account for the PR.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'multi-account');
const NOW = new Date('2026-12-01T09:00:00+01:00');

/**
 * The server's theme preference wins over the cached one, and the mock server keeps it only while the page
 * lives: pick the theme in Réglages as a user does, then move to `path` without a reload.
 */
async function open(page: Page, path: string, theme: string) {
  await page.clock.setFixedTime(NOW);
  await page.goto('/settings/general');
  await page.evaluate(() => document.fonts.ready);
  await page.getByText(theme === 'light' ? 'Clair' : 'Sombre', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  await page.waitForLoadState('networkidle');
}

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (
      window as unknown as {
        axe: { run: (c: Document, o: object) => Promise<{ violations: unknown[] }> };
      }
    ).axe;
    const found = (await axe.run(document, { iframes: false })).violations as {
      id: string;
      nodes: { target: unknown }[];
    }[];
    return found.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }));
  });
}

async function capture(page: Page, name: string, theme: string) {
  mkdirSync(outDir, { recursive: true });
  await page.mouse.move(1400, 880);
  await page.screenshot({ path: join(outDir, `${name}-${theme}.png`) });
}

for (const theme of ['dark', 'light']) {
  test.describe(theme, () => {
    test('colours and marks in the unified inbox, no account filter', async ({ page }) => {
      await open(page, '/mail', theme);
      const list = page.getByRole('region', { name: 'Liste des mails' });
      await expect(list.locator('[data-account-mark]').first()).toBeVisible();
      await capture(page, 'unified', theme);
      expect(await violations(page)).toEqual([]);
      // Retour 73: no account filter above the list; the mark on each row is what tells accounts apart.
      await expect(list.getByRole('group', { name: 'Filtrer par compte' })).toHaveCount(0);
    });

    // a3ed5886c: the mailbox chip shows only when it tells something the recipient line does not.
    test('reading says which account the mail came to, unless it went to that very address', async ({
      page,
    }) => {
      const pane = page.getByRole('region', { name: 'Lecture' });
      // Sent to noe@selfhostr.test, the address of the selfhostr mailbox: the recipient line already says it.
      await open(page, '/mail?m=00000000-0000-4000-8000-000000007001', theme);
      await expect(pane.getByRole('heading', { name: 'Re: shadow run G3', level: 2 })).toBeVisible();
      await expect(pane.locator('[data-account-tag]')).toHaveCount(0);
      // A mail of the Perso mailbox that went to someone else: the chip names the mailbox.
      await open(page, '/mail?m=00000000-0000-4000-8000-000000007802', theme);
      await expect(pane.getByRole('heading', { name: 'Ma demande de carte', level: 2 })).toBeVisible();
      await expect(pane.locator('[data-account-tag]')).toBeVisible();
      await expect(pane.locator('[data-account-tag]')).toHaveText('Perso');
      await capture(page, 'reading', theme);
      expect(await violations(page)).toEqual([]);
    });

    test('go to an account from the palette and with g then a digit', async ({ page }) => {
      await open(page, '/calendar', theme);
      await page.keyboard.press('Control+k');
      const palette = page.getByRole('dialog', { name: 'Palette de commandes' });
      await palette.getByRole('searchbox').fill('compte');
      await expect(palette.getByRole('menuitem', { name: /Aller au compte Gmail/ })).toBeVisible();
      // The search box points at the focused row (aria-activedescendant); while the list is still filtering
      // it may name a row that has just left, which axe reports: let it settle.
      await expect
        .poll(() =>
          page.evaluate(() => {
            const id = document
              .querySelector('[role="dialog"] input[type="search"]')
              ?.getAttribute('aria-activedescendant');
            return !id || !!document.getElementById(id);
          }),
        )
        .toBe(true);
      await capture(page, 'palette', theme);
      expect(await violations(page)).toEqual([]);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.keyboard.press('g');
      await page.keyboard.press('3');
      await expect(page).toHaveURL(/\/mail\/.+\/INBOX$/);
    });

    test('choose the colour of an account in the settings', async ({ page }) => {
      await open(page, '/settings/accounts', theme);
      await page.getByRole('button', { name: /^Plus d.actions.*Gmail/i }).click();
      await page.getByRole('menuitem', { name: /Modifier/ }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('radiogroup', { name: 'Couleur' })).toBeVisible();
      const violet = page.getByRole('radio', { name: 'Couleur violet' });
      await page.locator('label', { has: violet }).click();
      await expect(violet).toBeChecked();
      await capture(page, 'settings-color', theme);
      expect(await violations(page)).toEqual([]);
    });
  });
}
