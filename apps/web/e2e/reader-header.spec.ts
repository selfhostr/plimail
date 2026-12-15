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

test('the files sit above the body of their own mail, and nowhere else', async ({ page }) => {
  const pane = await openMail(page);
  await expect(pane.locator('[data-attachment-strip]')).toHaveCount(0);
  const block = pane.getByRole('region', { name: '3 pièces jointes' });
  await expect(block).toHaveCount(1);
  const frame = await pane.locator('iframe[title="Contenu du mail"]').first().boundingBox();
  const box = await block.boundingBox();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual((frame?.y ?? 0) + 1);
  await block.getByRole('button', { name: /^Aperçu de capture\.png/ }).click();
  await expect(page.getByRole('dialog', { name: 'capture.png' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'capture.png' })).toBeHidden();
});

test('in a thread, an opened mail shows its own files above its own body; a folded one only a paperclip', async ({
  page,
}) => {
  const pane = await openMail(page);
  const others = pane.getByRole('region', { name: '2 mails plus anciens de la conversation' });
  // Folded: the paperclip, no block.
  const folded = others.getByRole('button', { name: /Voici la PR du shadow run pour G3/ });
  await expect(folded.getByRole('img', { name: 'Pièces jointes' })).toBeVisible();
  await expect(others.getByRole('region', { name: '1 pièce jointe' })).toHaveCount(0);
  await folded.click();
  const mine = others.getByRole('region', { name: '1 pièce jointe' });
  await expect(mine).toBeVisible();
  await expect(mine.getByText('notes-pr.txt').first()).toBeVisible();
  // Above the body of the opened mail, not after the whole thread.
  const open = others.locator('[class*="card"]').first();
  const body = await open.locator('iframe').first().boundingBox();
  const files = await mine.boundingBox();
  expect((files?.y ?? 0) + (files?.height ?? 0)).toBeLessThanOrEqual((body?.y ?? 0) + 1);
  // The first mail keeps its own three files, above the other mails of the thread.
  const first = await pane.getByRole('region', { name: '3 pièces jointes' }).boundingBox();
  expect(first?.y ?? 0).toBeLessThan((await others.boundingBox())?.y ?? 0);
  await page.screenshot({ path: test.info().outputPath('thread-attachments.png') });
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

test('axe finds nothing on the header, dark and light', async ({ page }) => {
  const pane = await openMail(page);
  await axeBothThemes(page, pane.locator('article').first());
});
