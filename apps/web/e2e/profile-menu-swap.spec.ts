// The profile menu of a user in an organisation is a lazy chunk (shell/BottomBar.tsx): the plain menu stands in
// until it has loaded. A click on the profile in between opens the plain menu, and the chat's must take over
// open, not leave the user with a menu that vanished under the pointer. The mock server's service worker serves
// the chunk, so it is held on the context, where the requests of a service worker are seen.
import { expect, test } from '@playwright/test';

for (const behind of ['/calendar', '/contacts'] as const) {
  test(`the menu opened before the chat's menu has loaded stays open when it takes over (${behind})`, async ({
    page,
  }) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = 0;
    await page.context().route(/\/assets\/ChatProfileMenu-[^/]*\.js/, async (route) => {
      held += 1;
      await gate;
      await route.continue();
    });
    await page.goto(behind);
    await page.getByRole('button', { name: /Profil et réglages/ }).click();
    // The plain menu: Réglages is there, the chat's status line is not.
    await expect(page.getByRole('menuitem', { name: 'Réglages' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Définir un statut personnalisé' })).toHaveCount(0);
    expect(held).toBe(1);
    release();
    // The chat's menu has taken over, and it is open.
    await expect(page.getByRole('button', { name: 'Définir un statut personnalisé' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Réglages' })).toBeVisible();
  });
}
