// The files of a mail under its header (variant A of the mockup): a title line with the count, the analysis and
// « Tout télécharger », tiles of 176 px that preview on a click and offer Télécharger and Ouvrir à part on hover,
// and at the top of the mail only the paperclip with the count, which leads to them.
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

test('the files sit under the body, as tiles, and the paperclip at the top leads to them', async ({
  page,
}) => {
  const pane = await openMail(page);
  const block = pane.getByRole('region', { name: '3 pièces jointes' });
  await expect(block).toBeVisible();
  // b83133357: under the header and above the body, the files are the first thing a reader looks for.
  const frame = await pane.locator('iframe[title="Contenu du mail"]').boundingBox();
  const box = await block.boundingBox();
  expect((box?.y ?? Number.POSITIVE_INFINITY) + (box?.height ?? 0)).toBeLessThanOrEqual((frame?.y ?? 0) + 1);
  // The header itself carries only the paperclip and the count.
  const jump = pane.getByRole('link', { name: '3 pièces jointes, aller aux fichiers' });
  await expect(jump).toHaveText('3');
  const tiles = block.getByRole('listitem');
  await expect(tiles).toHaveCount(3);
  expect(Math.round((await tiles.first().boundingBox())?.width ?? 0)).toBe(176);
  await expect(block.getByRole('link', { name: 'Tout enregistrer' })).toHaveAttribute(
    'href',
    /\/attachments\.zip$/,
  );
  await jump.click();
  await expect(block).toBeFocused();
  await expect(block).toBeInViewport();
});

test('a tile previews on a click; hovering it offers Enregistrer and Ouvrir à part', async ({ page }) => {
  const pane = await openMail(page);
  const block = pane.getByRole('region', { name: '3 pièces jointes' });
  const image = block.getByRole('listitem').filter({ hasText: 'capture.png' });
  const download = image.getByRole('link', { name: 'Enregistrer capture.png' });
  // The actions fade in together: their row carries the opacity.
  const actions = download.locator('xpath=..');
  await expect(actions).toHaveCSS('opacity', '0');
  await image.hover();
  await expect(actions).toHaveCSS('opacity', '1');
  await expect(download).toHaveAttribute('download', 'capture.png');
  await expect(image.getByRole('link', { name: 'Ouvrir capture.png dans un nouvel onglet' })).toHaveAttribute(
    'target',
    '_blank',
  );
  // A text file's tile shows its type icon until its first lines arrive.
  const log = block.getByRole('listitem').filter({ hasText: 'compare.log' });
  await expect(log.locator('svg[data-file-icon][data-kind="text"]').first()).toBeVisible();
  await image.getByRole('button', { name: /^Aperçu de capture\.png/ }).click();
  await expect(page.getByRole('dialog', { name: 'capture.png' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'capture.png' })).toBeHidden();
});

test('axe finds nothing on the files, dark and light', async ({ page }) => {
  const pane = await openMail(page);
  const block = pane.getByRole('region', { name: '3 pièces jointes' });
  await block.getByRole('listitem').first().hover();
  await axeBothThemes(page, block);
});

test('a tile shows the first page of a PDF and the first lines of a document', async ({ page }) => {
  await page.goto(
    '/mail/00000000-0000-4000-8000-000000000102/Exemples?m=00000000-0000-4000-8000-000000007950',
  );
  const files = page.getByRole('list', { name: 'Pièces jointes' });
  const pdf = files
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: /^Aperçu de [^,]+\.pdf/ }) });
  await expect(pdf.locator('img').first()).toBeVisible({ timeout: 15000 });
  expect(await pdf.locator('img').first().getAttribute('src')).toMatch(/^blob:/);
  const doc = files
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: /^Aperçu de [^,]+\.docx/ }) });
  await expect(doc.locator('[data-file-kind] span span').first()).not.toBeEmpty({ timeout: 15000 });
});

test('dragging a tile out carries the file (DownloadURL), the link for the other targets', async ({
  page,
}) => {
  const pane = await openMail(page);
  const block = pane.getByRole('region', { name: '3 pièces jointes' });
  const tile = block.getByRole('listitem').filter({ hasText: 'capture.png' });
  const href = await tile.getByRole('link', { name: 'Enregistrer capture.png' }).getAttribute('href');
  const carried = await tile.evaluate((el) => {
    const dt = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    return {
      draggable: (el as HTMLElement).draggable,
      download: dt.getData('DownloadURL'),
      list: dt.getData('text/uri-list'),
      plain: dt.getData('text/plain'),
      origin: location.origin,
    };
  });
  const url = new URL(href ?? '', carried.origin).href;
  expect(carried.draggable).toBe(true);
  expect(carried.download).toBe(`image/png:capture.png:${url}`);
  expect(carried.list).toBe(url);
  expect(carried.plain).toBe(url);
  expect(url).not.toMatch(/token|[?&]t=/i);
});

test('a tile dragged onto a compose window is attached to its draft, with the drop highlight', async ({
  page,
}) => {
  const pane = await openMail(page);
  const block = pane.getByRole('region', { name: '3 pièces jointes' });
  const tile = block.getByRole('listitem').filter({ hasText: 'capture.png' });
  await page.getByRole('button', { name: 'Écrire' }).click();
  const compose = page.getByRole('region', { name: 'Nouveau message' });
  await expect(compose).toBeVisible();
  // One DataTransfer from the tile's dragstart to the compose's drop, as the browser carries it.
  const dt = await page.evaluateHandle(() => new DataTransfer());
  await tile.evaluate((el, d) => {
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: d }));
  }, dt);
  await compose.dispatchEvent('dragenter', { dataTransfer: dt });
  await compose.dispatchEvent('dragover', { dataTransfer: dt });
  await expect(compose.getByText('Déposez les fichiers pour les joindre')).toBeVisible();
  await compose.dispatchEvent('drop', { dataTransfer: dt });
  const files = compose.getByRole('list', { name: 'Pièces jointes' });
  await expect(files.getByText('capture.png')).toBeVisible();
});
