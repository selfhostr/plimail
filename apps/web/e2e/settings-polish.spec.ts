// Réglages: the left menu stays mounted from a tab to an administration page, the Security page puts the phone
// QR block first and folds keys and sessions, the security log is a page of its own, an unverified address
// offers « Vérifier », and a signature's data: logo shows in the editor. 1440×900, dark and light, axe on each.
import { createRequire } from 'node:module';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Element) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document.querySelector('[role="dialog"]') as Element)).violations;
  });
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    });

    test('the menu is not remounted going from a tab to an administration page', async ({ page }) => {
      await page.goto('/settings/general');
      const nav = page.getByRole('navigation', { name: 'Sections des réglages' });
      await expect(nav).toBeVisible();
      await nav.evaluate((el) => {
        el.setAttribute('data-probe', 'same-node');
        const col = el.parentElement as HTMLElement;
        col.setAttribute('data-probe', 'same-col');
        (window as unknown as { __navAnim: number }).__navAnim = 0;
        col.addEventListener('animationstart', () => {
          (window as unknown as { __navAnim: number }).__navAnim += 1;
        });
      });
      await nav.getByRole('group', { name: 'Administration' }).getByRole('link').first().click();
      await expect(page).toHaveURL(/\/settings\/admin\//);
      await expect(page.getByRole('navigation', { name: 'Sections des réglages' })).toHaveAttribute(
        'data-probe',
        'same-node',
      );
      await page
        .getByRole('navigation', { name: 'Sections des réglages' })
        .getByRole('link', { name: 'Sécurité' })
        .click();
      await expect(page).toHaveURL(/\/settings\/security$/);
      await expect(page.getByRole('navigation', { name: 'Sections des réglages' })).toHaveAttribute(
        'data-probe',
        'same-node',
      );
      expect(await page.evaluate(() => (window as unknown as { __navAnim: number }).__navAnim)).toBe(0);
    });

    test('Sécurité: the phone block first, keys and sessions folded, the log on its own page', async ({
      page,
    }) => {
      await page.goto('/settings/security');
      const dialog = page.getByRole('dialog', { name: 'Sécurité' });
      await expect(dialog.getByRole('heading', { level: 2 }).first()).toHaveText(
        'Connecter l’application mobile',
      );
      for (const name of ['Mes clés', 'Clés de vos correspondants', 'Sessions actives']) {
        await expect(dialog.getByRole('button', { name: new RegExp(`^Afficher : ${name}`) })).toHaveAttribute(
          'aria-expanded',
          'false',
        );
      }
      await expect(
        dialog.getByRole('button', { name: /^Afficher : Sessions actives \(\d+\)/ }),
      ).toBeVisible();
      expect(await violations(page)).toEqual([]);
      await dialog.getByRole('button', { name: /^Afficher : Sessions actives/ }).click();
      await expect(dialog.getByRole('list', { name: 'Sessions actives' })).toBeVisible();
      await expect(dialog.getByRole('list', { name: 'Journal de sécurité' })).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Ouvrir le journal de sécurité' }).click();
      await expect(page).toHaveURL(/\/settings\/security\/journal$/);
      await expect(dialog.getByRole('list', { name: 'Journal de sécurité' })).toBeVisible();
      expect(await violations(page)).toEqual([]);
      await dialog.getByRole('link', { name: 'Retour à la sécurité' }).click();
      await expect(page).toHaveURL(/\/settings\/security$/);
      await expect(dialog.getByRole('button', { name: 'Ouvrir le journal de sécurité' })).toBeVisible();
    });

    test('a signature with a data: logo shows it in the editor', async ({ page }) => {
      await page.addInitScript(() => {
        (window as unknown as { __mockSignatureImage: boolean }).__mockSignatureImage = true;
      });
      await page.goto('/settings/mail#signatures');
      await page.getByRole('button', { name: "Plus d'actions : Avec logo" }).click();
      await page.getByRole('menuitem', { name: 'Modifier' }).click();
      const editor = page.getByRole('textbox', { name: 'Contenu de la signature' });
      const img = editor.locator('img:not(.ProseMirror-separator)');
      await expect(img).toHaveCount(1);
      await expect
        .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth))
        .toBeGreaterThan(0);
      expect(await violations(page)).toEqual([]);
    });

    test('an unverified address says why and offers Vérifier', async ({ page }) => {
      await page.addInitScript(() => {
        (window as unknown as { __mockUnverified: string[] }).__mockUnverified = ['noe@gmail.test'];
      });
      await page.goto('/settings/accounts');
      const row = page.getByRole('listitem').filter({ hasText: 'noe@gmail.test' });
      await expect(row.getByText(/partage d'agendas/)).toBeVisible();
      await row.getByRole('button', { name: "Vérifier l'adresse noe@gmail.test" }).click();
      await expect(page.getByRole('dialog', { name: 'Vérifier noe@gmail.test' })).toBeVisible();
    });
  });
}
