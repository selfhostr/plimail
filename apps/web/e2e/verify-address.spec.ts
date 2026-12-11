// Réglages > Comptes: an account whose address is not proved yet. « ··· » > Vérifier l'adresse opens the
// dialog over the settings window, the code is sent and typed back, and the row stops saying so. A server
// without its own email says why instead of staying silent. The kit's other dialogs (Modifier, Supprimer)
// open over the window too: they used to be drawn behind it, in the DOM and "visible" but out of sight.
import { expect, type Locator, type Page, test } from '@playwright/test';

async function openAccounts(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { __mockUnverified: string[] }).__mockUnverified = [
      'noe@gmail.test',
      'factures@perso.test',
    ];
  });
  await page.goto('/settings/accounts');
  await expect(page.getByRole('heading', { level: 1, name: 'Comptes et identités' })).toBeVisible();
}

const row = (page: Page, email: string) => page.getByRole('listitem').filter({ hasText: email });

async function openVerify(page: Page, name: string) {
  await page.getByRole('button', { name: `Plus d'actions : ${name}` }).click();
  await page.getByRole('menuitem', { name: "Vérifier l'adresse" }).click();
}

/**
 * The dialog is painted above every other layer of the page. toBeVisible() does not see a dialog drawn
 * behind another one, and hit tests go through the settings window once React Aria hides it, so this
 * compares the stacking of the page's top-level layers: z-index first, then the order in the document.
 */
async function expectOnTop(dialog: Locator) {
  await expect(dialog).toBeVisible();
  const covered = await dialog.evaluate((el) => {
    const layerOf = (node: Element) => {
      let n = node;
      while (n.parentElement && n.parentElement !== document.body) n = n.parentElement;
      return n;
    };
    const z = (n: Element) => {
      const v = Number.parseInt(getComputedStyle(n).zIndex, 10);
      return Number.isNaN(v) ? 0 : v;
    };
    const mine = layerOf(el);
    const layers = [...document.body.children];
    return layers
      .filter((other) => other !== mine && getComputedStyle(other).position === 'fixed')
      .filter((other) => {
        const r = other.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        return z(other) > z(mine) || (z(other) === z(mine) && layers.indexOf(other) > layers.indexOf(mine));
      })
      .map((other) => other.className || other.tagName);
  });
  expect(covered, 'layers painted over the dialog').toEqual([]);
}

test('verify an address from the row menu', async ({ page }) => {
  await openAccounts(page);
  const gmail = row(page, 'noe@gmail.test');
  await expect(gmail.getByText('Adresse non vérifiée')).toBeVisible();

  await openVerify(page, 'Gmail');
  const dialog = page.getByRole('dialog', { name: 'Vérifier noe@gmail.test' });
  await expectOnTop(dialog);

  await dialog.getByRole('button', { name: 'Envoyer le code' }).click();
  await expect(dialog.getByText('Un code a été envoyé à noe@gmail.test')).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Code reçu' }).fill('000000');
  await dialog.getByRole('button', { name: 'Vérifier', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText("Ce code n'est pas le bon.");
  await dialog.getByRole('textbox', { name: 'Code reçu' }).fill('424 242');
  await dialog.getByRole('button', { name: 'Vérifier', exact: true }).click();

  await expect(dialog).toBeHidden();
  await expect(gmail.getByText('Adresse non vérifiée')).toHaveCount(0);
  await expect(row(page, 'factures@perso.test').getByText('Adresse non vérifiée')).toBeVisible();
});

test('a server without its own email says so', async ({ page }) => {
  await openAccounts(page);
  await openVerify(page, 'Factures');
  const dialog = page.getByRole('dialog', { name: 'Vérifier factures@perso.test' });
  await expectOnTop(dialog);
  await dialog.getByRole('button', { name: 'Envoyer le code' }).click();
  await expect(dialog.getByRole('alert')).toHaveText(
    "L'envoi de mails du serveur n'est pas configuré. Demande à son administrateur de le faire.",
  );
});

test('Modifier and Supprimer open their dialogs over the settings window', async ({ page }) => {
  await openAccounts(page);
  await page.getByRole('button', { name: "Plus d'actions : Perso" }).click();
  await page.getByRole('menuitem', { name: 'Modifier' }).click();
  const edit = page.getByRole('dialog', { name: 'Modifier Perso' });
  await expectOnTop(edit);
  await page.keyboard.press('Escape');
  await expect(edit).toHaveCount(0);

  await page.getByRole('button', { name: "Plus d'actions : Perso" }).click();
  await page.getByRole('menuitem', { name: 'Supprimer' }).click();
  await expectOnTop(page.getByRole('alertdialog', { name: 'Supprimer le compte Perso ?' }));
});

test('an unverified row explains itself and offers Vérifier without opening the menu', async ({ page }) => {
  await openAccounts(page);
  const gmail = row(page, 'noe@gmail.test');
  await expect(gmail.getByText(/partage d'agendas avec cette adresse est désactivé/)).toBeVisible();
  await gmail.getByRole('button', { name: "Vérifier l'adresse noe@gmail.test" }).click();
  await expectOnTop(page.getByRole('dialog', { name: 'Vérifier noe@gmail.test' }));
});
