// The preview of a dragged folder (retour de Noé, 29 décembre): a faded row opens where the folder will land,
// between two folders or one level deeper under the folder that takes it, and closes on Escape or outside the
// column. A real drag with the mouse, light and dark.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'folder-drag');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const ASSO = '00000000-0000-4000-8000-000000000105';
const scheme = (process.env.SHOT_THEME ?? 'dark') as 'light' | 'dark';
const COPRO = 'Projets/Copropriété';
const RENO = 'Projets/Rénovation';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

const nav = (page: Page) => page.getByRole('navigation', { name: 'Boîtes aux lettres' });
const block = (page: Page) => nav(page).locator(`[data-account-row="${ASSO}"]`);
const row = (page: Page, path: string) => block(page).locator(`[data-folder-drop="${path}"]`);
const preview = (page: Page) => nav(page).locator('[data-drop-preview]');

async function open(page: Page) {
  await page.addInitScript((theme) => localStorage.setItem('plimail.mock.theme', theme), scheme);
  await page.emulateMedia({ colorScheme: scheme });
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail/${ASSO}/INBOX`);
  await expect(nav(page).getByRole('link', { name: /^Banque/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

function writes(page: Page) {
  const out: { url: string; body: unknown }[] = [];
  page.on('request', (r) => {
    if (r.method() === 'GET') return;
    if (r.url().includes('/api/mail/folders') || r.url().endsWith('/api/auth/preferences'))
      out.push({ url: new URL(r.url()).pathname, body: r.postDataJSON() });
  });
  return out;
}

/** Presses on `from` and starts the drag, without letting go. */
async function pick(page: Page, from: Locator) {
  await from.scrollIntoViewIfNeeded();
  const a = await from.boundingBox();
  if (!a) throw new Error('source not on screen');
  await page.mouse.move(a.x + 60, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 70, a.y + a.height / 2 + 6, { steps: 3 });
  await expect(page.locator('[data-favorites-drop]')).toBeVisible();
}

/** Moves to `at` (0 top, 1 bottom) of `to`, as it is now. Twice: Chrome sends `dragover` on a move. */
async function hover(page: Page, to: Locator, at: number) {
  await to.scrollIntoViewIfNeeded();
  const b = await to.boundingBox();
  if (!b) throw new Error('target not on screen');
  await page.mouse.move(b.x + 60, b.y + b.height * at, { steps: 8 });
  await page.mouse.move(b.x + 61, b.y + b.height * at);
}

async function shot(page: Page, name: string) {
  await page.screenshot({
    path: join(outDir, `${name}-${scheme}.png`),
    clip: { x: 0, y: 0, width: 420, height: 900 },
  });
}

const top = async (l: Locator) => (await l.boundingBox())?.y ?? -1;
const left = async (l: Locator) => (await l.boundingBox())?.x ?? -1;

test('between two folders: a row opens above, at their level, and the server is not asked', async ({
  page,
}) => {
  await open(page);
  const sent = writes(page);
  await pick(page, row(page, RENO));
  await hover(page, row(page, COPRO), 0.15);
  await expect(preview(page)).toHaveCount(1);
  await expect(preview(page)).toHaveText('Rénovation');
  await expect(preview(page)).toHaveAttribute('data-indent', '1');
  // The row opened above Copropriété, which moved down under the pointer: nothing flickers.
  const before = await top(row(page, COPRO));
  expect(await top(preview(page))).toBeLessThan(before);
  await page.waitForTimeout(400);
  expect(await top(row(page, COPRO))).toBe(before);
  await expect(nav(page).locator('[data-drop-zone="into"]')).toHaveCount(0);
  await shot(page, 'before');
  // Let go on the preview itself.
  await hover(page, preview(page), 0.5);
  await expect(preview(page)).toHaveCount(1);
  await page.mouse.up();
  await expect(preview(page)).toHaveCount(0);
  await expect.poll(async () => (await top(row(page, RENO))) < (await top(row(page, COPRO)))).toBe(true);
  expect(sent).toEqual([{ url: '/api/auth/preferences', body: { folderOrder: { [ASSO]: [RENO, COPRO] } } }]);
});

test('after a folder: the row opens below it', async ({ page }) => {
  await open(page);
  await pick(page, row(page, COPRO));
  await hover(page, row(page, RENO), 0.85);
  await expect(preview(page)).toHaveAttribute('data-indent', '1');
  expect(await top(preview(page))).toBeGreaterThan(await top(row(page, RENO)));
  await shot(page, 'after');
  await page.keyboard.press('Escape');
  await page.mouse.up();
});

test('into a folder: it lights up and the row opens under it, one level deeper', async ({ page }) => {
  await open(page);
  const sent = writes(page);
  await pick(page, row(page, RENO));
  await hover(page, row(page, COPRO), 0.5);
  await expect(row(page, COPRO)).toHaveAttribute('data-drop-zone', 'into');
  await expect(preview(page)).toHaveAttribute('data-indent', '2');
  expect(await left(preview(page))).toBeGreaterThan((await left(row(page, COPRO))) + 40);
  const at = await top(preview(page));
  await page.waitForTimeout(400);
  expect(await top(preview(page))).toBe(at);
  await shot(page, 'into');
  await page.mouse.up();
  await expect(page.getByText('« Rénovation » déplacé dans « Copropriété ».')).toBeVisible();
  await expect(preview(page)).toHaveCount(0);
  expect(sent).toContainEqual({
    url: '/api/mail/folders/move',
    body: { accountId: ASSO, path: RENO, parentPath: COPRO },
  });
});

test('cancelled with Escape, or let go outside the column: the row closes and nothing changes', async ({
  page,
}) => {
  await open(page);
  const sent = writes(page);
  await pick(page, row(page, RENO));
  await hover(page, row(page, COPRO), 0.5);
  await expect(preview(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(preview(page)).toHaveCount(0);
  await page.mouse.up();

  await pick(page, row(page, RENO));
  await hover(page, row(page, COPRO), 0.5);
  await expect(preview(page)).toHaveCount(1);
  await page.mouse.move(900, 400, { steps: 8 });
  await expect(preview(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(row(page, RENO)).toBeVisible();
  expect(sent).toEqual([]);
});

test('Favoris: the row opens at the place, for a folder of a tree and for a favorite', async ({ page }) => {
  await open(page);
  const favorites = nav(page).locator('[data-favorites-drop]');
  for (const path of ['Archive/2025', RENO]) {
    await pick(page, row(page, path));
    await hover(page, favorites.getByRole('button', { name: 'Favoris' }), 0.5);
    await expect(preview(page)).toHaveCount(1);
    await page.mouse.up();
    await expect(preview(page)).toHaveCount(0);
  }
  const names = () =>
    favorites
      .locator('[data-folder-label]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-folder-label')));
  await expect.poll(names).toEqual(['2025', 'Rénovation']);
  const rows = favorites.locator('[data-favorite-key]');
  const a = await rows.nth(1).boundingBox();
  if (!a) throw new Error('no favorite');
  await page.mouse.move(a.x + 60, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 70, a.y + a.height / 2 - 6, { steps: 3 });
  await hover(page, rows.nth(0), 0.2);
  await expect(preview(page)).toContainText('Rénovation');
  await shot(page, 'favorite');
  await page.mouse.up();
  await expect.poll(names).toEqual(['Rénovation', '2025']);
});

test('Promotions: each mailbox has its own folder, none under Toutes les boîtes', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('plimail.mock.promotions', 'on'));
  await open(page);
  const all = nav(page).getByRole('link', { name: /^Promotions/ });
  await expect(all.first()).toBeVisible();
  // Every Promotions link sits inside a mailbox's block.
  expect(await all.count()).toBe(
    await nav(page).locator('[data-account-row] a', { hasText: 'Promotions' }).count(),
  );
  await shot(page, 'promotions');
});
