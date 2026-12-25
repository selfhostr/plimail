// The installable app and its notifications, against the real production build (no MSW: its worker would take
// the scope). The API is answered by `page.route`; the permission and the push service are stubbed, since
// headless Chromium has neither a prompt nor a push server.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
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

/**
 * The site at an address of its own, whose worker can change as it does at a release: the same `/sw.js`, another build
 * inside. (Playwright cannot answer the request by which a browser looks for a new worker.)
 */
async function deployable(origin: string) {
  let build: string | null = null;
  const server = createServer(async (req, res) => {
    try {
      const answer = await fetch(new URL(req.url ?? '/', origin));
      const type = answer.headers.get('content-type') ?? 'application/octet-stream';
      let body = Buffer.from(await answer.arrayBuffer());
      if (build && req.url === '/sw.js') {
        const text = body.toString().replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/, build);
        if (!text.includes(build)) throw new Error('sw.js names no build');
        body = Buffer.from(text);
      }
      res.writeHead(answer.status, { 'content-type': type, 'cache-control': 'no-cache' }).end(body);
    } catch (err) {
      res.writeHead(502).end(String(err));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    release: (name: string) => {
      build = name;
    },
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

/** The build of the worker that answers for the page; null while it has none, or while it loads again. */
const workerBuild = (page: Page) =>
  page
    .evaluate(
      () =>
        new Promise<string | null>((resolve) => {
          const { controller } = navigator.serviceWorker;
          if (!controller) return resolve(null);
          navigator.serviceWorker.addEventListener('message', (e) => {
            if (e.data?.type === 'VERSION') resolve(e.data.build);
          });
          controller.postMessage({ type: 'VERSION' });
        }),
    )
    .catch(() => null);

const appIsUp = (page: Page) =>
  expect(page.getByRole('searchbox', { name: 'Rechercher', exact: true })).toBeVisible();

/** The mail, answered by its worker since before it was loaded: as any page but the very first. */
async function openUnderWorker(page: Page, url: string) {
  await page.goto(`${url}/mail`);
  await expect.poll(() => workerBuild(page)).not.toBeNull();
  await page.reload();
  await appIsUp(page);
  await expect.poll(() => workerBuild(page)).not.toBeNull();
  await page.evaluate(() => {
    (window as unknown as { __before: boolean }).__before = true;
  });
}

const sameDocument = (page: Page) =>
  page.evaluate(() => (window as unknown as { __before?: boolean }).__before === true);

/** What the app does by itself now and then, and when its tab comes back into view. */
const lookForUpdate = (page: Page) =>
  page
    .evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r?.update()))
    // The page may already be loading the new version.
    .catch(() => undefined);

/**
 * The page was loaded again, under the new worker, and the app is there. The page is watched, not the worker: a browser
 * puts the new one in place once the old one has nothing left to do, and a question to it every second is work.
 */
async function expectNewVersion(page: Page) {
  await expect.poll(() => sameDocument(page).catch(() => true), { timeout: 15_000 }).toBe(false);
  await appIsUp(page);
  await expect.poll(() => workerBuild(page)).toBe('release-2');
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
    await page.goto('/settings/notifications');
    await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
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
      .toEqual({ title: 'Messagerie · support', body: 'Ann: hello', tag: 'chat:c1', path: '/chat?c=c1' });

    // With the content hidden, nothing of the mail shows.
    const settings = await context.newPage();
    await stubApi(settings, seen);
    await settings.goto('/settings/notifications');
    // The choice is written for the worker first, then shown.
    const hide = settings.getByRole('switch', { name: 'Masquer l’expéditeur et l’objet' });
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

  test('a new version waits behind a banner while a text is being written, and comes when accepted', async ({
    page,
    baseURL,
  }) => {
    await stubApi(page, { subscribe: [], cached: [] });
    const site = await deployable(baseURL as string);
    try {
      await openUnderWorker(page, site.url);
      const search = page.getByRole('searchbox', { name: 'Rechercher', exact: true });
      await search.fill('facture de novembre');

      site.release('release-2');
      await lookForUpdate(page);
      // Other live regions (the left column's announcements) are always there: the banner is told by its text.
      const banner = page.getByRole('status').filter({ hasText: 'Nouvelle version disponible.' });
      await expect(banner).toBeVisible();
      if (shots)
        await page.screenshot({
          path: `${shots}/update-banner.png`,
          clip: { x: 240, y: 0, width: 1200, height: 120 },
        });
      // It is there, and holds back: same page, same text, old worker.
      expect(
        await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.waiting)),
      ).toBe(true);
      expect(await sameDocument(page)).toBe(true);
      expect(await workerBuild(page)).not.toBe('release-2');
      await expect(search).toHaveValue('facture de novembre');

      await banner.getByRole('button', { name: 'Recharger' }).click();
      await expectNewVersion(page);
      await expect(banner).toHaveCount(0);
    } finally {
      await site.close();
    }
  });

  test('a new version is taken by itself when nothing is being written', async ({ page, baseURL }) => {
    await stubApi(page, { subscribe: [], cached: [] });
    const site = await deployable(baseURL as string);
    try {
      await openUnderWorker(page, site.url);
      site.release('release-2');
      await lookForUpdate(page);
      await expectNewVersion(page);
    } finally {
      await site.close();
    }
  });

  test('axe finds no violation in the notification settings', async ({ page }) => {
    const seen = { subscribe: [], cached: [] };
    await stubApi(page, seen);
    await page.goto('/settings/notifications');
    await expect(page.getByRole('switch', { name: 'Masquer l’expéditeur et l’objet' })).toBeVisible();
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
