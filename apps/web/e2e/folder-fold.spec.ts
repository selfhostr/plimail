// The chevron that folds a folder (retour Noé: "c'est galère de cliquer sur le bouton"): its target is at least
// 24 × 24 and as tall as the row, and a click on its very edge still folds. A click on the folder's own row
// opens the folder and leaves the subfolders as they were. Against the MSW mailbox: the Association account
// has Archives and its subfolder 2025.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'folder-fold');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const ASSO = '00000000-0000-4000-8000-000000000105';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

const nav = (page: Page) => page.getByRole('navigation', { name: 'Boîtes aux lettres' });

async function open(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail/${ASSO}/INBOX`);
  await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toBeVisible();
}

test('the fold chevron is a 24 px target the height of its row, and its edge folds', async ({ page }) => {
  await open(page);
  const fold = nav(page).getByRole('button', { name: 'Replier Archives' });
  const link = nav(page).locator(`a[href="/mail/${ASSO}/Archive"]`);
  const b = (await fold.boundingBox()) as { x: number; y: number; width: number; height: number };
  const l = (await link.boundingBox()) as { x: number; y: number; width: number; height: number };
  await page.screenshot({
    path: join(outDir, 'before-click.png'),
    clip: { x: 0, y: 0, width: 360, height: 700 },
  });
  expect(b.width).toBeGreaterThanOrEqual(24);
  expect(b.height).toBeGreaterThanOrEqual(24);
  // The whole height of the row it belongs to.
  expect(b.height).toBeGreaterThanOrEqual(l.height - 1);
  // It never covers the folder's link: that one keeps its own clicks.
  expect(b.x + b.width).toBeLessThanOrEqual(l.x + 1);

  // The four corners, each a click on the very edge of the target.
  const corners = [
    [b.x + 1, b.y + 1],
    [b.x + b.width - 2, b.y + 1],
    [b.x + b.width - 2, b.y + b.height - 2],
    [b.x + 1, b.y + b.height - 2],
  ];
  for (const [x, y] of corners) {
    await page.mouse.click(x as number, y as number);
    await expect(nav(page).getByRole('button', { name: 'Déplier Archives' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toHaveCount(0);
    await page.mouse.click(x as number, y as number);
    await expect(nav(page).getByRole('button', { name: 'Replier Archives' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toBeVisible();
  }
  await page.screenshot({ path: join(outDir, 'after.png'), clip: { x: 0, y: 0, width: 360, height: 700 } });
});

test('a click on a folder with subfolders opens it and leaves them as they were', async ({ page }) => {
  await open(page);
  await nav(page).locator(`a[href="/mail/${ASSO}/Archive"]`).click();
  await expect(page).toHaveURL(/\/mail\/[^/]+\/Archive$/);
  await expect(nav(page).getByRole('button', { name: 'Replier Archives' })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toBeVisible();
});
