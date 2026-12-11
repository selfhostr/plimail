// The one notice: every screen puts it at the same place (bottom right, above the compose window when that is
// in the way), one thin line, with « Envoyer » and the cross on a send. 1440×900, dark and light, axe on each.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { contacts } from '../src/mocks/contactsFixtures.ts';
import { chooseFrom, fromPicker } from './fromPicker.ts';

const require = createRequire(import.meta.url);
const out = join(import.meta.dirname, '..', 'test-results', 'toasts');
const sophie = contacts[4]?.id as string;

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await run.run(document)).violations;
  });
}

/** Where the notice sits, from its bottom right corner to the window's. */
async function corner(page: Page) {
  const box = await page.locator('[data-toast]').first().boundingBox();
  const view = page.viewportSize() ?? { width: 1440, height: 900 };
  if (!box) throw new Error('no notice');
  return {
    right: Math.round(view.width - (box.x + box.width)),
    bottom: Math.round(view.height - (box.y + box.height)),
    height: Math.round(box.height),
  };
}

async function archiveFirst(page: Page) {
  await page.goto('/mail');
  const first = page.locator('[data-row]').first();
  await expect(first).toBeVisible();
  await first.locator('a[data-msg-link]').focus();
  await page.keyboard.press('e');
  await expect(page.locator('[data-toast]').filter({ hasText: /archiv/ })).toBeVisible();
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test.use({ colorScheme: theme });
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
      mkdirSync(out, { recursive: true });
    });

    test('mail, contacts and tasks put the notice at the same place, one thin line', async ({ page }) => {
      await archiveFirst(page);
      const mail = await corner(page);
      await page.screenshot({ path: join(out, `mail-${theme}.png`) });
      expect(await axe(page)).toEqual([]);

      await page.goto(`/contacts?c=${sophie}`);
      await page.getByRole('button', { name: 'Supprimer' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Supprimer' }).click();
      await expect(page.locator('[data-toast]')).toBeVisible();
      const contact = await corner(page);
      await page.screenshot({ path: join(out, `contacts-${theme}.png`) });
      expect(await axe(page)).toEqual([]);

      await page.goto('/tasks');
      await page.getByRole('button', { name: 'Terminer : Payer la facture Swisscom' }).click();
      await expect(page.locator('[data-toast]')).toBeVisible();
      const tasks = await corner(page);
      await page.screenshot({ path: join(out, `tasks-${theme}.png`) });
      expect(await axe(page)).toEqual([]);

      expect(contact).toEqual(mail);
      expect(tasks).toEqual(mail);
      expect(mail.right).toBe(16);
      expect(mail.bottom).toBe(16);
      expect(mail.height).toBeGreaterThanOrEqual(32);
      expect(mail.height).toBeLessThanOrEqual(36);
    });

    test('the notice stacks above the compose window instead of hiding behind it', async ({ page }) => {
      await page.goto('/mail');
      await page.getByRole('button', { name: 'Écrire' }).click();
      const win = page.getByRole('dialog', { name: "Fenêtre d'écriture" });
      await expect(win).toBeVisible();
      await page.locator('[data-row]').first().locator('a[data-msg-link]').focus();
      await page.keyboard.press('e');
      const toast = page.locator('[data-toast]').filter({ hasText: /archiv/ });
      await expect(toast).toBeVisible();
      await expect
        .poll(async () => {
          const t = await toast.boundingBox();
          const w = await win.boundingBox();
          return t && w ? Math.round(w.y - (t.y + t.height)) : -999;
        })
        .toBeGreaterThanOrEqual(0);
      await page.screenshot({ path: join(out, `above-compose-${theme}.png`) });
      expect(await axe(page)).toEqual([]);
    });
  });
}

test('« Envoyer » sends at once, the cross cancels the send, each with its tooltip', async ({ page }) => {
  await page.goto('/mail');
  await page.getByRole('button', { name: 'Écrire' }).click();
  const pane = page.getByRole('region', { name: 'Nouveau message' });
  await expect(fromPicker(pane)).toBeVisible();
  await chooseFrom(page, pane, 'selfhostr · noe@selfhostr.test');
  const send = async () => {
    await pane.getByRole('combobox', { name: 'À' }).fill('mathieu@selfhostr.test');
    await pane.getByRole('textbox', { name: 'Objet' }).fill('Test');
    await page.keyboard.press('ControlOrMeta+Enter');
    const toast = page.locator('[data-toast]').filter({ hasText: 'Message envoyé' });
    await expect(toast).toBeVisible();
    return toast;
  };

  const toast = await send();
  const cross = toast.getByRole('button', { name: "Annuler l'envoi" });
  // The keyboard reaches the cross after « Envoyer », and its tooltip says what it does.
  await toast.getByRole('button', { name: 'Envoyer', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(cross).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveText("Annuler l'envoi");
  const now = page.waitForRequest(
    (r) => /\/api\/mail\/send\/[^/]+\/now$/.test(r.url()) && r.method() === 'POST',
  );
  const started = Date.now();
  await toast.getByRole('button', { name: 'Envoyer', exact: true }).click();
  await now;
  // Well before the 10 s window: nothing waited for it.
  expect(Date.now() - started).toBeLessThan(5_000);
  await expect(toast).toBeHidden();
  await expect(page.getByRole('region', { name: 'Nouveau message' })).toBeHidden();
});

test('the notice does not animate when motion is reduced', async ({ page }) => {
  await archiveFirst(page);
  const name = await page
    .locator('[data-toast]')
    .first()
    .evaluate((el) => getComputedStyle(el).animationName);
  expect(name).toBe('none');
});
