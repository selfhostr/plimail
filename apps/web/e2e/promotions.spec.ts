// The Promotions folder in a real browser, on the mock mailbox: the folder of a mailbox, a correction, the setting and the offer,
// with axe, light and dark.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'promotions');

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const run = (
      window as unknown as {
        axe: {
          run: (ctx: Document, opts: object) => Promise<{ violations: { id: string; nodes: unknown[] }[] }>;
        };
      }
    ).axe;
    return (await run.run(document, { iframes: false })).violations;
  });
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

async function shot(page: Page, name: string) {
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
}

test.setTimeout(60_000);
test.use({ actionTimeout: 8_000 });

for (const scheme of ['light', 'dark'] as const) {
  test(`the folder, a correction and the setting, ${scheme}`, async ({ page }) => {
    await page.addInitScript((theme) => {
      localStorage.setItem('plimail.mock.theme', theme);
      localStorage.setItem('plimail.mock.promotions', 'on');
    }, scheme);
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/mail');
    await page
      .getByRole('link', { name: /^Promotions/ })
      .first()
      .click();
    await page.getByRole('link', { name: /^Lumen Déco/ }).click();
    await expect(page.getByText('Rangé ici comme promotion.')).toBeVisible();
    await page.waitForTimeout(600);
    await axe(page);
    await shot(page, `view-${scheme}`);

    await page.getByRole('button', { name: 'Ce n’est pas une promotion' }).click();
    await expect(page.getByText('Remis dans Réception. Lumen Déco y restera.')).toBeVisible();
    await page.waitForTimeout(600);
    await shot(page, `corrected-${scheme}`);

    await page.goto('/settings/mail');
    await page.getByRole('button', { name: 'Gérer : Ranger les promotions à part' }).click();
    const dialog = page.getByRole('dialog', { name: 'Ranger les promotions à part' });
    await expect(dialog.getByText('Gmail les trie déjà lui-même.')).toBeVisible();
    await page.waitForTimeout(600);
    await axe(page);
    await shot(page, `setting-${scheme}`);
    await dialog.getByRole('switch', { checked: false }).and(dialog.locator(':enabled')).first().click();
    await expect(page.getByRole('button', { name: 'Ranger', exact: true })).toBeVisible();
    await page.waitForTimeout(600);
    await axe(page);
    await shot(page, `question-${scheme}`);
  });

  test(`the offer above the inbox, ${scheme}`, async ({ page }) => {
    await page.addInitScript((theme) => {
      localStorage.setItem('plimail.mock.theme', theme);
      localStorage.setItem('plimail.mock.promotions', 'offer');
    }, scheme);
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/mail');
    await expect(page.getByRole('region', { name: 'Proposition' })).toBeVisible({ timeout: 20_000 });
    await axe(page);
    await shot(page, `offer-${scheme}`);
  });
}
