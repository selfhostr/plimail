// A browser whose push service does not work (Brave as it ships): what the chat's bar and Réglages say, captured in
// both themes and on a small screen, and that a known failure is not said again at the next visit.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'push-failures');

async function brave(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'brave', { value: { isBrave: async () => true } });
    let permission: NotificationPermission = localStorage.getItem('test.asked') ? 'granted' : 'default';
    Object.defineProperty(Notification, 'permission', { get: () => permission });
    Notification.requestPermission = async () => {
      localStorage.setItem('test.asked', '1');
      permission = 'granted';
      return permission;
    };
    // The mock server is a service worker of the same scope: the app's own must not replace it here.
    const { register } = ServiceWorkerContainer.prototype;
    ServiceWorkerContainer.prototype.register = function (url, options) {
      return String(url).endsWith('/sw.js')
        ? (this.getRegistration('/') as Promise<ServiceWorkerRegistration>)
        : register.call(this, url, options);
    };
    PushManager.prototype.subscribe = async () => {
      throw new DOMException('Registration failed - push service error', 'AbortError');
    };
  });
}

/** Only what this is about: `where` is a selector. */
async function violations(page: Page, where: string) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async (selector) => {
    const axe = (window as unknown as { axe: { run: (c: string) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(selector)).violations;
  }, where);
}

for (const [theme, width] of [
  ['dark', 1440],
  ['light', 1440],
  ['light', 760],
] as const) {
  test(`${theme} ${width}: Brave without its push service`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    await brave(page);
    // Once the page has settled: the theme of the mock server's preferences comes with them.
    const paint = async () => {
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(300);
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    };
    const shot = (name: string) => page.screenshot({ path: join(outDir, `${name}-${theme}-${width}.png`) });
    await page.goto('/chat');
    const bar = page.getByRole('region', { name: 'Notifications de la messagerie' });
    await bar.getByRole('button', { name: 'Activer' }).click();
    await expect(bar.getByRole('alert')).toContainText('Brave coupe son service');
    await paint();
    await shot('bar');
    expect(await violations(page, '[aria-label="Notifications de la messagerie"]')).toEqual([]);

    await page.goto('/settings/notifications');
    await expect(page.getByText('Tant que Plimail est ouvert', { exact: true })).toBeVisible();
    await expect(page.getByText(/Brave coupe son service/)).toBeVisible();
    await paint();
    await shot('settings');
    expect(await violations(page, '[data-settings-page]')).toEqual([]);

    await page.goto('/chat');
    await expect(page.getByRole('textbox', { name: /Écrire/ })).toBeVisible();
    await expect(bar).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}
