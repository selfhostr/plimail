// The animated decorations in a real browser against the mock server (src/mocks/decorationMoving.ts: a ring whose red
// tells the image shown): what starts them, whole turns, no download before the first hover, nothing of the page moves.
import { expect, type Locator, type Page, test } from '@playwright/test';

const ATELIER = '00000000-0000-4000-8000-000000007101';
const TURN = 2200;
/** A busy machine: the file comes late, and one more turn may play before the last. */
const SLOW = { timeout: 15_000 };

// The other browser tests ask for less motion.
test.use({ reducedMotion: 'no-preference' });

/** Opens `path` and returns the animated files asked for, as they are. */
async function open(page: Page, path: string, mine?: string): Promise<string[]> {
  await page.addInitScript((mine) => {
    localStorage.setItem('plimail.mock.decoAnim', '1');
    if (mine) localStorage.setItem('plimail.mock.deco', mine);
  }, mine);
  const asked: string[] = [];
  page.on('request', (r) => {
    const file = /images\/(.*-anim.*\.webp)/.exec(r.url())?.[1];
    if (file && !r.serviceWorker()) asked.push(file);
  });
  await page.goto(path);
  await expect(page.locator('img[data-decoration]').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  return asked;
}

const claire = (page: Page) =>
  page.getByRole('list', { name: 'Personnes' }).getByRole('link', { name: /Claire/ });
const moving = (box: Locator) => box.locator('img[data-animated]');

test.setTimeout(120_000);

test('a row of the list: nothing before the hover, whole turns, the still image back, nothing moves', async ({
  page,
}) => {
  const asked = await open(page, '/chat');
  expect(asked).toEqual([]);
  const row = claire(page);
  const still = row.locator('img[data-decoration]');
  const place = await still.boundingBox();
  const rowPlace = await row.boundingBox();
  // How long the animated image was there, by the page's own clock.
  await row.evaluate((e) => {
    const w = window as unknown as { shownFor?: number };
    let since = 0;
    new MutationObserver((changes) => {
      for (const c of changes) {
        const has = (l: NodeList) => [...l].some((n) => n instanceof HTMLElement && n.dataset.animated);
        if (has(c.addedNodes)) since = performance.now();
        if (has(c.removedNodes)) w.shownFor = performance.now() - since;
      }
    }).observe(e, { childList: true, subtree: true });
  });
  // By the name, not the photo.
  await row.getByText(/Claire/).hover();
  await expect(moving(row)).toBeVisible(SLOW);
  expect(asked).toEqual(['diamant-anim-small.webp']);
  await expect(still).toBeHidden();
  expect(await moving(row).boundingBox()).toEqual(place);
  expect(await row.boundingBox()).toEqual(rowPlace);
  // Left at once: the turn goes to its end all the same.
  await page.mouse.move(700, 5);
  await expect(moving(row)).toHaveCount(0, SLOW);
  expect(await page.evaluate('shownFor')).toBeGreaterThanOrEqual(TURN);
  await expect(still).toBeVisible();
  expect(await still.boundingBox()).toEqual(place);
});

test('the header of a message moves the photo beside it; its text does not', async ({ page }) => {
  const asked = await open(page, '/chat');
  const group = page
    .locator('article')
    .filter({ has: page.locator('[data-decoration="inferno"]') })
    .last();
  await group.locator('p').first().hover();
  await page.waitForTimeout(300);
  expect(asked).toEqual([]);
  await group.locator('time').first().hover();
  await expect(moving(group)).toBeVisible(SLOW);
  expect(asked).toEqual(['inferno-anim-small.webp']);
});

test('the keyboard focus on a person plays, and stops when it goes', async ({ page }) => {
  await open(page, '/chat');
  const row = claire(page);
  await page.keyboard.press('Shift');
  await row.focus();
  await expect(moving(row)).toBeVisible(SLOW);
  await row.blur();
  await expect(moving(row)).toHaveCount(0, SLOW);
});

test('the card and the large photo play one turn when they open, with the large file', async ({ page }) => {
  const asked = await open(page, '/chat');
  const author = page.getByRole('button', { name: 'Profil de Théo Rossier' }).last();
  await author.focus();
  await page.keyboard.press('Enter');
  const card = page.getByRole('dialog', { name: 'Théo Rossier' });
  await expect(moving(card)).toBeVisible(SLOW);
  expect(asked).toContain('inferno-anim.webp');
  await page.mouse.move(2, 2);
  await expect(moving(card)).toHaveCount(0, SLOW);
  await card.getByRole('button', { name: 'Photo de Théo Rossier' }).click();
  const large = page.getByRole('dialog', { name: 'Photo de Théo Rossier' });
  await expect(moving(large)).toBeVisible(SLOW);
  await page.mouse.move(2, 2);
  await expect(moving(large)).toHaveCount(0, SLOW);
  await expect(large.locator('img[data-decoration]')).toBeVisible();
});

test('the picker: the cell under the pointer, and one turn of the one just chosen', async ({ page }) => {
  await open(page, '/chat');
  await page.getByRole('button', { name: /^Noé ?Profil et réglages$/ }).click();
  await page.getByRole('menuitem', { name: 'Modifier mon profil' }).click();
  const cell = (name: RegExp) => page.getByRole('radio', { name });
  await cell(/^Inferno/).hover();
  await expect(moving(cell(/^Inferno/))).toBeVisible(SLOW);
  await expect(page.locator('img[data-animated]')).toHaveCount(1);
  // Chosen with no pointer on it.
  await cell(/^Cosmos/).evaluate((e: HTMLElement) => e.click());
  await expect(moving(cell(/^Cosmos/))).toBeVisible(SLOW);
  await expect(moving(cell(/^Cosmos/))).toHaveCount(0, SLOW);
  await expect(cell(/^Cosmos/)).toHaveAttribute('aria-checked', 'true');
});

test('a call tile plays under the pointer only, below the speaking ring', async ({ page }) => {
  const asked = await open(page, `/chat?room=${ATELIER}`, 'cosmos');
  await page.getByRole('button', { name: 'Rejoindre' }).click();
  const tiles = page.getByRole('list', { name: 'Participants' });
  const tile = tiles.getByRole('listitem').filter({ hasText: 'Théo Rossier' });
  await expect(tile.locator('[data-decoration="inferno"]')).toBeVisible();
  await page.evaluate(`window.__mockRooms.patch('00000000-0000-4000-8000-000000000901', { speaking: true })`);
  await page.waitForTimeout(300);
  await expect(moving(tiles)).toHaveCount(0);
  expect(asked.filter((f) => f.startsWith('inferno'))).toEqual([]);
  await tile.hover();
  await expect(moving(tile)).toBeVisible(SLOW);
  const layers = await tile.evaluate((li) => {
    const img = li.querySelector('img[data-animated]') as Element;
    const face = img.closest('[data-decoration-zone]')?.parentElement as Element;
    return [
      getComputedStyle(img).zIndex,
      getComputedStyle(face, '::after').zIndex,
      face.parentElement === li,
    ];
  });
  expect(layers).toEqual(['1', '3', true]);
});

test('with less motion asked for, nothing moves and nothing is downloaded', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const asked = await open(page, '/chat');
  await claire(page).hover();
  await page.getByRole('button', { name: 'Profil de Théo Rossier' }).last().click();
  await expect(page.getByRole('dialog', { name: 'Théo Rossier' })).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator('img[data-animated]')).toHaveCount(0);
  expect(asked).toEqual([]);
});
