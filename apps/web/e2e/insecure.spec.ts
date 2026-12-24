// An instance reached by http under a name of the local network, on the production build. The browser then hides what it
// keeps for https: `crypto.randomUUID`, the locks, the service worker, the clipboard. One call to them while a module
// loads is a blank page.
import { expect, type Page, test } from '@playwright/test';
import * as fx from '../src/mocks/fixtures.ts';

async function stubApi(page: Page, signedIn: boolean) {
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    const answer = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/api/auth/registration-status')
      return answer({ open: false, internalAuthDisabled: false });
    if (!signedIn) return answer({ error: 'Not authenticated' }, 401);
    if (pathname === '/api/auth/me') return answer({ user: fx.me });
    if (pathname === '/api/auth/preferences') return answer(fx.preferences);
    if (pathname === '/api/accounts') return answer(fx.accounts);
    if (pathname === '/api/mail/unread-counts') return answer(fx.unreadCounts);
    return answer({ error: 'not stubbed' }, 404);
  });
}

const errorsOf = (page: Page) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
};

test('the sign-in page is drawn', async ({ page }) => {
  const errors = errorsOf(page);
  await stubApi(page, false);
  await page.goto('/mail');
  await expect(page.getByRole('heading', { level: 1, name: 'Connexion' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('the app opens, writes a message and keeps it', async ({ page }) => {
  const errors = errorsOf(page);
  await stubApi(page, true);
  await page.goto('/mail');
  // The browser really hides them here.
  expect(
    await page.evaluate(() => [
      isSecureContext,
      'randomUUID' in crypto,
      'locks' in navigator,
      'serviceWorker' in navigator,
    ]),
  ).toEqual([false, false, false, false]);
  await expect(page.getByRole('navigation', { name: 'Boîtes aux lettres' })).toBeVisible();
  await page.getByRole('button', { name: 'Écrire', exact: true }).click();
  await page.getByRole('textbox', { name: 'Objet' }).fill('Bonjour en http');
  await expect
    .poll(() => page.evaluate(() => JSON.stringify(Object.entries(localStorage))))
    .toContain('Bonjour en http');
  // Leaves the front and comes back, as the tabs do.
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
  });
  expect(errors).toEqual([]);
});
