// Selecting several mails in the list like a desktop client: click opens one mail and clears the selection,
// Ctrl/Cmd click toggles, Shift click takes the range from the anchor, Shift+↑ ↓ extends it, Escape clears it.
// The bulk bar then acts on exactly those mails, also across accounts. axe in both themes.
import { createRequire } from 'node:module';
import { expect, type Locator, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const NOW = new Date('2026-12-01T09:00:00+01:00');

async function open(page: Page, theme: 'light' | 'dark', path = '/mail') {
  await page.clock.setFixedTime(NOW);
  await page.goto('/settings/general');
  await page.evaluate(() => document.fonts.ready);
  await page.getByText(theme === 'light' ? 'Clair' : 'Sombre', { exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await page.evaluate((to) => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await expect(list.getByRole('link').first()).toBeVisible();
  return list;
}

const link = (list: Locator, i: number) => list.locator('[data-row]').nth(i).locator('[data-msg-link]');
const checked = (list: Locator) => list.locator('[data-row][data-checked]');
const rowId = (list: Locator, i: number) => list.locator('[data-row]').nth(i).getAttribute('data-row');

async function noViolations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const found = await page.evaluate(async () => {
    const axe = (
      window as unknown as { axe: { run: (c: Document, o: object) => Promise<{ violations: unknown[] }> } }
    ).axe;
    return (await axe.run(document, { iframes: false })).violations;
  });
  expect(found, JSON.stringify(found, null, 2)).toEqual([]);
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test('click, Ctrl click, Shift click, Shift+arrows and Escape', async ({ page }) => {
      const list = await open(page, theme);
      // A plain click opens the mail and selects nothing.
      await link(list, 1).click();
      await expect.poll(() => new URL(page.url()).searchParams.get('m')).toBe(await rowId(list, 1));
      await expect(checked(list)).toHaveCount(0);

      // Shift click: the range from the opened mail, no browser text selection.
      await link(list, 4).click({ modifiers: ['Shift'] });
      await expect(checked(list)).toHaveCount(4);
      expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
      await expect(list.getByText('4 sélectionnés')).toBeVisible();
      await noViolations(page);

      // Ctrl click removes one from the middle, and adds another back.
      await link(list, 2).click({ modifiers: ['ControlOrMeta'] });
      await expect(checked(list)).toHaveCount(3);
      await expect(list.locator('[data-row]').nth(2)).not.toHaveAttribute('data-checked', '');
      await link(list, 6).click({ modifiers: ['ControlOrMeta'] });
      await expect(checked(list)).toHaveCount(4);

      // A plain click goes back to the one mail.
      await link(list, 0).click();
      await expect(checked(list)).toHaveCount(0);
      await expect(list.getByText(/sélectionnés?$/)).toHaveCount(0);

      // Shift+↓ extends from the row, Shift+↑ shrinks, Escape clears.
      await link(list, 0).focus();
      await page.keyboard.press('Shift+ArrowDown');
      await page.keyboard.press('Shift+ArrowDown');
      await expect(checked(list)).toHaveCount(3);
      await page.keyboard.press('Shift+ArrowUp');
      await expect(checked(list)).toHaveCount(2);
      await page.keyboard.press('Escape');
      await expect(checked(list)).toHaveCount(0);
    });

    test('the bar acts on the selection only, across accounts', async ({ page }) => {
      const list = await open(page, theme);
      const marks = await list
        .locator('[data-row]')
        .evaluateAll((rows) =>
          rows.slice(0, 12).map((r) => r.querySelector('[data-account-mark]')?.textContent ?? ''),
        );
      const other = marks.findIndex((m) => m !== marks[0]);
      expect(other, 'the fixtures list mails of two accounts').toBeGreaterThan(0);
      const a = await rowId(list, 0);
      const b = await rowId(list, other);
      const untouched = await rowId(list, 1 === other ? 2 : 1);
      await link(list, 0).click({ modifiers: ['ControlOrMeta'] });
      await link(list, other).click({ modifiers: ['ControlOrMeta'] });
      await expect(list.getByText('2 sélectionnés')).toBeVisible();
      // A folder of either account takes them (crossMove): the move is not greyed any more.
      await expect(list.getByRole('button', { name: 'Déplacer vers un dossier' })).toBeEnabled();
      await noViolations(page);

      await list.getByRole('button', { name: 'Archiver la sélection' }).click();
      await expect(list.locator(`[data-row="${a}"]`)).toHaveCount(0);
      await expect(list.locator(`[data-row="${b}"]`)).toHaveCount(0);
      await expect(list.locator(`[data-row="${untouched}"]`)).toHaveCount(1);
    });
  });
}

test('dragging a selected mail moves the whole selection', async ({ page }) => {
  // One account's Réception and its own Archives: a move inside the account.
  const list = await open(page, 'dark', '/mail/00000000-0000-4000-8000-000000000101/INBOX');
  const ids = [await rowId(list, 0), await rowId(list, 1)];
  const bystander = await rowId(list, 2);
  await link(list, 0).click({ modifiers: ['ControlOrMeta'] });
  await link(list, 1).click({ modifiers: ['ControlOrMeta'] });
  await expect(checked(list)).toHaveCount(2);
  const target = page
    .getByRole('navigation', { name: 'Boîtes aux lettres' })
    .getByRole('link', { name: 'Archives' })
    .first();
  await link(list, 0).dragTo(target);
  for (const id of ids) await expect(list.locator(`[data-row="${id}"]`)).toHaveCount(0);
  await expect(list.locator(`[data-row="${bystander}"]`)).toHaveCount(1);
});
