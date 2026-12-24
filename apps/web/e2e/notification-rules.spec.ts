// Réglages > Notifications with its rules (folders per account, important senders, quiet hours, muted threads)
// and the two choices of a message's "…" menu, in a real browser: axe dark and light, and captures.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'notification-rules');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const BANK = '00000000-0000-4000-8000-000000007101';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const run = (
      window as unknown as {
        axe: { run: (ctx: Document) => Promise<{ violations: { id: string; nodes: unknown[] }[] }> };
      }
    ).axe;
    return (await run.run(document)).violations;
  });
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: join(outDir, `${name}.png`) });
}

/** Goes to `path` inside the app: a reload would lose what the mock server keeps (the theme, the rules). */
async function go(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: the rules, then the message menu`, async ({ page }) => {
    await page.clock.setFixedTime(NOW);
    await page.goto('/settings/general');
    // The app is up (and has read the preferences) before anything is clicked or the route changes.
    await expect(page.getByRole('heading', { level: 1, name: 'Général' })).toBeVisible({ timeout: 15_000 });
    if (theme === 'light') await page.getByText('Clair', { exact: true }).click();
    await go(page, '/settings/notifications');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    await page.getByRole('button', { name: /Dossiers qui notifient pour Perso/ }).click();
    await page
      .getByRole('group', { name: 'Dossiers de Perso' })
      .getByRole('checkbox', { name: 'Archives' })
      .click();
    await expect(page.getByRole('checkbox', { name: 'Archives' })).toBeChecked();
    await expect(
      page.getByRole('button', { name: /Dossiers qui notifient pour Perso : Réception, Archives/ }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Gérer : Toujours me prévenir pour' }).click();
    const vips = page.getByRole('dialog', { name: 'Toujours me prévenir pour' });
    await vips.getByRole('textbox', { name: 'Adresse' }).fill('boss@corp.test');
    await vips.getByRole('button', { name: 'Ajouter' }).click();
    await expect(vips.getByText('boss@corp.test')).toBeVisible();
    await axe(page);
    await shot(page, `${theme}-always`);
    await page.keyboard.press('Escape');
    await expect(vips).toHaveCount(0);
    await expect(page.getByText('1 adresse', { exact: true })).toBeVisible();

    await page.getByRole('switch', { name: 'Heures calmes' }).click();
    await page.getByRole('button', { name: 'Modifier : Heures calmes' }).click();
    const quiet = page.getByRole('dialog', { name: 'Heures calmes' });
    await expect(quiet.getByRole('combobox', { name: 'De' })).toBeVisible();
    await axe(page);
    await shot(page, `${theme}-quiet`);
    await page.keyboard.press('Escape');
    await axe(page);
    await shot(page, `${theme}-settings`);
    await page.mouse.wheel(0, 900);
    await shot(page, `${theme}-settings-lower`);

    await go(page, `/mail?m=${BANK}`);
    const reading = page.getByRole('region', { name: 'Lecture' });
    await reading.getByRole('button', { name: "Plus d'actions" }).click();
    await expect(
      page.getByRole('menuitem', { name: 'Couper les notifications de la conversation' }),
    ).toBeVisible();
    await axe(page);
    await shot(page, `${theme}-menu`);
    await page.getByRole('menuitem', { name: 'Couper les notifications de la conversation' }).click();
    await expect(page.getByText('Cette conversation ne notifiera plus.')).toBeVisible();

    await go(page, '/settings/notifications');
    await page.getByRole('button', { name: 'Gérer : Conversations muettes' }).click();
    await expect(
      page.getByRole('list', { name: 'Conversations muettes' }).getByText("Calendrier de l'Avent"),
    ).toBeVisible();
  });
}
