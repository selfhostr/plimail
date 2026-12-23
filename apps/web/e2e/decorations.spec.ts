// The decorations of the Messagerie in a real Chromium against the mock server (src/mocks/chatDecorations.ts): around
// the photos in the conversation, the list and the call tiles, the card of an author and its large photo, the picker of
// the profile menu, and the notice of a new one, in both themes. `DECO_SHOTS` (a folder) is where the screenshots go.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-12-23T10:00:00+01:00');
const ATELIER = '00000000-0000-4000-8000-000000007101';
const shots = process.env.DECO_SHOTS ?? join(import.meta.dirname, '..', 'test-results', 'decorations');

async function start(page: Page, light: boolean, scenario?: Record<string, unknown>) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(
    ({ light, scenario }) => {
      if (light) {
        localStorage.setItem('plimail.mock.theme', 'light');
        localStorage.setItem('plimail.theme', 'light');
      }
      if (scenario) localStorage.setItem('plimail.mock.deco', JSON.stringify(scenario));
    },
    { light, scenario },
  );
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

for (const light of [false, true]) {
  const theme = light ? 'light' : 'dark';

  test(`in the conversation, the list, the card and the large photo (${theme})`, async ({ page }) => {
    await start(page, light, { mine: 'cosmos' });
    await page.goto('/chat');
    const people = page.getByRole('list', { name: 'Personnes' });
    await expect(people.getByRole('link', { name: /Théo/ })).toBeVisible();
    await expect(page.locator('img[data-decoration]').first()).toBeVisible();
    // The frame is in the first 128 px file in the lists; no photo is ever blocked by it.
    const img = page.locator('[data-decoration="foudre"]').first();
    await expect(img).toBeVisible();
    expect(await img.evaluate((e) => getComputedStyle(e).pointerEvents)).toBe('none');
    await shot(page, `discussion-${theme}`);

    await page.getByRole('button', { name: 'Profil de Théo Rossier' }).first().click();
    const card = page.getByRole('dialog', { name: 'Théo Rossier' });
    await expect(card).toBeVisible();
    await expect(card.locator('[data-decoration="foudre"]')).toBeVisible();
    await shot(page, `card-${theme}`);
    await card.getByRole('button', { name: 'Photo de Théo Rossier' }).click();
    const large = page.getByRole('dialog', { name: 'Photo de Théo Rossier' });
    await expect(large).toBeVisible();
    await shot(page, `large-${theme}`);
    await page.keyboard.press('Escape');
    await expect(large).toBeHidden();
  });

  test(`the picker of the profile menu (${theme})`, async ({ page }) => {
    await start(page, light, { days: 4 });
    await page.goto('/chat');
    await page.getByRole('button', { name: /^Noé ?Profil et réglages$/ }).click();
    await page.getByRole('menuitem', { name: /Décoration/ }).click();
    const grid = page.getByRole('radiogroup', { name: 'Décoration' });
    await expect(grid).toBeVisible();
    await page.getByRole('radio', { name: /^Diamant/ }).click();
    await expect(page.getByRole('radio', { name: /^Diamant/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('radio', { name: /^Foudre/ })).toHaveAttribute('aria-disabled', 'false');
    await expect(page.getByRole('radio', { name: /^Inferno/ })).toContainText('Demain');
    await expect(page.getByRole('radio', { name: /^Mythique/ })).toContainText('Réservée aux contributeurs');
    await page.waitForLoadState('networkidle');
    await shot(page, `grid-${theme}`);
    await page.keyboard.press('Escape');
    await expect(grid).toBeHidden();
    // Worn at once: the photo in the conversation carries it.
    await expect(page.locator('[data-decoration="diamant"]').first()).toBeVisible();
  });

  test(`the notice of a new decoration, told once (${theme})`, async ({ page }) => {
    await start(page, light, { days: 2, counted: false });
    await page.goto('/chat');
    const notice = page.getByText('Nouvelle décoration : Foudre');
    await expect(notice).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Porter' })).toBeVisible();
    await shot(page, `notice-${theme}`);
    await page.getByRole('button', { name: 'Porter' }).click();
    await expect(page.locator('[data-decoration="foudre"]').first()).toBeVisible();
  });

  test(`the call tiles keep the speaking ring above the frame (${theme})`, async ({ page }) => {
    await start(page, light);
    await page.goto(`/chat?room=${ATELIER}`);
    await page.getByRole('button', { name: 'Rejoindre' }).click();
    const tiles = page.getByRole('list', { name: 'Participants' });
    await expect(tiles.getByText('Théo Rossier')).toBeVisible();
    await page.evaluate(`window.__mockRooms.patch('00000000-0000-4000-8000-000000000901', { speaking: true })`);
    await expect(tiles.locator('[data-decoration="foudre"]')).toBeVisible();
    await shot(page, `call-${theme}`);
  });
}
