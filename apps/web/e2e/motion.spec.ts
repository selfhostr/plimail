// The motion of the app (global.css and the components' own keyframes), on the MSW fixtures with motion on:
// menus and dialogs animate in and out, the undo bar enters, the compose window opens and folds, the left
// column glides, an archived mail folds away. With `prefers-reduced-motion` none of it runs. Captures in
// test-results/motion are taken in the middle of each animation, to be looked at.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'motion');
mkdirSync(outDir, { recursive: true });

/** The names of every CSS animation that started in the page (a listener from the first script on). */
const started = (page: Page) =>
  page.evaluate(() => (window as unknown as { __anims: string[] }).__anims.join());
const shot = (page: Page, name: string) => page.screenshot({ path: join(outDir, `${name}.png`) });

async function ready(page: Page) {
  await page.addInitScript(() => {
    const names: string[] = [];
    (window as unknown as { __anims: string[] }).__anims = names;
    window.addEventListener('animationstart', (e) => names.push((e as AnimationEvent).animationName), true);
  });
  await page.goto('/mail');
  await expect(page.locator('[data-row]').first()).toBeVisible();
}

test.describe('motion on', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('a context menu fades and grows in, and out', async ({ page }) => {
    await ready(page);
    await page.locator('[data-row]').first().click({ button: 'right' });
    const popover = page.locator('[data-placement]').first();
    await expect(popover).toBeVisible();
    await expect.poll(() => started(page)).toContain('motion-pop');
    await shot(page, 'menu-in');
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
  });

  test('a dialog and its veil fade in', async ({ page }) => {
    await ready(page);
    await page.keyboard.press('?');
    const dialog = page.getByRole('dialog').first();
    await expect(dialog).toBeVisible();
    await expect.poll(() => started(page)).toContain('motion-fade');
    await expect.poll(() => started(page)).toContain('motion-dialog');
    await shot(page, 'dialog-in');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test('an archived mail folds away, and the bar comes in', async ({ page }) => {
    await ready(page);
    const rows = page.locator('[data-row]');
    const before = await rows.count();
    const first = rows.first();
    const id = await first.getAttribute('data-row');
    await first.locator('a[data-msg-link]').focus();
    await page.keyboard.press('e');
    const ghost = page.locator('[inert] [data-row], [inert][data-row]').first();
    await expect(ghost).toHaveCount(1);
    await shot(page, 'row-folding');
    await expect(page.locator(`[data-row="${id}"]`)).toHaveCount(0);
    const bar = page.locator('[data-undo-notice]');
    await expect(bar).toBeVisible();
    expect(await started(page)).toContain('toast-in');
    expect(await rows.count()).toBeLessThan(before);
    await shot(page, 'undo-bar');
  });

  test('the compose window opens, folds and enlarges', async ({ page }) => {
    await ready(page);
    await page.getByRole('button', { name: 'Écrire' }).click();
    const win = page.getByRole('dialog', { name: "Fenêtre d'écriture" });
    await expect(win).toBeVisible();
    // The dialog is there first as the lazy chunk's skeleton (its pulses); window-in starts when the real window
    // mounts, later under load. Poll for it instead of reading the list at the first visible frame.
    await expect.poll(() => started(page)).toContain('window-in');
    await page.waitForTimeout(400);
    const tall = (await win.boundingBox())?.height ?? 0;
    await win.getByRole('button', { name: 'Réduire', exact: true }).click();
    await page.waitForTimeout(90);
    const mid = (await win.boundingBox())?.height ?? 0;
    await shot(page, 'compose-folding');
    await page.waitForTimeout(400);
    const small = (await win.boundingBox())?.height ?? 0;
    expect(mid).toBeLessThan(tall);
    expect(mid).toBeGreaterThan(small);
    expect(small).toBeLessThan(60);
    await win.getByRole('button', { name: 'Rouvrir' }).click();
    await page.waitForTimeout(400);
    expect((await win.boundingBox())?.height ?? 0).toBeCloseTo(tall, -1);
    await win.getByRole('button', { name: 'Agrandir' }).click();
    await page.waitForTimeout(500);
    expect((await win.boundingBox())?.width ?? 0).toBeGreaterThan(900);
  });

  test('the left column glides when it folds', async ({ page }) => {
    await ready(page);
    const side = page.locator('aside').first();
    await side.hover();
    // Sampled in the page from the click on, so that the machine's speed does not decide what is seen.
    const widths = await page.evaluate(
      () =>
        new Promise<number[]>((resolve) => {
          const aside = document.querySelector('aside') as HTMLElement;
          const out: number[] = [];
          const start = performance.now();
          // Retour 59: no fold button; Ctrl+B is the keyboard way, the same call as dragging the edge.
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }));
          const tick = () => {
            out.push(Math.round(aside.getBoundingClientRect().width));
            if (performance.now() - start < 500) requestAnimationFrame(tick);
            else resolve(out);
          };
          requestAnimationFrame(tick);
        }),
    );
    await shot(page, 'sidebar-after');
    const between = widths.filter((w) => w > 62 && w < 258);
    expect(between.length).toBeGreaterThan(2);
    expect(widths.at(-1)).toBeLessThan(70);
    // Monotonic: it glides one way.
    expect([...widths].sort((x, y) => y - x)).toEqual(widths);
  });

  test('another settings tab fades in', async ({ page }) => {
    await ready(page);
    await page.goto('/settings');
    await page.waitForTimeout(500);
    await page.getByRole('link', { name: 'Sécurité et données' }).first().click();
    expect(await page.evaluate(() => document.querySelectorAll('.motion-fade-in').length)).toBe(1);
  });
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('nothing animates, and an archived mail leaves at once', async ({ page }) => {
    await ready(page);
    await page.locator('[data-row]').first().click({ button: 'right' });
    const popover = page.locator('[data-placement]').first();
    await expect(popover).toBeVisible();
    expect(await started(page)).not.toContain('motion-pop');
    await page.keyboard.press('Escape');
    const first = page.locator('[data-row]').first();
    const id = await first.getAttribute('data-row');
    await first.locator('a[data-msg-link]').focus();
    await page.keyboard.press('e');
    await expect(page.locator(`[data-row="${id}"]`)).toHaveCount(0);
    expect(await page.locator('[inert]').count()).toBe(0);
  });
});
