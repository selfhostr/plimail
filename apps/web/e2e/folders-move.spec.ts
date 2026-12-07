// Moving folders in the left column (retour 102): dragging one onto another makes it a subfolder, onto its
// account's header brings it back to the top, "Annuler" takes the move back, and "Déplacer vers…" does the same
// from the keyboard. Against the MSW mailbox: the Association account has Projets/Copropriété and Projets/Rénovation.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'folders-move');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const ASSO = '00000000-0000-4000-8000-000000000105';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const violations = await page.evaluate(async () => {
    const run = (
      window as unknown as {
        axe: {
          run: (ctx: Document, opts: object) => Promise<{ violations: { id: string; nodes: unknown[] }[] }>;
        };
      }
    ).axe;
    return (await run.run(document, { iframes: false })).violations;
  });
  expect(violations, JSON.stringify(violations, null, 2)).toEqual([]);
}

async function open(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail/${ASSO}/INBOX`);
  await expect(nav(page).getByRole('link', { name: /^Rénovation/ })).toBeVisible();
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Boîtes aux lettres' });
const row = (page: Page, name: RegExp) =>
  nav(page)
    .locator('[data-folder-drop]')
    .filter({ has: page.getByRole('link', { name }) });

/**
 * A native drag with the mouse, in small steps. `dragTo` scrolls the target into view after pressing the
 * source, which starts the drag on whatever row is under the pointer then.
 */
async function drag(page: Page, from: Locator, to: Locator) {
  await to.scrollIntoViewIfNeeded();
  const a = await from.boundingBox();
  if (!a) throw new Error('rows not on screen');
  await page.mouse.move(a.x + 60, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + 70, a.y + a.height / 2 + 3, { steps: 3 });
  // The Favoris drop target appears as soon as a folder is dragged and pushes the rows down: measure the
  // target (and scroll to it again) now, not before the drag started.
  await expect(page.locator('[data-favorites-drop]')).toBeVisible();
  await to.scrollIntoViewIfNeeded();
  const b = await to.boundingBox();
  if (!b) throw new Error('rows not on screen');
  await page.mouse.move(b.x + 60, b.y + b.height / 2, { steps: 8 });
  await page.mouse.up();
}

test('drag a folder into another, undo, then back to the top from the keyboard', async ({ page }) => {
  await open(page);
  const moves: unknown[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/mail/folders/move')) moves.push(r.postDataJSON());
  });

  await drag(page, row(page, /^Copropriété/), row(page, /^Rénovation/));
  await expect(page.getByText('« Copropriété » déplacé dans « Rénovation ».')).toBeVisible();
  // Now under Rénovation, one level deeper than before.
  await expect(nav(page).getByRole('button', { name: 'Replier Rénovation' })).toBeVisible();
  await page.screenshot({ path: join(outDir, 'moved.png') });
  await page.getByRole('button', { name: 'Annuler' }).click();
  await expect(nav(page).getByRole('button', { name: 'Replier Rénovation' })).toHaveCount(0);

  const renovation = nav(page).getByRole('link', { name: /^Rénovation/ });
  await renovation.focus();
  await page.keyboard.press('Shift+F10');
  const menu = page.getByRole('menu', { name: 'Actions du dossier Rénovation' });
  await expect(menu).toBeVisible();
  await axe(page);
  await page.screenshot({ path: join(outDir, 'menu.png') });
  await menu.getByRole('menuitem', { name: 'Déplacer vers…' }).click();
  await page.keyboard.type('racine');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByText('« Rénovation » remonté à la racine.')).toBeVisible();

  expect(moves).toEqual([
    { accountId: ASSO, path: 'Projets/Copropriété', parentPath: 'Projets/Rénovation' },
    { accountId: ASSO, path: 'Projets/Rénovation/Copropriété', parentPath: 'Projets' },
    { accountId: ASSO, path: 'Projets/Rénovation', parentPath: null },
  ]);
});
