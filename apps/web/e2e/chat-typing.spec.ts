// « … est en train d’écrire » in a real page: nothing moves when it comes and goes, and the dots stand still for
// someone who asked for less motion. `TYPING_SHOTS` is where the screenshots go.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

test.describe.configure({ timeout: 120_000 });
const out = process.env.TYPING_SHOTS ?? join(import.meta.dirname, '..', 'test-results', 'typing');
const GENERAL = '00000000-0000-4000-8000-000000007102';

const type = (page: Page, conversation: string, who: string) =>
  page.evaluate(
    ([c, w]) =>
      (window as unknown as { __mockChat: { typing: (c?: string, w?: string) => void } }).__mockChat.typing(
        c,
        w,
      ),
    [conversation, who],
  );
const boxes = async (page: Page) => [
  await page.getByRole('textbox', { name: /Écrire/ }).boundingBox(),
  await page.getByRole('list', { name: '#général' }).boundingBox(),
  await page.getByRole('list', { name: 'Personnes', exact: true }).boundingBox(),
];

for (const theme of ['dark', 'light']) {
  test(`typing (${theme})`, async ({ page }) => {
    mkdirSync(out, { recursive: true });
    await page.addInitScript((theme) => {
      localStorage.setItem('plimail.mock.theme', theme);
      localStorage.setItem('plimail.theme', theme);
    }, theme);
    await page.goto(`/chat?c=${GENERAL}`);
    await expect(page.getByRole('list', { name: '#général' })).toBeVisible({ timeout: 30_000 });
    const direct = page
      .getByRole('list', { name: 'Personnes', exact: true })
      .getByRole('link', { name: /Claire Dubois/ });
    await expect(direct).toBeVisible();
    const id = new URL((await direct.getAttribute('href')) ?? '', 'http://x').searchParams.get('c') ?? '';
    await page.evaluate(() => document.fonts.ready);
    const before = await boxes(page);
    await page.screenshot({ path: join(out, `none-${theme}.png`) });

    await type(page, GENERAL, 'theo');
    await type(page, id, 'claire');
    const line = page.locator('[data-typing]');
    await expect(line).toHaveText('Théo Rossier est en train d’écrire');
    await page.screenshot({ path: join(out, `one-${theme}.png`) });
    expect(await boxes(page)).toEqual(before);
    const moves = () =>
      line
        .locator('span span')
        .first()
        .evaluate((el) => getComputedStyle(el).animationName);
    // The tests run with less motion by default. Said again: on a slow machine the first signal is over by now.
    await type(page, GENERAL, 'theo');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await moves()).not.toBe('none');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await moves()).toBe('none');

    await type(page, GENERAL, 'theo');
    await type(page, GENERAL, 'claire');
    await expect(line).toHaveText('Théo Rossier et Claire Dubois sont en train d’écrire');
    await page.screenshot({ path: join(out, `two-${theme}.png`) });
    await expect(line).toHaveCount(0, { timeout: 15_000 });
    expect(await boxes(page)).toEqual(before);
  });
}
