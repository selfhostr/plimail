// The installable app and its notifications, against the real production build (no MSW: its worker would take
// the scope). The API is answered by `page.route`; the permission and the push service are stubbed, since
// headless Chromium has neither a prompt nor a push server.
import { createRequire } from 'node:module';
import { expect, type Page, test } from '@playwright/test';
import * as fx from '../src/mocks/fixtures.ts';

const require = createRequire(import.meta.url);
const shots = process.env.PWA_SHOTS;

const json = (body: unknown, status = 200) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

async function stubApi(
  page: Page,
  seen: { subscribe: unknown[]; cached: string[] },
  chat?: { unreadTotal: number },
) {
  await page.route('**/api/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/auth/me') return route.fulfill(json({ user: fx.me }));
    if (pathname === '/api/accounts') return route.fulfill(json(fx.accounts));
    if (pathname === '/api/mail/unread-counts') return route.fulfill(json(fx.unreadCounts));
    if (pathname === '/api/chat/me' && chat)
      return route.fulfill(
        json({
          org: { id: 'o1', name: 'Org' },
          role: 'member',
          userId: fx.me.id,
          features: {
            gifs: false,
            maxAttachmentBytes: 1,
            voiceTranscription: false,
            rooms: false,
            createChannels: false,
          },
          unreadTotal: chat.unreadTotal,
          calendarDnd: false,
        }),
      );
    if (pathname === '/api/auth/push/vapid-key')
      return route.fulfill(json({ publicKey: 'BHVhcGlkLXRlc3Qta2V5' }));
    if (pathname === '/api/auth/push/subscribe') {
      seen.subscribe.push(route.request().postDataJSON());
      return route.fulfill(json({ ok: true }));
    }
    return route.fulfill(json({ error: 'not stubbed' }, 404));
  });
}

/** `Notification.requestPermission` and `PushManager.subscribe`, counted, with no browser prompt. */
async function stubPermission(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__asked = 0;
    w.__badge = [];
    let permission: NotificationPermission = 'default';
    Object.defineProperty(Notification, 'permission', { get: () => permission, configurable: true });
    Notification.requestPermission = async () => {
      (w.__asked as number)++;
      permission = 'granted';
      return permission;
    };
    PushManager.prototype.subscribe = async () =>
      ({
        endpoint: 'https://push.example.test/e2e',
        toJSON: () => ({ keys: { p256dh: 'p-key', auth: 'a-key' } }),
        unsubscribe: async () => true,
      }) as unknown as PushSubscription;
    PushManager.prototype.getSubscription = async () => null;
    navigator.setAppBadge = async (n?: number) => {
      (w.__badge as unknown[]).push(n);
    };
  });
}

