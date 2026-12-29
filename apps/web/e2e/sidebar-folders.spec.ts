// The folders of the left column (retours de Noé, 10 décembre): a folder dragged into the gap above or below a
// sibling changes the column's order only (no move reaches the server), a folder dragged onto Favoris is
// starred, a subfolder steps in by one step per level with its icon, name and chevron together (retours du
// 11 décembre), 10 px between an icon and its name, 28 px a level, the arrows at the right, and Réglages › Général can drop the account colours from the
// column. Against the MSW mailbox: the
// Association account has Projets/{Copropriété, Rénovation} and Archive/2025/Banque.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { settingsPage } from './settingsPage.ts';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'sidebar-folders');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const ASSO = '00000000-0000-4000-8000-000000000105';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

const nav = (page: Page) => page.getByRole('navigation', { name: 'Boîtes aux lettres' });
const row = (page: Page, path: string) => nav(page).locator(`[data-folder-drop="${path}"]`);

async function open(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail/${ASSO}/INBOX`);
  await expect(nav(page).getByRole('link', { name: /^Banque/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

/** Server requests that would change a folder: none may leave for a change of order. */
function folderWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && r.url().includes('/api/mail/folders')) writes.push(r.url());
  });
  return writes;
}

function preferencePatches(page: Page) {
  const patches: Record<string, unknown>[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PATCH' && r.url().endsWith('/api/auth/preferences')) patches.push(r.postDataJSON());
  });
  return patches;
}

/** A native drag with the mouse, in small steps, let go at `at` (0 top, 1 bottom) of the target row. */
async function drag(page: Page, from: Locator, to: Locator, at: number) {
  await from.scrollIntoViewIfNeeded();
  const a = await from.boundingBox();
  if (!a) throw new Error('source not on screen');
  await page.mouse.move(a.x + 60, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 70, a.y + a.height / 2 + 3, { steps: 3 });
  // The Favoris drop target appears as soon as a folder is dragged and pushes the rows down: measure now.
  await expect(page.locator('[data-favorites-drop]')).toBeVisible();
  await to.scrollIntoViewIfNeeded();
  const b = await to.boundingBox();
  if (!b) throw new Error('target not on screen');
  await page.mouse.move(b.x + 60, b.y + b.height * at, { steps: 8 });
  return async () => {
    await page.mouse.up();
  };
}

/** The order of the named folders in the Association account. */
const order = (page: Page, names: string[]) =>
  nav(page)
    .locator('[data-account-row]', { hasText: 'Association' })
    .getByRole('link')
    .evaluateAll(
      (links, wanted) =>
        links
          .map((l) => wanted.find((w) => (l.textContent ?? '').startsWith(w)))
          .filter((n) => n !== undefined),
      names,
    );

test('drag a folder above its sibling: the column changes, the server folders do not', async ({ page }) => {
  await open(page);
  const writes = folderWrites(page);
  const patches = preferencePatches(page);
  const release = await drag(page, row(page, 'Projets/Rénovation'), row(page, 'Projets/Copropriété'), 0.15);
  await expect(row(page, 'Projets/Copropriété')).toHaveAttribute('data-drop-zone', 'before');
  await page.screenshot({ path: join(outDir, 'drop-preview.png') });
  await release();
  await expect.poll(() => order(page, ['Copropriété', 'Rénovation'])).toEqual(['Rénovation', 'Copropriété']);
  expect(patches.at(-1)).toEqual({ folderOrder: { [ASSO]: ['Projets/Rénovation', 'Projets/Copropriété'] } });
  expect(writes).toEqual([]);
  await nav(page)
    .locator('[data-account-row]', { hasText: 'Association' })
    .screenshot({ path: join(outDir, 'reordered.png') });
});

test('Alt + arrow reorders from the keyboard, the focus stays on the folder', async ({ page }) => {
  await open(page);
  const writes = folderWrites(page);
  const inbox = nav(page)
    .locator('[data-account-row]', { hasText: 'Association' })
    .getByRole('link', { name: /^Réception/ });
  await inbox.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => order(page, ['Réception', 'Envoyés'])).toEqual(['Envoyés', 'Réception']);
  await expect(inbox).toBeFocused();
  await expect(nav(page).getByText('« Réception » en position 2 sur 6.')).toBeAttached();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Actions du dossier Réception' });
  await expect(menu.getByRole('menuitem', { name: 'Monter' })).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: 'Descendre' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await inbox.focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => order(page, ['Réception', 'Envoyés'])).toEqual(['Réception', 'Envoyés']);
  expect(writes).toEqual([]);
});

test('drag a folder onto Favoris: it is starred, nothing moves on the server', async ({ page }) => {
  await open(page);
  const writes = folderWrites(page);
  const release = await drag(
    page,
    row(page, 'Archive/2025'),
    page.locator('[data-favorites-drop]').getByRole('button', { name: 'Favoris' }),
    0.5,
  );
  await release();
  const favorites = nav(page).getByRole('region', { name: 'Favoris' });
  await expect(favorites.getByRole('link', { name: /^2025/ })).toBeVisible();
  expect(writes).toEqual([]);
});

test('a level steps in by 28 px, icon and name together, 10 px from icon to name, every arrow at the right', async ({
  page,
}) => {
  await open(page);
  const geometry = await nav(page)
    .locator('[data-folder-drop]')
    .evaluateAll((rows) =>
      rows
        .filter((r) => r.getAttribute('data-folder-drop'))
        .map((r) => {
          const icon = r.querySelector('a > svg, button[class*="noselect"] > svg') as SVGElement | null;
          const label = r.querySelector('a > span, button[class*="noselect"] > span') as HTMLElement | null;
          const text = label ? document.createRange() : null;
          const textNode = label ? [...label.childNodes].find((n) => n.nodeType === 3) : undefined;
          if (text && textNode) text.selectNodeContents(textNode);
          const chevron = r.querySelector(':scope > button[aria-expanded]') as HTMLElement | null;
          return {
            path: r.getAttribute('data-folder-drop') ?? '',
            icon: icon?.getBoundingClientRect().left ?? -1,
            iconRight: icon?.getBoundingClientRect().right ?? -1,
            label: label?.getBoundingClientRect().left ?? -1,
            text: text?.getBoundingClientRect().left ?? -1,
            chevron: chevron?.getBoundingClientRect().right ?? null,
          };
        }),
    );
  const by = Object.fromEntries(geometry.map((g) => [g.path, g]));
  const inbox = by.INBOX;
  if (!inbox) throw new Error('no inbox row');
  // One step per level (28 px), the same at every level: the icon of a folder at depth d is d steps in.
  const step = Math.round((by['Archive/2025']?.icon ?? 0) - (by.Archive?.icon ?? 0));
  expect(step).toBe(28);
  const depth = (path: string) => path.split('/').length - 1;
  for (const g of geometry) expect(Math.round(g.icon - inbox.icon), g.path).toBe(depth(g.path) * step);
  // 10 px from the icon to where the name's box starts, at every level.
  for (const g of geometry) expect(Math.round(g.label - g.iconRight), g.path).toBe(10);
  // The name steps in with its icon.
  expect(Math.round((by['Archive/2025']?.text ?? 0) - (by.Archive?.text ?? 0))).toBe(step);
  expect(Math.round((by['Archive/2025/Banque']?.text ?? 0) - (by.Archive?.text ?? 0))).toBe(2 * step);
  // Each arrow is at the right of its row, at one place whatever the level.
  const folds = geometry.filter((g) => g.chevron !== null);
  expect(folds.map((g) => g.path).sort()).toEqual(['Archive', 'Archive/2025', 'Projets']);
  for (const g of folds) expect(g.chevron as number, g.path).toBeGreaterThan(g.label);
  expect(by['Archive/2025']?.chevron).toBe(by.Archive?.chevron);
  expect(by.Projets?.chevron).toBe(by.Archive?.chevron);
  await nav(page)
    .locator('[data-account-row]', { hasText: 'Association' })
    .screenshot({ path: join(outDir, 'tree.png') });
});

test('Réglages: the account colours leave the column, the list keeps them', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/settings/mail');
  const dialog = settingsPage(page, 'Courrier');
  const toggle = dialog.getByRole('switch', {
    name: 'Couleur des comptes dans la colonne de gauche',
  });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Fermer les réglages' }).click();
  // In the page, not a reload: the mock server keeps the preference in memory.
  await page.evaluate(() => {
    history.pushState({}, '', '/mail');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await expect(list.locator('[data-account-mark] [data-account-dot]').first()).toBeVisible();
  await expect(nav(page).getByRole('button', { name: /^Perso/ })).toBeVisible();
  await expect(nav(page).locator('[data-account-dot]')).toHaveCount(0);
  await page.locator('aside').screenshot({ path: join(outDir, 'no-colours.png') });
});
