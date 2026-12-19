// The left column: folded and unfolded by its edge handle, Écrire working and centred folded or not, a chip per mailbox when folded.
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
      // No fold button: the edge handle does it.
      await expect(page.getByRole('button', { name: /colonne de gauche/ })).toHaveCount(0);
      if (compact) {
        const chips = page.locator('[data-chip]');
        expect(await chips.count()).toBeGreaterThan(2);
        await expect(page.getByRole('link', { name: 'Toutes les boîtes', exact: false })).toBeVisible();
        // Écrire is centred in the folded column, on the axis of the chips, as round and as big as they are.
        const w = await write.boundingBox();
        expect(
          Math.abs((w?.x ?? 0) + (w?.width ?? 0) / 2 - (asideBox?.x ?? 0) - (asideBox?.width ?? 0) / 2),
        ).toBeLessThan(1.5);
        const chip = await chips.first().boundingBox();
        expect(w?.width).toBe(chip?.width);
        expect(w?.height).toBe(chip?.height);
        expect(Math.abs((w?.x ?? 0) - (chip?.x ?? 0))).toBeLessThan(1.5);
      }
      await page.screenshot({ path: join(outDir, `${theme}-${compact ? 'folded' : 'open'}.png`) });
      await write.click();
      await expect(page.getByRole('region', { name: 'Nouveau message' })).toBeVisible();
    });
  }
}

test('Ctrl B folds, and the edge handle folds when dragged left and unfolds when dragged right', async ({
  page,
}) => {
  await open(page, 'dark', false);
  await page.keyboard.press('Control+b');
  await expect(page.locator('aside')).toHaveAttribute('data-compact', '');
  await page.keyboard.press('Control+b');
  await expect(page.locator('aside')).not.toHaveAttribute('data-compact', '');
  const handle = page.getByRole('separator', { name: 'Largeur de la colonne de gauche' });
  const box = await handle.boundingBox();
  const y = (box?.y ?? 0) + 300;
  const x = (box?.x ?? 0) + 3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(80, y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('aside')).toHaveAttribute('data-compact', '');
  const again = await handle.boundingBox();
  await page.mouse.move((again?.x ?? 0) + 3, y);
  await page.mouse.down();
  await page.mouse.move(300, y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('aside')).not.toHaveAttribute('data-compact', '');
});

// b993f20f6: with Discussions the bar holds five apps and the name has no room left, the initial stands alone
// (BottomBar.module.css `[data-crowded]`), whatever the width of the column.
test('the profile shows the initial alone: Discussions leaves the name no room', async ({ page }) => {
  await open(page, 'dark', false);
  const profile = page.locator('aside').getByRole('button', { name: /Profil et réglages/ });
  await expect(profile).toBeVisible();
  await expect(profile.locator('[class*="_avatar_"]').first()).toBeVisible();
  await expect(page.locator('aside [class*="_name_"]').first()).toBeHidden();
  await page.screenshot({
    path: join(outDir, 'profile-260.png'),
    clip: { x: 0, y: 820, width: 300, height: 80 },
  });
  await page.evaluate(() => localStorage.setItem('plimail.sidebar.width', '200'));
  await page.reload();
  await expect(page.getByRole('region', { name: 'Liste des mails' })).toBeVisible();
  await expect(profile.locator('[class*="_avatar_"]').first()).toBeVisible();
  await expect(page.locator('aside [class*="_name_"]').first()).toBeHidden();
  await page.screenshot({
    path: join(outDir, 'profile-200.png'),
    clip: { x: 0, y: 820, width: 300, height: 80 },
  });
});

test('hovering a row shows only the favourite star', async ({ page }) => {
  await open(page, 'dark', false);
  const row = page.locator('[data-row]').first();
  await row.hover();
  await expect(row.getByRole('button', { name: 'Suivre ce mail' })).toBeVisible();
  for (const name of ['Archiver', 'Supprimer'])
    await expect(row.getByRole('button', { name, exact: true })).toHaveCount(0);
  await page.screenshot({
    path: join(outDir, 'row-hover.png'),
    clip: { x: 260, y: 0, width: 600, height: 300 },
  });
});

test('a chip goes to its mailbox inbox', async ({ page }) => {
  await open(page, 'dark', true);
  const chip = page.locator('[data-chip]').nth(1);
  const name = await chip.textContent();
  await chip.click();
  await expect(page).toHaveURL(/\/mail\/[^/]+\/INBOX/i);
  expect(name).toBeTruthy();
});