test.describe('PWA', () => {
  test('registers the worker on the whole site and serves a valid manifest', async ({ page }) => {
    const seen = { subscribe: [], cached: [] };
    await stubApi(page, seen);
    await page.goto('/');
    const reg = await page.evaluate(async () => {
      const r = await navigator.serviceWorker.ready;
      return { scope: r.scope, script: r.active?.scriptURL };
    });
    expect(reg.scope).toBe(new URL('/', page.url()).href);
    expect(reg.script).toBe(new URL('/sw.js', page.url()).href);

    const href = await page.locator('link[rel=manifest]').getAttribute('href');
    const manifest = await (await page.request.get(href ?? '/manifest.webmanifest')).json();
    expect(manifest).toMatchObject({ name: 'Plimail', display: 'standalone', start_url: '/mail' });
    for (const icon of manifest.icons) expect((await page.request.get(icon.src)).ok()).toBe(true);
    expect(
      await page
        .locator('meta[name=theme-color]')
        .evaluateAll((m) => m.map((e) => e.getAttribute('content'))),
    ).toEqual(['#07080a', '#fcfcfc']);
  });

  test('caches the shell and never an API answer or a mail body', async ({ page, context }) => {
    const seen = { subscribe: [], cached: [] };
    await stubApi(page, seen);
    await page.route('**/api/mail/messages/m1/body', (r) => r.fulfill(json({ html: '<p>secret</p>' })));
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    // The worker controls the page after a reload; then the page, its assets and a body request all pass it.
    await page.reload();
    await page.evaluate(async () => {
      await fetch('/api/mail/messages/m1/body');
      await fetch('/api/mail/unread-counts');
    });
    await expect.poll(() => page.evaluate(() => caches.keys())).toContain('plimail-shell-v1');
    const urls = await page.evaluate(async () => {
      const out: string[] = [];
      for (const name of await caches.keys())
        for (const req of await (await caches.open(name)).keys()) out.push(new URL(req.url).pathname);
      return out;
    });
    expect(urls).toContain('/');
    expect(urls.some((u) => u.startsWith('/assets/'))).toBe(true);
    expect(urls.filter((u) => u.startsWith('/api'))).toEqual([]);

    // The app starts with the network gone.
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('#root > *')).not.toHaveCount(0);
  });

  test('asks for the permission only after a click, then subscribes', async ({ page }) => {
    const seen = { subscribe: [] as unknown[], cached: [] };
    await stubApi(page, seen);
    await stubPermission(page);
    // Notifications are a part of Réglages > Courrier now.
    await page.goto('/settings/notifications');
    await expect(page.getByRole('heading', { name: 'Courrier', level: 1 })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(0);

    await page.getByRole('button', { name: 'Activer' }).click();
    await expect.poll(() => seen.subscribe.length).toBe(1);
    expect(seen.subscribe[0]).toEqual({
      endpoint: 'https://push.example.test/e2e',
      keys: { p256dh: 'p-key', auth: 'a-key' },
    });
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(1);
  });

  test('shows the unread count on the icon and in the title', async ({ page }) => {
    const seen = { subscribe: [], cached: [] };
    await stubApi(page, seen);
    await stubPermission(page);
    await page.goto('/mail');
    await expect(page).toHaveTitle(new RegExp(`\\(${fx.unreadCounts.total}\\) — Plimail$`));
    expect(await page.evaluate(() => (window as unknown as { __badge: number[] }).__badge)).toContain(
      fx.unreadCounts.total,
    );
  });

  test('the icon counts the unread mail and the unread chat together', async ({ page }) => {
    const seen = { subscribe: [], cached: [] };
    await stubApi(page, seen, { unreadTotal: 5 });
    await stubPermission(page);
    await page.goto('/mail');
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __badge: number[] }).__badge))
      .toContain(fx.unreadCounts.total + 5);
    // Never the mail alone first: a right number is not briefly replaced by half of it.
    expect(await page.evaluate(() => (window as unknown as { __badge: number[] }).__badge)).not.toContain(
      fx.unreadCounts.total,
    );
  });

  test('a push shows sender and subject, or nothing of them when the content is hidden', async ({
    page,
    context,
  }) => {
    const seen = { subscribe: [], cached: [] };
    await context.grantPermissions(['notifications']);
    await stubApi(page, seen);
    // Notifications are a part of Réglages > Courrier now.
    await page.goto('/settings/notifications');
    await page.evaluate(() => navigator.serviceWorker.ready);

    // A page of another origin only hosts the DevTools session that delivers pushes.
    const host = await context.newPage();
    const cdp = await context.newCDPSession(host);
    const registrations: { registrationId: string; scopeURL: string }[] = [];
    cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => registrations.push(...e.registrations));
    await cdp.send('ServiceWorker.enable');
    await expect.poll(() => registrations.length).toBeGreaterThan(0);
    const { registrationId, scopeURL } = registrations[0] ?? { registrationId: '', scopeURL: '' };
    const origin = new URL(scopeURL).origin;
    const deliver = (data: object) =>
      cdp.send('ServiceWorker.deliverPushMessage', { origin, registrationId, data: JSON.stringify(data) });
    const push = (id: string) => ({
      title: 'Alice',
      body: 'Facture de mars',
      url: `/?m=${id}`,
      messageId: id,
      unreadCount: 4,
    });
    // Chromium has no notification centre in headless mode: the worker's `showNotification` is recorded instead.
    const worker = context.serviceWorkers()[0];
    if (!worker) throw new Error('no service worker');
    await worker.evaluate(() => {
      const w = self as unknown as {
        __shown: unknown[];
        __badge: unknown[];
        registration: ServiceWorkerRegistration;
      };
      w.__shown = [];
      w.__badge = [];
      self.navigator.setAppBadge = async (n?: number) => void w.__badge.push(n);
      w.registration.showNotification = async (title, options) => {
        w.__shown.push({
          title,
          body: options?.body,
          tag: options?.tag,
          path: (options?.data as { path?: string })?.path,
        });
      };
    });
    const shown = () => worker.evaluate(() => (self as unknown as { __shown: unknown[] }).__shown);

    // The app is open and visible: it already shows the mail, so no notification.
    await deliver(push('m1'));
    await page.waitForTimeout(500);
    expect(await shown()).toEqual([]);

    // A chat message: the open page plays its sound when asked, once the user has touched it.
    const chat = {
      kind: 'chat_message',
      title: 'support',
      body: 'Ann: hello',
      key: 'chat:c1',
      url: '/chat?c=c1',
    };
    await page.evaluate(() => {
      const w = window as unknown as { __tones: number };
      w.__tones = 0;
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (this: OscillatorNode, when?: number) {
        w.__tones++;
        start.call(this, when);
      };
    });
    await page.mouse.click(700, 5);
    await deliver(chat);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __tones: number }).__tones)).toBe(2);
    expect(await shown()).toEqual([]);

    // The app is closed: the sender and the subject, and the page that opens is the message.
    await page.close();
    await deliver(push('m1'));
    await expect
      .poll(shown)
      .toEqual([{ title: 'Mail · Alice', body: 'Facture de mars', tag: 'msg:m1', path: '/mail?m=m1' }]);
    // The count the server sends reaches the icon even when no notification is shown.
    expect(await worker.evaluate(() => (self as unknown as { __badge: unknown[] }).__badge)).toEqual([4, 4]);
    await deliver(chat);
    await expect
      .poll(async () => (await shown()).at(1))
      .toEqual({ title: 'Discussion · support', body: 'Ann: hello', tag: 'chat:c1', path: '/chat?c=c1' });

    // With the content hidden, nothing of the mail shows.
    const settings = await context.newPage();
    await stubApi(settings, seen);
    await settings.goto('/settings/notifications');
    // The choice is written for the worker first, then shown.
    const hide = settings.getByRole('switch', { name: 'Masquer le contenu des notifications' });
    await hide.click();
    await expect(hide).toBeChecked();
    await settings.waitForTimeout(300);
    await settings.close();
    await deliver(push('m2'));
    await expect.poll(async () => (await shown()).length).toBe(3);
    const hidden = JSON.stringify((await shown()).at(2));
    expect(hidden).toContain('Nouveau message');
    expect(hidden).not.toMatch(/Alice|Facture/);

    // badgeCount (mail and chat) wins over unreadCount (mail only): the chat push sets the icon too.
    await deliver({ ...chat, badgeCount: 9, unreadCount: 4 });
    await expect
      .poll(() => worker.evaluate(() => (self as unknown as { __badge: unknown[] }).__badge.at(-1)))
      .toBe(9);
  });

  test('offers a new version without taking over, and reloads once accepted', async ({ page }) => {
    const seen = { subscribe: [], cached: [] };
    await stubApi(page, seen);
    await page.goto('/mail');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    // Other live regions (the left column's announcements) are always there: the banner is told by its text.
    const banner = page.getByRole('status').filter({ hasText: 'Nouvelle version disponible.' });
    await expect(banner).toHaveCount(0);

    // A different worker URL for the same scope is what the browser sees when a release changes `sw.js`.
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js?release=2', { scope: '/' });
    });
    await expect(banner).toBeVisible();
    if (shots)
      await page.screenshot({
        path: `${shots}/update-banner.png`,
        clip: { x: 240, y: 0, width: 1200, height: 120 },
      });
    expect(await page.evaluate(() => navigator.serviceWorker.ready.then((r) => r.waiting !== null))).toBe(
      true,
    );

    await Promise.all([page.waitForEvent('load'), banner.getByRole('button', { name: 'Recharger' }).click()]);
    // The page now runs under the new worker. (The app registers `/sw.js` again on load, which this test's
    // `?release=2` stand-in is not, so a second offer is an artefact of the test, not of a release.)
    expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL)).toContain('release=2');
  });

  test('axe finds no violation in the notification settings', async ({ page }) => {
    const seen = { subscribe: [], cached: [] };
    await stubApi(page, seen);
    // Notifications are a part of Réglages > Courrier now.
    await page.goto('/settings/notifications');
    await expect(page.getByRole('switch', { name: 'Masquer le contenu des notifications' })).toBeVisible();
    if (shots) await page.screenshot({ path: `${shots}/notifications.png` });
    await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
    const violations = await page.evaluate(async () => {
      const axe = (
        window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } }
      ).axe;
      return (await axe.run(document)).violations;
    });
    expect(violations).toEqual([]);
  });
});
