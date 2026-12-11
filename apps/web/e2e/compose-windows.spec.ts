// The windows of Écrire as Noé asked for them on 10 and 11 December: the hour of « Envoyer plus tard », the narrow
// column of labels, the sender taken from the mailbox on screen, windows resized by their edges and kept at that
// size, the radius of the app's cards with no drawn grip, the title as large as the fields, several messages side by
// side at the bottom right (the older folded to its bar when there is no room for both), the formatting bar above
// the foot that folds what does not fit into « … », and the foot on one line; axe in both themes, with captures.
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

/**
 * Opens a new message from `path`, in `theme`. Light is picked in Réglages as a user does (the server's preference
 * wins over the cached one), then the router moves to `path` without a reload: the mock keeps it while the page lives.
 */
async function open(page: Page, path = '/mail', theme: 'dark' | 'light' = 'dark'): Promise<Locator> {
  await page.clock.setFixedTime(NOW);
  if (theme === 'dark') await page.goto(path);
  else {
    await page.goto('/settings/general');
    await page.getByText('Clair', { exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.waitForLoadState('networkidle');
    await page.evaluate((to) => {
      history.pushState({}, '', to);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, path);
  }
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
    test(`the formatting bar, the foot and the header, with axe ${theme}`, async ({ page }) => {
      const win = await open(page, '/mail', theme);
      await win.getByRole('combobox', { name: 'À' }).fill('ann@example.org');
      await page.keyboard.press('Enter');
      await win.getByRole('textbox', { name: 'Objet' }).fill('Devis 2027');
      const editor = win.getByRole('textbox', { name: 'Corps du message' });
      await editor.click();
      await page.keyboard.press('ControlOrMeta+b');
      await page.keyboard.type('Bonjour');

      const winBox = await box(win);
      const bar = win.getByRole('toolbar', { name: 'Mise en forme' });
      await expect(bar.getByRole('button', { name: 'Gras' })).toHaveAttribute('aria-pressed', 'true');
      // One pill, as wide as the form, inside the window; its icons at 16 px.
      const pill = bar.locator(':scope > div').first();
      const pillBox = await box(pill);
      expect(pillBox.height).toBeGreaterThanOrEqual(36);
      expect(pillBox.height).toBeLessThanOrEqual(40);
      expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(winBox.x + winBox.width - 8);
      expect(await pill.evaluate((el) => getComputedStyle(el).borderRadius)).not.toBe('0px');
      const icon = await box(bar.getByRole('button', { name: 'Liste à puces' }).locator('svg'));
      expect(Math.round(icon.width)).toBe(16);
      await expect(bar.getByRole('separator')).toHaveCount(4);
      // « … » is the last of the pill, at its right end.
      const more = await box(bar.getByRole('button', { name: 'Plus de mise en forme' }));
      expect(pillBox.x + pillBox.width - (more.x + more.width)).toBeLessThanOrEqual(8);

      // The foot: one line, the bin first, Envoyer last at the right.
      const footer = win.locator('footer');
      const centres = await footer
        .getByRole('button')
        .evaluateAll((els) =>
          els.map((e) => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2)),
        );
      expect(Math.max(...centres) - Math.min(...centres)).toBeLessThanOrEqual(1);
      const bin = await box(footer.getByRole('button', { name: 'Supprimer le brouillon' }));
      const chevron = await box(footer.getByRole('button', { name: 'Autres façons d’envoyer' }));
      expect(bin.x - winBox.x).toBeLessThanOrEqual(20);
      expect(winBox.x + winBox.width - (chevron.x + chevron.width)).toBeLessThanOrEqual(20);
      expect(pillBox.y + pillBox.height).toBeLessThanOrEqual(bin.y);

      // The window: the radius of the app's cards on its four corners; the title as large as the subject.
      const radii = await win.evaluate((el) => {
        const css = getComputedStyle(el);
        const probe = document.createElement('i');
        probe.style.borderRadius = 'var(--radius-card)';
        document.body.append(probe);
        const card = getComputedStyle(probe).borderTopLeftRadius;
        probe.remove();
        return {
          card,
          corners: [
            css.borderTopLeftRadius,
            css.borderTopRightRadius,
            css.borderBottomLeftRadius,
            css.borderBottomRightRadius,
          ],
        };
      });
      expect(radii.corners).toEqual([radii.card, radii.card, radii.card, radii.card]);
      const size = (l: Locator) => l.evaluate((el) => getComputedStyle(el).fontSize);
      expect(await size(win.getByRole('heading'))).toBe(
        await size(win.getByRole('textbox', { name: 'Objet' })),
      );

      // The window's controls: side by side, in a header no taller than the mockup's.
      const header = win.locator('header');
      expect((await box(header)).height).toBeLessThanOrEqual(44);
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
      await page.keyboard.press('Escape');

      // « … » of the foot: encrypting first, then the templates, the priority and the receipt.
      await footer.getByRole('button', { name: 'Options du message' }).click();
      const options = page.getByRole('dialog', { name: 'Options du message' });
      await expect(options.getByRole('button', { name: 'Chiffrer avec PGP' })).toBeVisible();
      await shot(page, `foot-options-${theme}`);
      await page.keyboard.press('Escape');

      // « Aa » hides the bar, and the choice stays after a reload.
      await footer.getByRole('button', { name: 'Barre de mise en forme' }).click();
      await expect(bar).toHaveCount(0);
      await shot(page, `bar-hidden-${theme}`);
      await page.reload();
      await page.getByRole('button', { name: 'Écrire' }).click();
      const again = windows(page).last();
      await expect(fromPicker(again)).toBeVisible();
      await expect(again.getByRole('toolbar', { name: 'Mise en forme' })).toHaveCount(0);
      await expect(again.getByRole('button', { name: 'Barre de mise en forme' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    });

    test(`two messages side by side at the bottom right ${theme}`, async ({ page }) => {
      await open(page, '/mail', theme);
      const first = windows(page).first();
      await first.getByRole('textbox', { name: 'Objet' }).fill('Devis');
      await page.getByRole('button', { name: 'Écrire' }).click();
      await expect(windows(page)).toHaveCount(2);
      const second = windows(page).nth(1);
      await expect(fromPicker(second)).toBeVisible();
      await second.getByRole('textbox', { name: 'Objet' }).fill('Facture');
      // Both open, whole on the screen, side by side on one bottom line, the new one nearest the corner.
      await expect(first).toHaveAttribute('data-minimized', 'false');
      await expect(second).toHaveAttribute('data-minimized', 'false');
      const view = page.viewportSize() ?? { width: 1440, height: 900 };
      const [a, b] = [await box(first), await box(second)];
      expect(a.x + a.width).toBeLessThanOrEqual(b.x);
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(view.width);
      expect(Math.round(a.y + a.height)).toBe(Math.round(b.y + b.height));
      expect(a.y + a.height).toBeLessThan(view.height);
      for (const w of [first, second]) {
        await expect(w.getByRole('button', { name: 'Envoyer', exact: true })).toBeInViewport({ ratio: 1 });
      }
      await shot(page, `side-by-side-${theme}`);
      expect(await violations(page)).toEqual([]);
    });
  });
}

test.describe('several messages without room for both', () => {
  test.use({ viewport: { width: 1100, height: 800 } });

  test('the older folds to its bar, and a press on the bar opens it again', async ({ page }) => {
    await open(page);
    const first = windows(page).first();
    await first.getByRole('textbox', { name: 'Objet' }).fill('Devis');
    await page.getByRole('button', { name: 'Écrire' }).click();
    await expect(windows(page)).toHaveCount(2);
    const second = windows(page).nth(1);
    await expect(fromPicker(second)).toBeVisible();
    await expect(first).toHaveAttribute('data-minimized', 'true');
    await expect(second).toHaveAttribute('data-minimized', 'false');
    await expect(first.getByRole('heading')).toHaveText('Devis');
    // The bar sits left of the open window, on its bottom line, neither over the other.
    const [bar, open2] = [await box(first), await box(second)];
    expect(bar.x + bar.width).toBeLessThanOrEqual(open2.x);
    expect(Math.round(bar.y + bar.height)).toBe(Math.round(open2.y + open2.height));
    await shot(page, 'folded-for-room');

    await first.getByRole('heading').click();
    await expect(first).toHaveAttribute('data-minimized', 'false');
    await expect(second).toHaveAttribute('data-minimized', 'true');
    await expect(first.getByRole('textbox', { name: 'Objet' })).toHaveValue('Devis');
  });
});

test.describe('a narrow window', () => {
  test('folds into « … » what does not fit in the bar, and cuts nothing of the bar or the foot', async ({
    page,
  }) => {
    const win = await open(page);
    // To its narrowest, by its left edge.
    const w = await box(win.locator('[data-edge="w"]'));
    await page.mouse.move(w.x + 2, w.y + 40);
    await page.mouse.down();
    await page.mouse.move(w.x + 1200, w.y + 40, { steps: 5 });
    await page.mouse.up();
    const winBox = await box(win);
    expect(Math.round(winBox.width)).toBe(420);

    const bar = win.getByRole('toolbar', { name: 'Mise en forme' });
    const pill = await box(bar.locator(':scope > div').first());
    expect(pill.x + pill.width).toBeLessThanOrEqual(winBox.x + winBox.width);
    // Every button of the bar is whole inside the pill.
    const shown = await bar.getByRole('button').evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return { name: e.getAttribute('aria-label'), left: r.left, right: r.right };
      }),
    );
    for (const b of shown) {
      expect(b.left, `${b.name}`).toBeGreaterThanOrEqual(pill.x);
      expect(b.right, `${b.name}`).toBeLessThanOrEqual(pill.x + pill.width);
    }
    // Bold stays; the lists and the alignment are in « … ».
    await expect(bar.getByRole('button', { name: 'Gras' })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Alignement' })).toHaveCount(0);
    await bar.getByRole('button', { name: 'Plus de mise en forme' }).click();
    const more = page.getByRole('menu', { name: 'Plus de mise en forme' });
    await expect(more.getByRole('menuitem', { name: /^Liste à puces/ })).toBeVisible();
    await expect(more.getByRole('menuitem', { name: /^Alignement/ })).toBeVisible();
    await shot(page, 'narrow-more');
    await page.keyboard.press('Escape');

    // The foot holds on one line, Envoyer whole at the right.
    const footer = win.locator('footer');
    for (const b of await footer.getByRole('button').all()) {
      const r = await box(b);
      expect(r.x).toBeGreaterThanOrEqual(winBox.x);
      expect(r.x + r.width).toBeLessThanOrEqual(winBox.x + winBox.width);
    }
    await shot(page, 'narrow');
  });
});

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
    // The free corner, top left: it draws nothing, the cursor says it resizes.
    const grip = win.locator('[data-edge="nw"]');
    expect(await grip.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe('none');
    expect(await grip.evaluate((el) => getComputedStyle(el).cursor)).toBe('nwse-resize');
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
