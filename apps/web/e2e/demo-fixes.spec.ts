// The sidebar tree and the calendar colors, captured at 1440×900 and checked by axe.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { outDir } from './visual.ts';

const require = createRequire(import.meta.url);
const NOW = new Date('2026-12-01T14:20:00+01:00');

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe.run;
    return (await run(document)).violations;
  });
}

test('the Association folders are a tree that folds', async ({ page }) => {
  mkdirSync(outDir, { recursive: true });
  await page.goto('/mail/00000000-0000-4000-8000-000000000105/INBOX');
  const nav = page.getByRole('navigation', { name: 'Boîtes aux lettres' });
  await expect(nav.getByRole('link', { name: /^Copropriété/ })).toBeVisible();
  await page.screenshot({ path: join(outDir, 'folders-tree.png'), clip: { x: 0, y: 0, width: 360, height: 760 } });
  expect(await axe(page)).toEqual([]);
  await nav.getByRole('button', { name: 'Replier Projets' }).click();
  await expect(nav.getByRole('link', { name: /^Copropriété/ })).toHaveCount(0);
  await page.reload();
  await expect(nav.getByRole('button', { name: 'Déplier Projets' })).toBeVisible();
  await page.screenshot({ path: join(outDir, 'folders-tree-folded.png'), clip: { x: 0, y: 0, width: 360, height: 760 } });
});

test('the events take the color of their calendar', async ({ page }) => {
  mkdirSync(outDir, { recursive: true });
  await page.clock.setFixedTime(NOW);
  await page.goto('/calendar?week=2026-11-30');
  const event = page.getByRole('button', { name: /Déjeuner Sophie/ });
  await expect(event).toBeVisible();
  await expect(event).toHaveCSS('border-left-color', /rgb\((?!22, 25, 30)/);
  await page.screenshot({ path: join(outDir, 'calendar-colors.png') });
  expect(await axe(page)).toEqual([]);
});
