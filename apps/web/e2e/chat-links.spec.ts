// The link previews of the team chat (specs/api/chat.md#link-previews) in a real Chromium against the mock server
// (src/mocks/chat.ts), in both themes: the cards, the list kept at the bottom when they arrive, and the cross that
// takes one off. `LINK_SHOTS` (a folder) is where the screenshots go.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';

const GENERAL = '00000000-0000-4000-8000-000000007102';
const shots = process.env.LINK_SHOTS ?? join(import.meta.dirname, '..', 'test-results', 'links');

const incoming = (page: Page, text: string) =>
  page.evaluate(
    ([c, t]) =>
      (window as unknown as { __mockChat: { incoming: (c: string, t: string) => void } }).__mockChat.incoming(
        c as string,
        t as string,
      ),
    [GENERAL, text],
  );

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** How far the list is from its end: 0 when it is kept at the bottom. */
const fromEnd = (list: Locator) =>
  list.evaluate((el) => {
    let box: HTMLElement | null = el as HTMLElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    return box ? Math.round(box.scrollHeight - box.scrollTop - box.clientHeight) : 1e6;
  });

for (const light of [false, true]) {
  const theme = light ? 'light' : 'dark';

  test(`link previews (${theme})`, async ({ page }) => {
    await page.addInitScript((light) => {
      if (light) {
        localStorage.setItem('plimail.mock.theme', 'light');
        localStorage.setItem('plimail.theme', 'light');
      }
    }, light);
    await page.goto(`/chat?c=${GENERAL}`);
    const list = page.getByRole('list', { name: '#général' });
    await expect(list.getByText('C’est noté, je confirme avant ce soir.')).toBeVisible();
    const box = page.getByRole('textbox', { name: /Écrire/ });

    await box.fill('La vidéo dont je parlais : https://www.youtube.com/watch?v=aqz-KE-bpKQ');
    await box.press('Enter');
    const video = list.getByRole('link', { name: /Big Buck Bunny/ });
    await expect(video.locator('img')).toBeVisible();
    await expect.poll(() => fromEnd(list)).toBeLessThanOrEqual(1);
    await shot(page, `video-${theme}`);

    await incoming(page, 'Vu ce matin https://x.com/atelier/status/123?s=46');
    await expect(list.getByRole('link', { name: /Atelier Martin/ })).toBeVisible();
    await box.fill('Et le rabot : https://example.com/outil');
    await box.press('Enter');
    const tool = list.getByRole('link', { name: /Rabot/ });
    await expect(tool.locator('img')).toBeVisible();
    await expect.poll(() => fromEnd(list)).toBeLessThanOrEqual(1);
    await tool.hover();
    const cross = list.getByRole('button', { name: /Retirer l’aperçu de Rabot/ });
    await expect(cross).toHaveCSS('opacity', '1');
    await shot(page, `post-small-${theme}`);

    await incoming(page, 'Un bel article https://example.com/journal/escalier');
    await expect(list.getByRole('link', { name: /Un escalier/ }).locator('img')).toBeVisible();
    await expect.poll(() => fromEnd(list)).toBeLessThanOrEqual(1);
    await shot(page, `article-${theme}`);

    await cross.click();
    await expect(tool).toHaveCount(0);
    await expect(list.getByText('Et le rabot')).toBeVisible();
  });

  test(`link previews in a narrow window (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript((light) => {
      if (light) {
        localStorage.setItem('plimail.mock.theme', 'light');
        localStorage.setItem('plimail.theme', 'light');
      }
    }, light);
    await page.goto(`/chat?c=${GENERAL}`);
    const list = page.getByRole('list', { name: '#général' });
    await expect(list.getByText('C’est noté, je confirme avant ce soir.')).toBeVisible();
    await incoming(page, 'https://example.com/journal/escalier https://example.com/outil');
    const card = list.getByRole('link', { name: /Rabot/ });
    await expect(card.locator('img')).toBeVisible();
    await expect.poll(() => fromEnd(list)).toBeLessThanOrEqual(1);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(390);
    await shot(page, `narrow-${theme}`);
  });
}
