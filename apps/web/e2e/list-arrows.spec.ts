// The arrow keys in the mail list: ↑ ↓ move the cursor and open each mail in the reading pane (after a short
// rest, so a held key does not load every body), Début, Fin and the page keys jump, and the focus stays in the list.
import { expect, type Page, test } from '@playwright/test';

async function open(page: Page) {
  await page.goto('/mail');
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await expect(list.getByRole('link').first()).toBeVisible();
  return list;
}

const openId = (page: Page) => new URL(page.url()).searchParams.get('m');
const focused = (page: Page) =>
  page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.msgLink ?? null);

test('↓ and ↑ move through the list and open the mail on the right, the focus staying in the list', async ({
  page,
}) => {
  const list = await open(page);
  const links = list.locator('[data-msg-link]');
  await links.first().focus();
  await page.keyboard.press('ArrowDown');
  const second = await links.nth(1).getAttribute('data-msg-link');
  await expect.poll(() => openId(page)).toBe(second);
  expect(await focused(page)).toBe(second);
  await expect(links.nth(1)).toHaveAttribute('aria-current', 'true');
  // Roving tabindex: only the row under the cursor is a tab stop.
  await expect(list.locator('[data-msg-link][tabindex="0"]')).toHaveCount(1);
  await expect(links.nth(1)).toHaveAttribute('tabindex', '0');

  await page.keyboard.press('ArrowDown');
  const third = await links.nth(2).getAttribute('data-msg-link');
  await expect.poll(() => openId(page)).toBe(third);
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => openId(page)).toBe(second);
  expect(await focused(page)).toBe(second);
});

test('a key held down opens only the mail where it stops', async ({ page }) => {
  const list = await open(page);
  const links = list.locator('[data-msg-link]');
  await links.first().focus();
  const opened: string[] = [];
  page.on('framenavigated', () => {
    const m = openId(page);
    if (m) opened.push(m);
  });
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown', { delay: 0 });
  const fifth = await links.nth(4).getAttribute('data-msg-link');
  await expect.poll(() => openId(page)).toBe(fifth);
  expect(new Set(opened).size).toBeLessThanOrEqual(2);
});

test('End, Home and the page keys jump, and the row stays in view', async ({ page }) => {
  const list = await open(page);
  const links = list.locator('[data-msg-link]');
  await links.first().focus();
  await page.keyboard.press('PageDown');
  await expect
    .poll(async () => (await focused(page)) !== (await links.first().getAttribute('data-msg-link')))
    .toBe(true);
  await expect.poll(() => openId(page)).toBe(await focused(page));
  await page.keyboard.press('End');
  await expect.poll(() => openId(page)).not.toBeNull();
  const last = await focused(page);
  await expect(page.locator(`[data-msg-link="${last}"]`)).toBeInViewport();
  await page.keyboard.press('Home');
  const first = await links.first().getAttribute('data-msg-link');
  await expect.poll(() => openId(page)).toBe(first);
  await expect(links.first()).toBeInViewport();
  await page.keyboard.press('PageUp');
  expect(openId(page)).toBe(first);
});

test('j and k still move the cursor without opening, and the arrows leave a field alone', async ({
  page,
}) => {
  const list = await open(page);
  const links = list.locator('[data-msg-link]');
  await links.first().focus();
  await page.keyboard.press('j');
  await expect.poll(() => focused(page)).toBe(await links.nth(1).getAttribute('data-msg-link'));
  await page.waitForTimeout(400);
  expect(openId(page)).toBeNull();
  const search = page.getByRole('searchbox').first();
  await search.focus();
  await search.fill('abc');
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(400);
  expect(openId(page)).toBeNull();
});

test('Échap goes from the message back to its row in the list', async ({ page }) => {
  const list = await open(page);
  const links = list.locator('[data-msg-link]');
  await links.first().focus();
  await page.keyboard.press('ArrowDown');
  const second = await links.nth(1).getAttribute('data-msg-link');
  await expect.poll(() => openId(page)).toBe(second);
  await page
    .getByRole('main')
    .click({ position: { x: 5, y: 5 } })
    .catch(() => {});
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await expect.poll(() => focused(page)).toBe(second);
});

test('no frame around the row under the keyboard: the open row has its background, a row reached with j a 2 px bar', async ({
  page,
}) => {
  const list = await open(page);
  const links = list.locator('[data-msg-link]');
  await links.first().focus();
  const look = (n: number) =>
    links.nth(n).evaluate((a) => {
      const row = a.closest('[data-row]') as HTMLElement;
      const after = getComputedStyle(a, '::after');
      return {
        focused: document.activeElement === a,
        selected: row.hasAttribute('data-selected'),
        outline: getComputedStyle(a).outlineStyle,
        afterOutline: after.outlineStyle,
        afterShadow: after.boxShadow,
        afterImage: after.backgroundImage,
        afterSize: after.backgroundSize,
      };
    });
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => look(1)).toMatchObject({ focused: true, selected: true });
  expect(await look(1)).toMatchObject({
    outline: 'none',
    afterOutline: 'none',
    afterShadow: 'none',
    afterImage: 'none',
  });
  // j moves the cursor without opening: that row is not the open one, so the bar on its left says where the keyboard is.
  await page.keyboard.press('j');
  await expect.poll(async () => (await look(2)).focused).toBe(true);
  const bar = await look(2);
  expect(bar).toMatchObject({ selected: false, outline: 'none', afterOutline: 'none', afterShadow: 'none' });
  expect(bar.afterImage).toContain('linear-gradient');
  expect(bar.afterSize.startsWith('2px ')).toBe(true);
});
