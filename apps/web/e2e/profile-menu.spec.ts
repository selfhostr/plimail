// The profile menu is the app's menu, not a one-off: same popover, same items, same height as the reading pane's
// « Plus d'actions » menu; « Se déconnecter » in the danger red.
import { expect, type Page, test } from '@playwright/test';

async function measure(page: Page) {
  return page.evaluate(() => {
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    const pop = menu?.closest<HTMLElement>('[data-trigger]');
    const item = menu?.querySelector<HTMLElement>('[role="menuitem"]');
    if (!pop || !menu || !item) throw new Error('no menu');
    const p = getComputedStyle(pop);
    const i = getComputedStyle(item);
    return {
      radius: p.borderTopLeftRadius,
      padding: p.padding,
      border: p.borderTopWidth,
      itemHeight: item.getBoundingClientRect().height,
      itemPadding: i.padding,
      itemRadius: i.borderTopLeftRadius,
      fontSize: i.fontSize,
      fontFamily: i.fontFamily,
      gap: getComputedStyle(menu).rowGap,
    };
  });
}

test('the profile menu has the size, type, padding and radius of the shared menu', async ({ page }) => {
  // The reading pane's « Plus d'actions » menu: the same shared menu, with an icon on each item as here.
  await page.goto('/mail?m=00000000-0000-4000-8000-000000007001');
  await page.getByRole('button', { name: "Plus d'actions" }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  const shared = await measure(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.getByRole('button', { name: /Profil et réglages/ }).click();
  await expect(page.getByRole('menu', { name: /profil/i })).toBeVisible();
  const profile = await measure(page);
  expect(profile).toEqual(shared);
});

test('« Se déconnecter » wears the danger red, the others the ink', async ({ page }) => {
  await page.goto('/mail');
  await page.getByRole('button', { name: /Profil et réglages/ }).click();
  const out = page.getByRole('menuitem', { name: 'Se déconnecter' });
  const settings = page.getByRole('menuitem', { name: 'Réglages' });
  const red = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--c-warning-ink)';
    document.body.append(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });
  await expect(out).toHaveCSS('color', red);
  await expect(out.locator('svg')).toHaveCSS('color', red);
  await expect(settings).not.toHaveCSS('color', red);
});

test('the profile menu has no account switching: Réglages, Contacts, Aide, Se déconnecter', async ({
  page,
}) => {
  await page.goto('/mail');
  await page.getByRole('button', { name: /Profil et réglages/ }).click();
  await expect(page.getByRole('menuitem')).toHaveText(['Réglages', 'Contacts', 'Aide', 'Se déconnecter']);
});

test('no call carries a user header any more', async ({ page }) => {
  const headers: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/') && r.headers()['x-plimail-user']) headers.push(r.url());
  });
  await page.goto('/mail');
  await page.waitForLoadState('networkidle');
  expect(headers).toEqual([]);
});
