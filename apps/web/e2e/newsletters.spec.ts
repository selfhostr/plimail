// The Newsletters page in a real browser, on the mock senders: axe, the question, the outcome, light and dark.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'newsletters');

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

for (const scheme of ['light', 'dark'] as const) {
  test(`the list, the question and the outcome, ${scheme}`, async ({ page }) => {
    // Light is picked in Réglages like a user does; the mock server keeps it only while the page lives.
    if (scheme === 'light') {
      await page.goto('/settings/general');
      await page.getByText('Clair', { exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await page.waitForLoadState('networkidle');
      await page.evaluate(() => {
        history.pushState({}, '', '/mail');
        dispatchEvent(new PopStateEvent('popstate'));
      });
    } else await page.goto('/mail');
    await page.getByRole('link', { name: 'Newsletters' }).click();
    await expect(page.getByRole('heading', { name: 'Abonnements' })).toBeVisible();
    await axe(page);
    await shot(page, `list-${scheme}`);

    await page.getByRole('button', { name: 'Se désabonner, Lumen Déco' }).click();
    const dialog = page.getByRole('dialog', { name: 'Se désabonner de Lumen Déco ?' });
    await expect(dialog).toBeVisible();
    await axe(page);
    await shot(page, `question-${scheme}`);
    await dialog.getByRole('combobox').selectOption('archive');
    await dialog.getByRole('button', { name: 'Se désabonner' }).click();
    await expect(page.getByRole('region', { name: 'Désabonnés' }).getByText('Lumen Déco')).toBeVisible();
    await shot(page, `done-${scheme}`);
  });
}
