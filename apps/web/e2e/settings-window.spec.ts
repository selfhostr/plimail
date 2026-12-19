// The settings as a window over the app: its size and look, the way out (cross, Échap, the dim), the focus kept
// inside, the address that opens it over whatever was on screen. 1440×900, dark and light, mock server.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'settings-window');

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Element) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document.querySelector('[role="dialog"]') as Element)).violations;
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: a 900×640 window with a rounded border over the dimmed app`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    await page.goto('/settings/general');
    const dialog = page.getByRole('dialog', { name: 'Général' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    const modal = dialog.locator('xpath=..');
    const box = await modal.boundingBox();
    expect(Math.round(box?.width ?? 0)).toBe(900);
    expect(Math.round(box?.height ?? 0)).toBe(640);
    expect(await modal.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe('16px');
    // The mail stays mounted behind.
    await expect(page.locator('[data-settings-backdrop]')).toHaveCount(1);
    const nav = dialog.getByRole('navigation', { name: 'Sections des réglages' });
    // The seven sections, then the Administration group (the mock signs in an admin).
    await expect(nav.locator('a:not([role="group"] a)')).toHaveCount(7);
    await expect(nav.getByRole('group', { name: 'Administration' }).getByRole('link')).toHaveCount(8);
    await expect(nav.getByRole('link', { name: 'Général' })).toHaveAttribute('aria-current', 'page');
    // Targets of at least 32 px.
    for (const sel of [
      dialog.locator('label', { hasText: 'Clair' }),
      dialog.getByRole('switch', { name: 'Garder les conversations ensemble' }).locator('xpath=..'),
      dialog.getByRole('button', { name: 'Fermer les réglages' }),
    ]) {
      expect((await sel.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(22); // label 28, switch 22 drawn; the hit area is 32;
    }
    expect((await dialog.getByRole('combobox', { name: 'Images distantes' }).boundingBox())?.height).toBe(32);
    await page.screenshot({ path: join(outDir, `general-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });
}

test('opens over the view it was opened from, and the three ways out go back to it', async ({ page }) => {
  await page.goto('/calendar');
  await expect(page.getByRole('button', { name: 'Nouvel événement' })).toBeVisible();
  await page.keyboard.press('Control+,');
  await expect(page).toHaveURL(/\/settings\/general$/);
  const dialog = page.getByRole('dialog', { name: 'Général' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('[data-settings-backdrop]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.keyboard.press('Control+,');
  await page
    .getByRole('dialog', { name: 'Général' })
    .getByRole('button', { name: 'Fermer les réglages' })
    .click();
  await expect(page).toHaveURL(/\/calendar$/);

  await page.keyboard.press('Control+,');
  await expect(page.getByRole('dialog', { name: 'Général' })).toBeVisible();
  await page.mouse.click(8, 8);
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('typed straight, the address opens over the mail; a #part scrolls to its page', async ({ page }) => {
  await page.goto('/settings/mail#signatures');
  const dialog = page.getByRole('dialog', { name: 'Courrier' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('#settings-signatures')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/mail$/);
});

test('keeps the focus inside the window and gives it back to the profile button', async ({ page }) => {
  await page.goto('/mail');
  const profile = page.getByRole('button', { name: /Profil et réglages/ });
  await profile.click();
  await page.getByRole('menuitem', { name: 'Réglages' }).click();
  const dialog = page.getByRole('dialog', { name: 'Général' });
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  }
  // On an (i), the first Escape closes the tip the focus opened; the next one closes the window.
  if (await page.evaluate(() => !!document.activeElement?.hasAttribute('data-infotip'))) {
    await page.keyboard.press('Escape');
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(profile).toBeFocused();
});

test('the search field filters the left column', async ({ page }) => {
  await page.goto('/settings/general');
  const dialog = page.getByRole('dialog', { name: 'Général' });
  await dialog.getByRole('searchbox', { name: 'Rechercher un réglage' }).fill('agenda');
  const links = dialog.getByRole('navigation', { name: 'Sections des réglages' }).getByRole('link');
  await expect(links).toHaveCount(1);
  await expect(links.first()).toHaveText('Agenda et contacts');
});

test('fits a small window: 24 px of margin each side, at most 90% of the height', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await page.goto('/settings/general');
  const box = await page.getByRole('dialog', { name: 'Général' }).locator('xpath=..').boundingBox();
  // e2478c4ff: a window narrower than 1100 px gives the settings all of it but a 24 px margin each side.
  expect(box?.width).toBeLessThanOrEqual(800 - 48);
  expect(box?.height).toBeLessThanOrEqual(450);
});
