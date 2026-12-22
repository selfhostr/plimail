// The avatar of the rail: the plain profile menu, the one of the Messagerie (photo, name, status), and the icons
// of the rail that never lie over one another, whatever the width of the column. The screenshots go to test-results/profile-menu.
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
    const menu = document.querySelector('[data-placement]') as Element;
    return (await axe.run(menu)).violations;
  });
}

test.beforeEach(() => mkdirSync(outDir, { recursive: true }));

for (const path of ['/mail', '/chat'] as const) {
  test(`the profile menu on ${path}`, async ({ page }) => {
    await page.goto(path);
    await expect(page.getByRole('link', { name: /^Discussions/ })).toBeVisible();
    if (path === '/chat') await expect(page.locator('[data-photo]')).toBeVisible();
    await page.getByRole('button', { name: PROFILE }).click();
    await expect(page.getByRole('menuitem', { name: 'Réglages' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Contacts' })).toBeVisible();
    // Opened to the right of the avatar, its bottom edge on the avatar's, over the column.
    const [mb, ab] = await Promise.all([
      page.locator('[data-placement]').first().boundingBox(),
      page.getByRole('button', { name: PROFILE }).boundingBox(),
    ]);
    expect(mb?.x ?? 0).toBeGreaterThanOrEqual((ab?.x ?? 0) + (ab?.width ?? 0));
    expect(Math.abs((mb?.y ?? 0) + (mb?.height ?? 0) - ((ab?.y ?? 0) + (ab?.height ?? 0)))).toBeLessThan(2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outDir, `menu${path.replace('/', '-')}.png`) });
    expect(await violations(page)).toEqual([]);
    if (path === '/chat') {
      await page.getByRole('menuitem', { expanded: false }).click();
      await page.screenshot({ path: join(outDir, 'menu-chat-status.png') });
      expect(await violations(page)).toEqual([]);
    }
  });
}

for (const width of [200, 260, 420]) {
  test(`no icon of the rail lies over another with a column of ${width} px`, async ({ page }) => {
    await page.addInitScript((w) => {
      localStorage.setItem('plimail.sidebar.width', String(w));
      (window as unknown as { __mockSync: string }).__mockSync = 'trouble';
    }, width);
    await page.goto('/mail');
    await expect(page.getByRole('link', { name: /^Discussions/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Notifications/ })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: join(outDir, `rail-${width}.png`),
      clip: { x: 0, y: 640, width: 120, height: 260 },
    });
    const nav = page.getByRole('navigation', { name: 'Applications' });
    // Three apps, the bell, the assistant and the avatar: all inside the 56 px of the rail, whatever the column.
    const boxes = await Promise.all(
      (await nav.locator('a, button').all()).map(
        async (l) => (await l.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 },
      ),
    );
    expect(boxes).toHaveLength(6);
    for (const [i, a] of boxes.entries()) {
      expect(a.x + a.width).toBeLessThanOrEqual(56);
      for (const b of boxes.slice(i + 1)) {
        const over =
          a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        expect(over).toBe(false);
      }
    }
  });
}
