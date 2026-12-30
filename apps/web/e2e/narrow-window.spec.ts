// A desktop window pulled narrow (760 px): the left column folds to its icons and opens over the page, nothing
// sticks out past the window's edge, the agenda's header keeps one line and the contacts drop their table.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

test.use({ viewport: { width: 760, height: 700 } });

const shots = join(import.meta.dirname, '..', 'test-results', 'narrow-window');

const NOW = new Date('2026-12-09T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';
const ASSO = '00000000-0000-4000-8000-000000000105';

/** Visible elements whose box crosses the window's right edge, or text cut off without an ellipsis. */
async function overflowing(page: Page) {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const out: string[] = [];
    const label = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.getAttribute('aria-label') ? `[${el.getAttribute('aria-label')}]` : ''} "${(el.textContent ?? '').trim().slice(0, 24)}"`;
    for (const el of document.querySelectorAll('#main *, aside *')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.position === 'fixed') continue;
      if (r.right > vw + 1 && r.left < vw) out.push(`past the edge: ${label(el)}`);
      const h = el as HTMLElement;
      // A word drawn in an icon (the plate of a file) has no client box to be measured against.
      if (el instanceof SVGElement) continue;
      if (
        el.children.length === 0 &&
        (el.textContent ?? '').trim() &&
        cs.overflowX === 'visible' &&
        h.scrollWidth > h.clientWidth + 1
      )
        out.push(`spills: ${label(el)}`);
    }
    return [...new Set(out)];
  });
}

/** Pairs of the given boxes that overlap. */
function overlaps(boxes: { name: string; x: number; y: number; width: number; height: number }[]) {
  const out: string[] = [];
  for (const [i, a] of boxes.entries())
    for (const b of boxes.slice(i + 1))
      if (
        a.x < b.x + b.width - 1 &&
        b.x < a.x + a.width - 1 &&
        a.y < b.y + b.height - 1 &&
        b.y < a.y + a.height - 1
      )
        out.push(`${a.name} / ${b.name}`);
  return out;
}

async function boxesOf(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((els) =>
    els
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          name: el.getAttribute('aria-label') ?? (el.textContent ?? '').trim(),
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
        };
      })
      .filter((b) => b.width > 0 && b.height > 0),
  );
}

async function open(page: Page, path: string) {
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
}

for (const [name, path, ready] of [
  ['the mail list', '/mail', 'Liste des mails'],
  ['an open conversation', `/mail?m=${THREAD}`, 'Lecture'],
  ['the agenda', '/calendar?week=2026-12-07', null],
  ['the contacts', '/contacts', 'Liste des contacts'],
] as const) {
  test(`nothing sticks out of a 760 px window: ${name}`, async ({ page }) => {
    await open(page, path);
    if (ready) await expect(page.getByRole('region', { name: ready })).toBeVisible();
    else await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => undefined);
    expect(await overflowing(page)).toEqual([]);
  });
}

test('the left column folds to its icons and opens over the page until a click elsewhere or Escape', async ({
  page,
}) => {
  // The Association account, open in the column: its Archives folder is listed when the column is.
  await open(page, `/mail/${ASSO}/INBOX`);
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await expect(list).toBeVisible();
  const aside = page.locator('aside#app-nav');
  const menu = page.getByRole('button', { name: 'Navigation' });
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  expect((await aside.boundingBox())?.width).toBeLessThanOrEqual(64);
  // Folded: the accounts' folders are not listed.
  const folder = aside.locator(`a[href="/mail/${ASSO}/Archive"]`);
  await expect(folder).toBeHidden();
  const listX = (await list.boundingBox())?.x;
  // After the rail (56 px) and the folded column.
  expect(listX).toBeLessThanOrEqual(56 + 64);
  const rail = page.getByRole('navigation', { name: 'Applications' });
  expect(await rail.boundingBox()).toMatchObject({ x: 0, width: 56 });

  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(folder).toBeVisible();
  // The column opens with a transition of its width: its size is read once it is there.
  await expect.poll(async () => (await aside.boundingBox())?.width).toBeGreaterThanOrEqual(240);
  // The rail stays at the left, uncovered: the open column and its scrim start after it.
  expect((await aside.boundingBox())?.x).toBe(56);
  expect(await rail.boundingBox()).toMatchObject({ x: 0, width: 56 });
  const probe = await page.evaluate(() =>
    document.elementFromPoint(28, 40)?.closest('nav')?.getAttribute('aria-label'),
  );
  expect(probe).toBe('Applications');
  // Over the page: the list has not moved.
  expect((await list.boundingBox())?.x).toBe(listX);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, 'column-open.png') });

  // A click outside puts it away.
  await page.mouse.click(700, 400);
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(folder).toBeHidden();

  // Escape too, and the keyboard is back on the button.
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await expect(menu).toBeFocused();

  // Picking a folder is done with it.
  await menu.click();
  await folder.click();
  await expect(page).toHaveURL(new RegExp(`/mail/${ASSO}/Archive`));
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
});

test('the wide window keeps its column and has no menu button', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, '/mail');
  await expect(page.getByRole('region', { name: 'Liste des mails' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Navigation' })).toHaveCount(0);
  expect((await page.locator('aside#app-nav').boundingBox())?.width).toBeGreaterThanOrEqual(200);
});

test('the agenda header keeps one line, its title short, its controls apart', async ({ page }) => {
  await open(page, '/calendar?week=2026-12-07');
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toHaveText('7–13 décembre 2026');
  const t = await title
    .locator('button > span')
    .first()
    .evaluate((el) => ({
      height: el.getBoundingClientRect().height,
      line: Number.parseFloat(getComputedStyle(el).lineHeight) || 24,
    }));
  expect(t.height).toBeLessThan(t.line * 1.5);
  const header = 'header[data-print-header]';
  expect(overlaps(await boxesOf(page, `${header} button, ${header} label`))).toEqual([]);
  expect((await page.locator(header).boundingBox())?.height).toBeLessThanOrEqual(72);
  // The view is picked from a menu.
  await page.getByRole('button', { name: /^Vue/ }).click();
  await page.getByRole('menuitemradio', { name: 'Mois' }).click();
  await expect(page).toHaveURL(/view=month/);
});

test('the contacts are a plain list: no column headers on top of each other, each row its name and address', async ({
  page,
}) => {
  await open(page, '/contacts');
  const list = page.getByRole('region', { name: 'Liste des contacts' });
  await expect(list.getByRole('link').first()).toBeVisible();
  const heads = await boxesOf(page, '[aria-hidden="true"] > span');
  const named = heads.filter((b) => ['Nom', 'E-mail', 'Téléphone', 'Groupes'].includes(b.name));
  expect(overlaps(named)).toEqual([]);
  // A row shows the name and the address, both readable (not squeezed to nothing).
  const row = list.getByRole('link').first();
  const texts = await row
    .locator('span')
    .evaluateAll((els) =>
      els
        .filter((el) => el.children.length === 0 && (el.textContent ?? '').includes('@'))
        .map((el) => el.getBoundingClientRect().width),
    );
  expect(texts.length).toBeGreaterThan(0);
  expect(Math.min(...texts)).toBeGreaterThan(80);
});
