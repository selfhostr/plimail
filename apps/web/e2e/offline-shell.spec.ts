// The application shell without a network, against the production build (see pwa.spec.ts for the stubs). The first
// screen's code is small and the other screens' chunks come after it, on the page's idle preload: once that has run,
// the worker holds all of them, so a start with the network gone, on any screen, finds every chunk it needs.
import { expect, type Page, test } from '@playwright/test';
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

/** The chunks of `src/app/lazy.ts` (and the reading pane): each one a screen or a part the first screen leaves out. */
const CHUNKS = [
  'ReadingPane',
  'LockScreen',
  'reminderNotify',
  'ReminderToasts',
  'CommandPalette',
  'ComposeWindow',
  'Calendar',
  'CalendarNav',
  'ContactsPage',
  'TasksPage',
  'ChatPage',
  'SettingsPage',
  'AdminPage',
  'HelpPage',
  'StatusPage',
  'LoginPage',
  'AddAccountFlow',
];

async function cachedChunks(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const names = new Set<string>();
    for (const cache of await caches.keys())
      for (const req of await (await caches.open(cache)).keys()) {
        const m = /\/assets\/(.+)-[A-Za-z0-9_-]{8}\.js$/.exec(new URL(req.url).pathname);
        if (m?.[1]) names.add(m[1]);
      }
    return [...names];
  });
}

test('after the idle preload the shell cache holds every screen, and the app starts on each with no network', async ({
  page,
  context,
}) => {
  const problems: string[] = [];
  await stubApi(page);
  await page.goto('/mail');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  // The preload waits for the list to be drawn (or 6 s), then for idle.
  await expect
    .poll(() => cachedChunks(page), { timeout: 60_000, intervals: [500, 1000] })
    .toEqual(expect.arrayContaining(CHUNKS));

  await context.setOffline(true);
  page.on('requestfailed', (r) => {
    // The code and styles, not the fonts: a font is fetched for the glyphs on the page, and one missing offline is a fallback face.
    if (/\/assets\/.+\.(js|css)$/.test(new URL(r.url()).pathname)) problems.push(`failed: ${r.url()}`);
  });
  page.on('pageerror', (e) => problems.push(`error: ${e.message}`));
  for (const path of ['/mail', '/calendar', '/settings', '/contacts', '/tasks', '/chat']) {
    await page.goto(path);
    await expect(page.locator('#root > *')).not.toHaveCount(0);
    await page.waitForTimeout(500);
  }
  expect(problems).toEqual([]);
});
