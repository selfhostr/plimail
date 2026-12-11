// The windows of Écrire as Noé asked for them on 10 December: the hour of « Envoyer plus tard », the narrow column
// of labels, the sender taken from the mailbox on screen, windows resized by their edges and kept at that size,
// several messages at once (folded to bars at the bottom right), the small window controls, the Gmail-like
// formatting bar, and the PGP lock of the footer; axe in both themes, with captures for the PR.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { accounts } from '../src/mocks/fixtures.ts';
import { fromPicker } from './fromPicker.ts';

const require = createRequire(import.meta.url);
const shots = join(import.meta.dirname, '..', 'test-results', 'compose-windows');
const NOW = new Date('2026-11-30T10:58:00+01:00');

/** axe on the page; with a menu open, on the menu (React Aria hides the rest of the page from assistive tech). */
async function violations(page: Page, { menu = false } = {}) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async (menu) => {
    const axe = (
      window as unknown as {
        axe: { run: (c: unknown, o?: object) => Promise<{ violations: unknown[] }> };
      }
    ).axe;
    const context = menu ? { include: [['[role="menu"]']] } : document;
    return (await axe.run(context, menu ? { rules: { region: { enabled: false } } } : {})).violations;
  }, menu);
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 899);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const windows = (page: Page) => page.getByRole('dialog', { name: "Fenêtre d'écriture" });

async function open(page: Page, path = '/mail'): Promise<Locator> {
  await page.clock.setFixedTime(NOW);
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Écrire' }).click();
  const win = windows(page).last();
  await expect(fromPicker(win)).toBeVisible();
  return win;
}

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error('not laid out');
  return b;
};

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((theme) => localStorage.setItem('plimail.theme', theme), theme);
      await page.emulateMedia({ colorScheme: theme });
    });

    test(`the formatting bar, the footer and the header, with axe ${theme}`, async ({ page }) => {
      const win = await open(page);
      await win.getByRole('combobox', { name: 'À' }).fill('ann@example.org');
      await page.keyboard.press('Enter');
      await win.getByRole('textbox', { name: 'Objet' }).fill('Devis 2027');
      const editor = win.getByRole('textbox', { name: 'Corps du message' });
      await editor.click();
      await page.keyboard.press('ControlOrMeta+b');
      await page.keyboard.type('Bonjour');

      const bar = win.getByRole('toolbar', { name: 'Mise en forme' });
      await expect(bar.getByRole('button', { name: 'Gras' })).toHaveAttribute('aria-pressed', 'true');
      // One pill, 32 to 36 px high, its icons at 16 px.
      const pill = bar.locator(':scope > div').first();
      const pillBox = await box(pill);
      expect(pillBox.height).toBeGreaterThanOrEqual(32);
      expect(pillBox.height).toBeLessThanOrEqual(36);
      expect(await pill.evaluate((el) => getComputedStyle(el).borderRadius)).not.toBe('0px');
      const icon = await box(bar.getByRole('button', { name: 'Liste à puces' }).locator('svg'));
      expect(Math.round(icon.width)).toBe(16);
      await expect(bar.getByRole('separator')).toHaveCount(8);

      // The window's controls: small, side by side.
      const header = win.locator('header');
      expect((await box(header)).height).toBeLessThanOrEqual(40);
      const controls = await Promise.all(
        ['Ouvrir dans une nouvelle fenêtre', 'Réduire', 'Agrandir', 'Fermer, le brouillon est gardé'].map(
          (name) => box(header.getByRole('button', { name, exact: true })),
        ),
      );
      for (const [i, c] of controls.entries()) {
        expect(c.width).toBeGreaterThanOrEqual(24);
        expect(c.height).toBeGreaterThanOrEqual(24);
        const next = controls[i + 1];
        if (next) expect(next.x - (c.x + c.width)).toBeLessThanOrEqual(1);
      }

      // React Aria shows a tooltip on hover only once the pointer is in use again, not right after typing.
      await win.getByRole('heading').click();
      await bar.getByRole('button', { name: 'Gras' }).hover();
      await expect(page.getByRole('tooltip')).toHaveText(/^Gras(Ctrl\+B|⌘B)$/);
      await shot(page, `bar-${theme}`);
      expect(await violations(page)).toEqual([]);

      await page.mouse.move(0, 899);
      await bar.getByRole('button', { name: 'Police' }).click();
      await expect(page.getByRole('menu', { name: 'Police' })).toBeVisible();
      await shot(page, `bar-font-menu-${theme}`);
      expect(await violations(page, { menu: true })).toEqual([]);
    });

    test(`several messages at once, folded to bars at the bottom right ${theme}`, async ({ page }) => {
      await open(page);
      const first = windows(page).first();
      await first.getByRole('textbox', { name: 'Objet' }).fill('Devis');
      await page.getByRole('button', { name: 'Écrire' }).click();
      await expect(windows(page)).toHaveCount(2);
      const second = windows(page).nth(1);
      await expect(fromPicker(second)).toBeVisible();
      await second.getByRole('textbox', { name: 'Objet' }).fill('Facture');
      await page.getByRole('button', { name: 'Écrire' }).click();
      await expect(windows(page)).toHaveCount(3);
      await expect(first).toHaveAttribute('data-minimized', 'true');
      await expect(second).toHaveAttribute('data-minimized', 'true');
      await expect(first.getByRole('heading')).toHaveText('Devis');

      // The bars sit on the bottom edge, left of the open window, none over another.
      const view = page.viewportSize() ?? { width: 1440, height: 900 };
      const boxes = await Promise.all([0, 1, 2].map((i) => box(windows(page).nth(i))));
      for (const [i, b] of boxes.entries()) {
        expect(Math.round(b.y + b.height)).toBe(view.height);
        const next = boxes[i + 1];
        if (next) expect(b.x + b.width).toBeLessThanOrEqual(next.x);
      }
      await shot(page, `several-${theme}`);
      expect(await violations(page)).toEqual([]);

      // A bar unfolds as it was; the one in front folds.
      await first.getByRole('heading').click();
      await expect(first).toHaveAttribute('data-minimized', 'false');
      await expect(windows(page).nth(2)).toHaveAttribute('data-minimized', 'true');
      await expect(first.getByRole('textbox', { name: 'Objet' })).toHaveValue('Devis');
    });
  });
}

