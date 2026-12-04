// The left column: the fold button out of the flow, Écrire working folded or not, a chip per mailbox when folded.
// Captures in both themes, normal and folded, for a look by eye.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'sidebar');
mkdirSync(outDir, { recursive: true });
const NOW = new Date('2026-11-30T12:00:00+01:00');

async function open(page: Page, theme: 'dark' | 'light', compact: boolean) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript((c) => localStorage.setItem('plimail.sidebar.compact', c ? '1' : '0'), compact);
  await page.goto('/settings/general');
  if (theme === 'light') {
    await page.getByText('Clair', { exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  }
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => {
    history.pushState({}, '', '/mail');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('region', { name: 'Liste des mails' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const theme of ['dark', 'light'] as const) {
  for (const compact of [false, true]) {
    test(`sidebar ${theme} ${compact ? 'folded' : 'open'}`, async ({ page }) => {
      await open(page, theme, compact);
      const aside = page.locator('aside');
      const write = page.getByRole('button', { name: 'Écrire' });
      // Écrire sits at the top of the column, where the mockup puts it, whatever the fold button does.
      const box = await write.boundingBox();
      const asideBox = await aside.boundingBox();
      expect(box?.y).toBeGreaterThanOrEqual(asideBox?.y ?? 0);
      expect(box?.y).toBeLessThan(60);
      // The fold button takes no room: showing it moves nothing.
      const before = await page.getByRole('main').boundingBox();
      await aside.hover();
      const fold = page.getByRole('button', { name: /(Replier|Déplier) la colonne de gauche/ });
      await expect(fold).toBeVisible();
      expect(await page.getByRole('main').boundingBox()).toEqual(before);
      if (compact) {
        const chips = page.locator('[data-chip]');
        expect(await chips.count()).toBeGreaterThan(2);
        await expect(page.getByRole('link', { name: 'Toutes les boîtes', exact: false })).toBeVisible();
      }
      await page.screenshot({ path: join(outDir, `${theme}-${compact ? 'folded' : 'open'}.png`) });
      await write.click();
      await expect(page.getByRole('region', { name: 'Nouveau message' })).toBeVisible();
    });
  }
}

test('the fold button toggles with Ctrl B and with the keyboard', async ({ page }) => {
  await open(page, 'dark', false);
  await page.keyboard.press('Control+b');
  await expect(page.locator('aside')).toHaveAttribute('data-compact', '');
  await page.getByRole('button', { name: /Déplier la colonne de gauche/ }).focus();
  await expect(page.getByRole('button', { name: /Déplier la colonne de gauche/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('aside')).not.toHaveAttribute('data-compact', '');
});

test('a chip goes to its mailbox inbox', async ({ page }) => {
  await open(page, 'dark', true);
  const chip = page.locator('[data-chip]').nth(1);
  // The name is a hidden text (an aria-label would hide the visible letters from it).
  const name = (await chip.textContent())?.trim();
  await chip.click();
  await expect(page).toHaveURL(/\/mail\/[^/]+\/INBOX/i);
  expect(name).toBeTruthy();
});
