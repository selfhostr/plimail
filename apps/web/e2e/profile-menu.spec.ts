// The profile menu of the app bar as the validated mockup, dark and light: closed, open, the status unfolded, the
// pencil on the photo; axe on each. The screenshots go to test-results/profile-menu.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'profile-menu');
const PROFILE = /^Noé ?Profil et réglages$/;

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Element) => Promise<{ violations: unknown[] }> } })
      .axe;
    const menu = document.querySelector('[data-trigger="DialogTrigger"]') as Element;
    return (await axe.run(menu)).violations;
  });
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test.beforeEach(async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await page.goto('/settings/general');
      if (theme === 'light') {
        await page.getByText('Clair', { exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      }
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page
        .getByRole('navigation', { name: 'Applications' })
        .getByRole('link', { name: 'Courrier' })
        .click();
      await expect(page.getByRole('button', { name: PROFILE })).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
    });

    test('closed, open, the status unfolded, the name edited', async ({ page }) => {
      const bar = page.getByRole('button', { name: PROFILE });
      await page.screenshot({
        path: join(outDir, `${theme}-closed.png`),
        clip: { x: 0, y: 700, width: 420, height: 200 },
      });
      await bar.click();
      const menu = page.getByRole('dialog', { name: /Profil et réglages/ });
      await expect(menu).toBeVisible();
      // Outside the Messagerie the head wears the initials: no pencil, no photo actions.
      await expect(menu.getByRole('button', { name: 'Modifier la photo' })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: join(outDir, `${theme}-open.png`),
        clip: { x: 0, y: 380, width: 420, height: 520 },
      });
      expect(await violations(page)).toEqual([]);
      await menu.getByRole('menuitem', { expanded: false }).click();
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: join(outDir, `${theme}-status.png`),
        clip: { x: 0, y: 230, width: 420, height: 670 },
      });
      expect(await violations(page)).toEqual([]);
      await menu.getByRole('button', { name: /Modifier le nom et la fonction/ }).click();
      await page.screenshot({
        path: join(outDir, `${theme}-edit.png`),
        clip: { x: 0, y: 230, width: 420, height: 670 },
      });
    });
  });
}

// The Messagerie is the one page with the photo: the pencil opens « Changer » and « Retirer ».
test('the pencil on the photo, on the Messagerie only', async ({ page }) => {
  mkdirSync(outDir, { recursive: true });
  await page.goto('/chat');
  await page.getByRole('button', { name: PROFILE }).click();
  const menu = page.getByRole('dialog', { name: /Profil et réglages/ });
  await expect(menu.getByRole('button', { name: 'Modifier la photo' })).toBeVisible();
  await menu.getByRole('button', { name: 'Modifier la photo' }).click();
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: join(outDir, 'chat-photo-actions.png'),
    clip: { x: 0, y: 230, width: 420, height: 670 },
  });
});