test.describe('compose windows', () => {
  test('Envoyer plus tard says the hour of each quick choice', async ({ page }) => {
    const win = await open(page);
    await win.getByRole('button', { name: 'Autres façons d’envoyer' }).click();
    await page.getByRole('menuitem', { name: 'Envoyer plus tard' }).click();
    const later = page.getByRole('menu', { name: 'Envoyer plus tard' });
    // The hour as the interface's language writes it (Intl): « 8:00 » in French.
    await expect(later.getByRole('menuitem')).toHaveText([
      'Dans 1 heure',
      /^Demain matin, 0?8:00$/,
      /^Lundi matin, 0?8:00$/,
      'Choisir une date et une heure',
    ]);
    await shot(page, 'send-later');
  });

  test('the labels make one narrow column, the fields right after it', async ({ page }) => {
    const win = await open(page);
    await win.getByRole('button', { name: 'Cc Cci' }).click();
    const fields = [
      fromPicker(win),
      win.getByRole('combobox', { name: 'À' }),
      win.getByRole('combobox', { name: 'Cc', exact: true }),
      win.getByRole('textbox', { name: 'Objet' }),
    ];
    const lefts = await Promise.all(fields.map(async (f) => (await box(f)).x));
    // aligned
    expect(Math.max(...lefts) - Math.min(...lefts)).toBeLessThanOrEqual(1);
    // close to the longest label (« Objet »): no wide empty column
    const objet = await box(win.locator('label', { hasText: 'Objet' }));
    const gap = (lefts[0] ?? 0) - (objet.x + objet.width);
    expect(gap).toBeGreaterThanOrEqual(4);
    expect(gap).toBeLessThanOrEqual(12);
    await shot(page, 'labels');
  });

  test('a new message is written from the mailbox on screen', async ({ page }) => {
    const gmail = accounts[2];
    const win = await open(page, `/mail/${gmail?.id}/INBOX`);
    await expect(fromPicker(win)).toContainText(`${gmail?.name} · ${gmail?.email_address}`);
  });

  test('is resized by its corner and its edges, within bounds, and keeps its size', async ({ page }) => {
    const win = await open(page);
    const before = await box(win);
    // The grip of the free corner, top left.
    const grip = win.locator('[data-edge="nw"]');
    await expect(grip).toHaveAttribute('data-grip', 'true');
    const g = await box(grip);
    await page.mouse.move(g.x + 4, g.y + 4);
    await page.mouse.down();
    await page.mouse.move(g.x - 196, g.y - 96, { steps: 5 });
    await page.mouse.up();
    const after = await box(win);
    expect(Math.round(after.width - before.width)).toBe(200);
    expect(Math.round(after.height - before.height)).toBe(100);
    // still in the corner
    expect(Math.round(after.x + after.width)).toBe(Math.round(before.x + before.width));
    await shot(page, 'resized');

    // Never smaller than its bound, by its left edge.
    const w = await box(win.locator('[data-edge="w"]'));
    await page.mouse.move(w.x + 2, w.y + 40);
    await page.mouse.down();
    await page.mouse.move(w.x + 1200, w.y + 40, { steps: 5 });
    await page.mouse.up();
    expect(Math.round((await box(win)).width)).toBe(420);

    // Kept for the next window, after a reload too.
    await page.reload();
    await page.getByRole('button', { name: 'Écrire' }).click();
    const next = windows(page).last();
    await expect(fromPicker(next)).toBeVisible();
    expect(Math.round((await box(next)).width)).toBe(420);
    expect(Math.round((await box(next)).height)).toBe(Math.round(after.height));
  });

  test('enlarges with arrows, and comes back', async ({ page }) => {
    const win = await open(page);
    await win.getByRole('button', { name: 'Agrandir' }).click();
    await expect(win).toHaveAttribute('data-maximized', 'true');
    await expect(win.getByRole('button', { name: 'Réduire la taille' })).toBeVisible();
    await shot(page, 'maximized');
    await win.getByRole('button', { name: 'Réduire la taille' }).click();
    await expect(win).toHaveAttribute('data-maximized', 'false');
  });
});
