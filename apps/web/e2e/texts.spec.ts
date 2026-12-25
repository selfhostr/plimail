// The texts of a language are files of their own (src/i18n/core.ts), against the production build (see pwa.spec.ts for the
// stubs). One that does not come never leaves an empty page: it is asked for again, the app shows the texts it has (the
// French ones are in its code), and takes the others when they come. Whole, they are in the copy of a start without a
// network.
import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import * as fx from '../src/mocks/fixtures.ts';

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

async function stubApi(page: Page) {
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/auth/me') return route.fulfill(json({ user: fx.me }));
    if (pathname === '/api/accounts') return route.fulfill(json(fx.accounts));
    if (pathname === '/api/mail/unread-counts') return route.fulfill(json(fx.unreadCounts));
    return route.fulfill(json({ error: 'not stubbed' }, 404));
  });
}

/** Cuts the requests for `part` until the returned function is called; `?again` is the last way of asking. */
async function cut(page: Page, part: 'first' | 'rest', again = true) {
  let on = true;
  const asked: string[] = [];
  await page.route(new RegExp(`/assets/de-${part}-`), (route) => {
    const url = route.request().url();
    asked.push(url);
    return on && (again || !url.endsWith('?again')) ? route.abort('connectionreset') : route.continue();
  });
  return {
    asked,
    mend: () => {
      on = false;
    },
  };
}

const compose = (page: Page, language: 'de' | 'fr') =>
  page
    .getByRole('button', { name: language === 'de' ? 'Schreiben' : 'Écrire', exact: true })
    .or(page.getByRole('link', { name: language === 'de' ? 'Schreiben' : 'Écrire', exact: true }))
    .first();
const backOnline = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));
/** A title of the settings, whose text is not in the first file. */
const settings = (page: Page, language: 'de' | 'fr') =>
  page.getByRole('heading', { name: language === 'de' ? 'Anmeldung' : 'Connexion', exact: true }).first();

test.use({ locale: 'de-CH' });

test.describe('a file of texts that fails', () => {
  // The worker would answer from its copy, out of reach of the cut.
  test.use({ serviceWorkers: 'block' });

  test('is asked for again, and the app starts in its language', async ({ page }) => {
    await stubApi(page);
    const file = await cut(page, 'first', false);
    await page.goto('/mail');
    await expect(compose(page, 'de')).toBeVisible();
    expect(file.asked.filter((u) => u.endsWith('?again'))).toHaveLength(1);
  });

  test('the first one: the app shows in French, then in its language when the file comes', async ({
    page,
  }) => {
    await stubApi(page);
    const file = await cut(page, 'first');
    await page.goto('/mail');
    await expect(compose(page, 'fr')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
    file.mend();
    await backOnline(page);
    await expect(compose(page, 'de')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  });

  test('the second one: the mail is in its language, the settings open in French until it comes', async ({
    page,
  }) => {
    await stubApi(page);
    const file = await cut(page, 'rest');
    await page.goto('/mail');
    await expect(compose(page, 'de')).toBeVisible();
    await page.goto('/settings/security');
    await expect(settings(page, 'fr')).toBeVisible({ timeout: 15_000 });
    file.mend();
    await backOnline(page);
    await expect(settings(page, 'de')).toBeVisible();
  });
});

async function kept(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const names: string[] = [];
    for (const cache of await caches.keys())
      for (const { url } of await (await caches.open(cache)).keys())
        names.push(/\/assets\/(de-(?:first|rest))-[^/]+\.js$/.exec(url)?.[1] ?? '');
    return names.filter(Boolean).sort();
  });
}

async function startsOffline(page: Page, context: BrowserContext) {
  await context.setOffline(true);
  await page.goto('/mail');
  await expect(compose(page, 'de')).toBeVisible();
  await page.goto('/settings/security');
  await expect(settings(page, 'de')).toBeVisible();
  await context.setOffline(false);
}

test('the copy holds both files, from the first visit and again after an update', async ({
  page,
  context,
}) => {
  await stubApi(page);
  await page.goto('/mail');
  await expect.poll(() => kept(page), { timeout: 30_000 }).toEqual(['de-first', 'de-rest']);
  await page.reload();
  await page.waitForTimeout(8_000); // the other screens come once the page is idle
  await startsOffline(page, context);

  // After an update none of the new files are in the copy yet: the page that starts puts them there.
  await page.goto('/mail');
  await page.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name);
  });
  await page.reload();
  await expect.poll(() => kept(page), { timeout: 30_000 }).toEqual(['de-first', 'de-rest']);
  await page.waitForTimeout(8_000);
  await startsOffline(page, context);
});
