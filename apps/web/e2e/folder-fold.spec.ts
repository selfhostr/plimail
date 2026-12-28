// The arrow that folds a folder (retour Noé: "c'est galère de cliquer sur le bouton"): at the right of its row, at
// one fixed place whatever the level, a target at least 24 × 24 and as tall as the row, and a click on its very
// edge still folds. A click on the folder's own row opens the folder and leaves the subfolders as they were.
// The account's arrow is the same size, a little thicker, at the same place; the icons of the folders and the
// address of the account start on one line. Against the MSW mailbox: the Association account
// has Archives, its subfolder 2025 and under that Banque.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'folder-fold');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const ASSO = '00000000-0000-4000-8000-000000000105';
const PERSO = '00000000-0000-4000-8000-000000000101';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

const nav = (page: Page) => page.getByRole('navigation', { name: 'Boîtes aux lettres' });

/** Each account's folders come on their own: those of the account above, once there, push this one down. */
const settled = (page: Page) => expect(nav(page).locator(`a[href="/mail/${PERSO}/Trash"]`)).toBeVisible();

async function open(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail/${ASSO}/INBOX`);
  await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toBeVisible();
  await settled(page);
}

const box = async (l: Locator) =>
  (await l.boundingBox()) as { x: number; y: number; width: number; height: number };

const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(outDir, name), clip: { x: 0, y: 0, width: 360, height: 700 } });

test('the fold arrow is a 24 px target the height of its row, at the right, and its edge folds', async ({
  page,
}) => {
  await open(page);
  const fold = nav(page).getByRole('button', { name: 'Replier Archives' });
  const link = nav(page).locator(`a[href="/mail/${ASSO}/Archive"]`);
  const row = nav(page).locator('[data-folder-drop="Archive"]').first();
  const b = await box(fold);
  const l = await box(link);
  const r = await box(row);
  await shot(page, 'before-click.png');
  expect(b.width).toBeGreaterThanOrEqual(24);
  expect(b.height).toBeGreaterThanOrEqual(24);
  expect(b.height).toBeGreaterThanOrEqual(l.height - 1);
  // At the right edge of the row, over the link's reserved padding and not over its name.
  expect(r.x + r.width - (b.x + b.width)).toBeLessThanOrEqual(3);
  const name = await box(link.getByText('Archives', { exact: true }));
  expect(b.x).toBeGreaterThanOrEqual(name.x + name.width);
  // The 16 px arrow sits 6 px from the edge.
  const a = await box(fold.locator('svg'));
  expect(a.width).toBeCloseTo(16, 0);
  expect(r.x + r.width - (a.x + a.width)).toBeCloseTo(6, 0);

  // The four corners, each a click on the very edge of the target.
  const corners = [
    [b.x + 1, b.y + 1],
    [b.x + b.width - 2, b.y + 1],
    [b.x + b.width - 2, b.y + b.height - 2],
    [b.x + 1, b.y + b.height - 2],
  ];
  for (const [x, y] of corners) {
    await page.mouse.click(x as number, y as number);
    await expect(nav(page).getByRole('button', { name: 'Déplier Archives' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toHaveCount(0);
    await page.mouse.click(x as number, y as number);
    await expect(nav(page).getByRole('button', { name: 'Replier Archives' })).toBeVisible();
    await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toBeVisible();
  }
  // A click on the arrow folds; it never opens the folder.
  await expect(page).toHaveURL(/\/mail\/[^/]+\/INBOX$/);
  await shot(page, 'after.png');
});

test("a subfolder steps in by 28 px, its icon under its parent's name, and every arrow stays at the right", async ({
  page,
}) => {
  await open(page);
  const parent = nav(page).locator(`a[href="/mail/${ASSO}/Archive"]`);
  const child = nav(page).getByRole('link', { name: '2025', exact: true });
  const sibling = nav(page).locator(`a[href="/mail/${ASSO}/Trash"]`);
  const x = async (l: Locator) => ((await l.boundingBox()) as { x: number }).x;
  const iconStep = (await x(child.locator('svg').first())) - (await x(parent.locator('svg').first()));
  const nameStep =
    (await x(child.getByText('2025', { exact: true }))) -
    (await x(parent.getByText('Archives', { exact: true })));
  expect(iconStep).toBeCloseTo(28, 0);
  expect(Math.abs(nameStep - iconStep)).toBeLessThanOrEqual(1);
  // The child's icon falls under the parent's name, 10 px after its own icon.
  expect(await x(child.locator('svg').first())).toBeCloseTo(
    await x(parent.getByText('Archives', { exact: true })),
    0,
  );
  // A folder without subfolders keeps its icon in the column of its siblings that have an arrow, and the same
  // room on the right, so the counts line up whether or not there is one.
  expect(await x(sibling.locator('svg').first())).toBeCloseTo(await x(parent.locator('svg').first()), 0);
  const pad = (l: Locator) => l.evaluate((el) => getComputedStyle(el).paddingRight);
  expect(await pad(sibling)).toBe(await pad(parent));
  // The arrows of every level end at the same place; the account's too.
  const rights: number[] = [];
  for (const name of ['Replier Archives', 'Replier 2025']) {
    const a = await box(nav(page).getByRole('button', { name }).locator('svg'));
    rights.push(a.x + a.width);
  }
  const acct = await box(
    nav(page)
      .getByRole('button', { name: /^Association/ })
      .locator('svg')
      .last(),
  );
  rights.push(acct.x + acct.width);
  expect(Math.max(...rights) - Math.min(...rights)).toBeLessThanOrEqual(1);
  await shot(page, 'indent.png');
});

test("the account's address and the icons of its folders start on one line, no arrow at the left", async ({
  page,
}) => {
  await open(page);
  const account = nav(page).getByRole('button', { name: /^Association/ });
  const group = nav(page).locator('[data-account-row]', { hasText: 'Association' });
  const name = await box(account.getByText('Association', { exact: true }));
  const icon = await box(group.locator('a svg').first());
  expect(Math.abs(name.x - icon.x)).toBeLessThanOrEqual(1);
  const g = await box(group);
  expect(icon.x - g.x).toBeCloseTo(10, 0);
  // The arrows are all on the right half of the row.
  for (const arrow of await group.locator('button[aria-expanded] svg').all()) {
    const a = await box(arrow);
    expect(a.x).toBeGreaterThan(g.x + g.width / 2);
  }
  // Heavier for the account than for a folder.
  const stroke = (l: Locator) => l.evaluate((el) => Number(el.getAttribute('stroke-width')));
  expect(await stroke(account.locator('svg').last())).toBeGreaterThan(
    (await stroke(nav(page).getByRole('button', { name: 'Replier Archives' }).locator('svg'))) + 0.5,
  );
});

test('a click on a folder with subfolders opens it and leaves them as they were', async ({ page }) => {
  await open(page);
  await nav(page).locator(`a[href="/mail/${ASSO}/Archive"]`).click();
  await expect(page).toHaveURL(/\/mail\/[^/]+\/Archive$/);
  await expect(nav(page).getByRole('button', { name: 'Replier Archives' })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toBeVisible();
});

test('the arrow of a subfolder takes the click at every level, and its row takes it in', async ({ page }) => {
  // Retour Noé: the arrows of subfolders did nothing, the row's indent lay over them and took the click.
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail/${ASSO}/${encodeURIComponent('Archive/2025')}`);
  const banque = nav(page).getByRole('link', { name: 'Banque', exact: true });
  await expect(banque).toBeVisible();
  await settled(page);
  const fold = nav(page).getByRole('button', { name: 'Replier 2025' });
  const b = await box(fold);
  const hit = await page.evaluate(
    ([x, y]) =>
      document
        .elementFromPoint(x as number, y as number)
        ?.closest('button')
        ?.getAttribute('aria-label'),
    [b.x + b.width / 2, b.y + b.height / 2],
  );
  expect(hit).toBe('Replier 2025');
  // The folder being read: its row's background takes the whole width of the column, arrow included.
  const row = nav(page).locator('[data-folder-drop="Archive/2025"]');
  const r = await box(row);
  expect(b.x).toBeGreaterThanOrEqual(r.x);
  expect(b.x + b.width).toBeLessThanOrEqual(r.x + r.width);
  const top = await box(nav(page).locator('[data-folder-drop="Archive"]').first());
  expect(r.x).toBeCloseTo(top.x, 0);
  expect(r.width).toBeCloseTo(top.width, 0);
  expect(await row.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await shot(page, 'subfolder-row.png');
  // The folder being read folds like any other, and so does its parent, even if that hides it.
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(nav(page).getByRole('button', { name: 'Déplier 2025' })).toBeVisible();
  await expect(banque).toHaveCount(0);
  await nav(page).getByRole('button', { name: 'Déplier 2025' }).click();
  await expect(banque).toBeVisible();
  const parent = await box(nav(page).getByRole('button', { name: 'Replier Archives' }));
  await page.mouse.click(parent.x + parent.width / 2, parent.y + parent.height / 2);
  await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toHaveCount(0);
  await nav(page).getByRole('button', { name: 'Déplier Archives' }).click();
  await expect(banque).toBeVisible();
});
