// The reading header: the addresses of the sender and the recipients select and copy, and a click on one offers
// « Copier l'adresse » and « Écrire à… »; the files of the mail show as a line of pastilles under the header, so
// a long mail does not hide them at its foot.
import { createRequire } from 'node:module';
import { expect, type Locator, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);

async function openMail(page: Page) {
  await page.goto('/mail');
  await page
    .getByRole('link', { name: /shadow run G3/ })
    .first()
    .click();
  const pane = page.getByRole('region', { name: 'Lecture' });
  await expect(page.frameLocator('iframe[title="Contenu du mail"]').getByText('Salut,')).toBeVisible();
  return pane;
}

async function axeBothThemes(page: Page, scope: Locator) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, theme);
    await page.waitForTimeout(150);
    const found = await scope.evaluate(async (el) => {
      const axe = (window as unknown as { axe: { run: (c: object) => Promise<{ violations: unknown[] }> } })
        .axe;
      const r = await axe.run({ include: [el] });
      return (r.violations as { id: string; nodes: { target: string[] }[] }[]).flatMap((v) =>
        v.nodes.map((n) => `${v.id} ${n.target.join(' ')}`),
      );
    });
    expect(found, theme).toEqual([]);
  }
}

test('the files show under the header, above the body, and a pastille opens the viewer', async ({ page }) => {
  const pane = await openMail(page);
  const strip = pane.locator('[data-attachment-strip]');
  await expect(strip).toBeVisible();
  await expect(strip.getByText('3 pièces jointes')).toBeVisible();
  await expect(strip.getByRole('link', { name: 'Tout télécharger' })).toHaveAttribute(
    'href',
    /\/attachments\.zip$/,
  );
  const frame = await pane.locator('iframe[title="Contenu du mail"]').boundingBox();
  const box = await strip.boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual((frame?.y ?? 0) + 1);
  await strip.getByRole('button', { name: /capture\.png/ }).click();
  await expect(page.getByRole('dialog', { name: 'capture.png' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'capture.png' })).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('header-strip.png') });
  await pane
    .locator('article')
    .first()
    .screenshot({ path: test.info().outputPath('header-strip-article.png') });
});

test('the header text selects, and a click on an address offers to copy it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const pane = await openMail(page);
  const sender = pane.locator('[data-sender-name]').first();
  await expect(sender).toHaveCSS('user-select', 'text');
  const recipient = pane.locator('[data-recipient]').first();
  await expect(recipient).toHaveCSS('user-select', 'text');
  expect(await recipient.getAttribute('title')).toMatch(/^\S+@\S+$/);
  await recipient.click();
  await expect(page.getByRole('menuitem', { name: 'Écrire à…' })).toBeVisible();
  await axeBothThemes(page, page.getByRole('menu'));
  await page.getByRole('menuitem', { name: "Copier l'adresse" }).click();
  await expect(page.getByText('Adresse copiée')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^\S+@\S+$/);
});

test('the menu works from the keyboard', async ({ page }) => {
  const pane = await openMail(page);
  const sender = pane.locator('[data-sender-name]').first();
  await sender.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: "Copier l'adresse" })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sender).toBeFocused();
});

test('axe finds nothing on the header and the files line, dark and light', async ({ page }) => {
  const pane = await openMail(page);
  await axeBothThemes(page, pane.locator('[data-attachment-strip]'));
  await axeBothThemes(page, pane.locator('article').first());
});
