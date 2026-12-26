// A sign-out whose own files do not come (a slow phone, a build the server no longer has, no network), against the
// production build (see pwa.spec.ts for the stubs): the question about a text that would be lost still shows at once, the
// text is still there after « Annuler », and going on still ends on the sign-in page with nothing left behind.
import { expect, type Page, type Route, test } from '@playwright/test';
import * as fx from '../src/mocks/fixtures.ts';

const USER = 'plimail-offline-user';
/** The files that only a sign-out needs. */
const FILES = /\/assets\/(?:LeaveDialog|SignOutWaiting|leavePush|LoginPage)-[^/]+\.js$/;

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

type Server = { logout: 'answers' | 'silent'; drafts: 'refuses' | 'slow'; out: boolean };

async function stubApi(page: Page): Promise<Server> {
  const server: Server = { logout: 'answers', drafts: 'refuses', out: false };
  await page.route('**/api/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/auth/me')
      return server.out
        ? route.fulfill(json({ error: 'Not authenticated' }, 401))
        : route.fulfill(json({ user: { ...fx.me, hasLockPin: false } }));
    if (pathname === '/api/accounts') return route.fulfill(json(fx.accounts));
    if (pathname === '/api/mail/unread-counts') return route.fulfill(json(fx.unreadCounts));
    if (pathname === '/api/auth/logout') {
      if (server.logout === 'silent') return route.abort('connectionfailed');
      server.out = true;
      return route.fulfill(json({ ok: true, endSessionUrl: null }));
    }
    if (/draft/i.test(pathname) && server.drafts === 'slow') return;
    return route.fulfill(json({ error: 'not stubbed' }, /draft/i.test(pathname) ? 500 : 404));
  });
  return server;
}

/** The files stay on their way until `let go`, or are cut. */
async function withoutFiles(page: Page, how: 'held' | 'cut') {
  const held: Route[] = [];
  let on = true;
  await page.route(FILES, (route) => {
    if (!on) return route.continue();
    if (how === 'cut') return route.abort('connectionreset');
    held.push(route);
  });
  return async () => {
    on = false;
    for (const route of held.splice(0)) await route.continue().catch(() => undefined);
  };
}

const subject = (page: Page) => page.getByRole('textbox', { name: 'Objet' });
const question = (page: Page) => page.getByRole('alertdialog', { name: "Un message n'est pas enregistré" });

async function write(page: Page) {
  await page.goto('/mail');
  await page.getByRole('button', { name: 'Écrire', exact: true }).click();
  await subject(page).fill('Devis de la toiture');
  await page.evaluate(() => {
    (window as unknown as { __before: boolean }).__before = true;
  });
}

async function signOut(page: Page) {
  await page.getByRole('button', { name: /Profil et réglages/ }).click();
  await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
}

const sameDocument = (page: Page) =>
  page.evaluate(() => (window as unknown as { __before?: boolean }).__before === true);

// The worker would answer from its copy, out of reach of the routes.
test.use({ serviceWorkers: 'block' });

for (const how of ['held', 'cut'] as const) {
  test(`its files ${how}: the question shows, the text stays, and going on signs out`, async ({ page }) => {
    await stubApi(page);
    const release = await withoutFiles(page, how);
    await write(page);
    await signOut(page);
    await expect(question(page)).toBeVisible({ timeout: 2_500 });
    await expect(question(page).getByRole('button', { name: 'Annuler' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(question(page)).toHaveCount(0);
    await expect(subject(page)).toHaveValue('Devis de la toiture');
    // The file that fails does not load the page again either.
    await page.waitForTimeout(1_000);
    expect(await sameDocument(page)).toBe(true);
    await expect(subject(page)).toHaveValue('Devis de la toiture');

    await signOut(page);
    await question(page).getByRole('button', { name: 'Se déconnecter quand même' }).click();
    await page.waitForURL(/\/login\?notice=signedOut$/);
    await release();
    if (how === 'cut') await page.reload();
    await expect(page.getByLabel("Nom d'utilisateur")).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), USER)).toBeNull();
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Devis');
  });

  test(`its files ${how} and no answer from the server: the page says so, and ends the session later`, async ({
    page,
  }) => {
    const server = await stubApi(page);
    server.logout = 'silent';
    await withoutFiles(page, how);
    await page.goto('/mail');
    await signOut(page);
    await expect(page.getByRole('heading', { name: 'Déconnexion en attente' })).toBeVisible({
      timeout: 5_000,
    });
    expect(await page.evaluate((key) => localStorage.getItem(key), USER)).toBeNull();
    server.logout = 'answers';
    await page.waitForURL(/\/login/, { timeout: 15_000 });
    expect(server.out).toBe(true);
  });
}

test('no network: the question comes at once, the text stays', async ({ page, context }) => {
  await stubApi(page);
  await write(page);
  await context.setOffline(true);
  await signOut(page);
  await expect(question(page)).toBeVisible({ timeout: 1_500 });
  await question(page).getByRole('button', { name: 'Annuler' }).click();
  await expect(subject(page)).toHaveValue('Devis de la toiture');
});

test('a server slow to take the text: the question does not wait for it', async ({ page }) => {
  const server = await stubApi(page);
  server.drafts = 'slow';
  await write(page);
  await signOut(page);
  await expect(question(page)).toBeVisible({ timeout: 3_000 });
  await question(page).getByRole('button', { name: 'Annuler' }).click();
  await expect(subject(page)).toHaveValue('Devis de la toiture');
});
