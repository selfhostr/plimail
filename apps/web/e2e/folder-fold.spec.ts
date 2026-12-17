// The chevron that folds a folder (retour Noé: "c'est galère de cliquer sur le bouton"): its target is at least
// 24 × 24 and as tall as the row, and a click on its very edge still folds. A click on the folder's own row
// opens the folder and leaves the subfolders as they were. Against the MSW mailbox: the Association account
// has Archives, its subfolder 2025 and under that Banque.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'folder-fold');
const NOW = new Date('2026-11-30T12:00:00+01:00');
const ASSO = '00000000-0000-4000-8000-000000000105';

test.beforeAll(() => mkdirSync(outDir, { recursive: true }));

const nav = (page: Page) => page.getByRole('navigation', { name: 'Boîtes aux lettres' });

async function open(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail/${ASSO}/INBOX`);
  await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toBeVisible();
}

test('the fold chevron is a 24 px target the height of its row, and its edge folds', async ({ page }) => {
  await open(page);
  const fold = nav(page).getByRole('button', { name: 'Replier Archives' });
  const link = nav(page).locator(`a[href="/mail/${ASSO}/Archive"]`);
  const b = (await fold.boundingBox()) as { x: number; y: number; width: number; height: number };
  const l = (await link.boundingBox()) as { x: number; y: number; width: number; height: number };
  await page.screenshot({
    path: join(outDir, 'before-click.png'),
    clip: { x: 0, y: 0, width: 360, height: 700 },
  });
  expect(b.width).toBeGreaterThanOrEqual(24);
  expect(b.height).toBeGreaterThanOrEqual(24);
  // The whole height of the row it belongs to.
  expect(b.height).toBeGreaterThanOrEqual(l.height - 1);
  // It never covers the folder's link: that one keeps its own clicks.
  expect(b.x + b.width).toBeLessThanOrEqual(l.x + 1);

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
  await page.screenshot({ path: join(outDir, 'after.png'), clip: { x: 0, y: 0, width: 360, height: 700 } });
});

test('a subfolder steps in with its icon and its name, and its arrow follows', async ({ page }) => {
  await open(page);
  const parent = nav(page).locator(`a[href="/mail/${ASSO}/Archive"]`);
  const child = nav(page).getByRole('link', { name: '2025', exact: true });
  const sibling = nav(page).locator(`a[href="/mail/${ASSO}/Trash"]`);
  const x = async (l: Locator) => ((await l.boundingBox()) as { x: number }).x;
  const iconStep = (await x(child.locator('svg').first())) - (await x(parent.locator('svg').first()));
  const nameStep =
    (await x(child.getByText('2025', { exact: true }))) -
    (await x(parent.getByText('Archives', { exact: true })));
  expect(iconStep).toBeGreaterThanOrEqual(16);
  expect(iconStep).toBeLessThanOrEqual(24);
  expect(Math.abs(nameStep - iconStep)).toBeLessThanOrEqual(1);
  // A folder without subfolders keeps its icon in the column of its siblings that have an arrow.
  expect(await x(sibling.locator('svg').first())).toBeCloseTo(await x(parent.locator('svg').first()), 0);
  // The arrow of each level sits left of the icon it opens, centred in its target, and steps in with it.
  const arrows = [
    [nav(page).getByRole('button', { name: 'Replier Archives' }), parent],
    [nav(page).getByRole('button', { name: 'Replier 2025' }), child],
  ] as const;
  const centres: number[] = [];
  for (const [fold, link] of arrows) {
    const b = (await fold.boundingBox()) as { x: number; width: number };
    const a = (await fold.locator('svg').boundingBox()) as { x: number; width: number };
    const icon = (await link.locator('svg').first().boundingBox()) as { x: number };
    expect(Math.abs(a.x + a.width / 2 - (b.x + b.width / 2))).toBeLessThanOrEqual(1);
    expect(a.x + a.width).toBeLessThanOrEqual(icon.x);
    centres.push(a.x + a.width / 2);
  }
  expect((centres[1] as number) - (centres[0] as number)).toBeCloseTo(iconStep, 0);
  await page.screenshot({ path: join(outDir, 'indent.png'), clip: { x: 0, y: 0, width: 360, height: 700 } });
});

test('a click on a folder with subfolders opens it and leaves them as they were', async ({ page }) => {
  await open(page);
  await nav(page).locator(`a[href="/mail/${ASSO}/Archive"]`).click();
  await expect(page).toHaveURL(/\/mail\/[^/]+\/Archive$/);
  await expect(nav(page).getByRole('button', { name: 'Replier Archives' })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: '2025', exact: true })).toBeVisible();
});

const box = async (l: Locator) =>
  (await l.boundingBox()) as { x: number; y: number; width: number; height: number };

test('the arrow of a subfolder takes the click at every level, and its row takes it in', async ({ page }) => {
  // Retour Noé: the arrows of subfolders did nothing, the row's indent lay over them and took the click.
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail/${ASSO}/${encodeURIComponent('Archive/2025')}`);
  const banque = nav(page).getByRole('link', { name: 'Banque', exact: true });
  await expect(banque).toBeVisible();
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
  // The folder being read: its row's background spans its arrow, icon and name.
  const row = nav(page).locator('[data-folder-drop="Archive/2025"]');
  const r = await box(row);
  expect(b.x).toBeGreaterThanOrEqual(r.x);
  expect(b.x + b.width).toBeLessThanOrEqual(r.x + r.width);
  expect(await row.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await page.screenshot({
    path: join(outDir, 'subfolder-row.png'),
    clip: { x: 0, y: 0, width: 360, height: 700 },
  });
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

test('every arrow is inside the column: one step in from the account, one step per level', async ({
  page,
}) => {
  await open(page);
  const account = nav(page).getByRole('button', { name: /^Association/ });
  const centre = async (l: Locator) => {
    const a = await box(l.locator('svg').first());
    return a.x + a.width / 2;
  };
  const steps = [
    await centre(account),
    await centre(nav(page).getByRole('button', { name: 'Replier Archives' })),
    await centre(nav(page).getByRole('button', { name: 'Replier 2025' })),
  ];
  const step = (steps[2] as number) - (steps[1] as number);
  expect(step).toBeCloseTo(20, 0);
  expect(Math.abs((steps[1] as number) - (steps[0] as number) - step)).toBeLessThanOrEqual(2);
  // No arrow sits left of the account's own.
  const nav0 = await box(nav(page));
  for (const name of ['Replier Archives', 'Replier 2025', 'Replier Projets']) {
    const b = await box(nav(page).getByRole('button', { name }));
    expect(b.x).toBeGreaterThanOrEqual(nav0.x);
    expect(b.x).toBeGreaterThanOrEqual(steps[0] as number);
  }
});
