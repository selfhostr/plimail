// The compose window is painted with the app's own background (--c-canvas), in both themes, in the floating
// window and in the window of its own: it used to be --c-surface-raised, a different black from the page.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'compose-background');

/** The colour actually seen behind `selector`: its own background, else the nearest ancestor's. */
async function seen(page: Page, selector: string) {
  return page.evaluate((selector) => {
    let el: Element | null = document.querySelector(selector);
    while (el) {
      const c = getComputedStyle(el).backgroundColor;
      if (c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') return c;
      el = el.parentElement;
    }
    return 'none';
  }, selector);
}

/** What `--c-canvas` resolves to right now. */
async function canvas(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement('i');
    probe.style.background = 'var(--c-canvas)';
    document.body.append(probe);
    const c = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return c;
  });
}

const parts = ['form', 'input[id="compose-subject"]', '[contenteditable="true"]', 'footer'];

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((theme) => localStorage.setItem('plimail.theme', theme), theme);
      await page.emulateMedia({ colorScheme: theme });
    });

    test('the floating window and its parts use the app background', async ({ page }) => {
      await page.goto('/mail');
      await page.getByRole('button', { name: 'Écrire' }).click();
      const pane = page.getByRole('region', { name: 'Nouveau message' });
      await expect(pane).toBeVisible();
      const want = await canvas(page);
      expect(await seen(page, 'section[aria-label="Nouveau message"]')).toBe(want);
      for (const part of parts) {
        await expect(page.locator(`section[aria-label="Nouveau message"] ${part}`).first()).toBeAttached();
        expect(await seen(page, `section[aria-label="Nouveau message"] ${part}`)).toBe(want);
      }
      mkdirSync(outDir, { recursive: true });
      await page.screenshot({ path: join(outDir, `window-${theme}.png`) });
    });

    test('the window of its own uses the app background', async ({ page }) => {
      await page.goto('/compose?new');
      await expect(page.getByRole('region', { name: 'Nouveau message' })).toBeVisible();
      const want = await canvas(page);
      for (const part of parts) {
        // The editor and the footer mount after the window itself: reading too early finds nothing ('none').
        await expect(page.locator(`main ${part}`).first()).toBeAttached();
        expect(await seen(page, `main ${part}`)).toBe(want);
      }
      expect(await seen(page, 'main')).toBe(want);
      await page.screenshot({ path: join(outDir, `popup-${theme}.png`) });
    });
  });
}
