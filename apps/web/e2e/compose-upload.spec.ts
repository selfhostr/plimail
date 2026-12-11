// Écrire: the ring over a file being read, the check once it is attached (gone after a second), and a file
// that could not be read, kept with « Réessayer ».
import { createRequire } from 'node:module';
import { expect, type Locator, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);

/** axe on the files of Écrire, in the dark and the light theme. */
async function axeBothThemes(page: Page, files: Locator) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  for (const scheme of ['dark', 'light'] as const) {
    // The fixtures' preference is dark; light is switched as Réglages does.
    await page.evaluate((t) => {
      document.documentElement.dataset.theme = t;
    }, scheme);
    const found = await files.evaluate(async (el) => {
      const axe = (window as unknown as { axe: { run: (c: object) => Promise<{ violations: unknown }> } })
        .axe;
      const r = await axe.run({ include: [el] });
      return (r.violations as unknown as { id: string; nodes: { target: string[] }[] }[]).flatMap((v) =>
        v.nodes.map((n) => `${v.id} ${n.target.join(' ')}`),
      );
    });
    expect(found, scheme).toEqual([]);
  }
}

async function open(page: Page) {
  await page.goto('/mail');
  await page.getByRole('button', { name: 'Écrire' }).click();
  return page.getByRole('region', { name: 'Nouveau message' });
}

test('a file read shows a check over its icon, then the icon again', async ({ page }) => {
  const pane = await open(page);
  await pane.locator('input[type="file"]').setInputFiles({
    name: 'Plan_salle.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
  });
  const files = pane.getByRole('list', { name: 'Pièces jointes' });
  await expect(files.getByRole('img', { name: 'Plan_salle.pdf est joint' })).toBeVisible();
  await expect(files.getByRole('img', { name: 'Plan_salle.pdf est joint' })).toBeHidden({ timeout: 3000 });
  await expect(files.locator('svg[data-file-icon][data-kind="pdf"]')).toBeVisible();
});

test('a ring fills while a file is read, and a failed file can be read again', async ({ page }) => {
  // The reader holds the file at 62 % until told to go on, and fails it the first time.
  await page.addInitScript(() => {
    const w = window as unknown as { __release?: () => void; __failOnce?: boolean };
    w.__failOnce = true;
    const read = FileReader.prototype.readAsDataURL;
    FileReader.prototype.readAsDataURL = function (this: FileReader, blob: Blob) {
      this.onprogress?.(
        new ProgressEvent('progress', { lengthComputable: true, loaded: 62, total: 100 }) as never,
      );
      w.__release = () => {
        if (w.__failOnce) {
          w.__failOnce = false;
          this.onerror?.(new ProgressEvent('error') as never);
        } else read.call(this, blob);
      };
    };
  });
  const pane = await open(page);
  await pane.locator('input[type="file"]').setInputFiles({
    name: 'Video_visite.mov',
    mimeType: 'video/quicktime',
    buffer: Buffer.from('mov'),
  });
  const ring = pane.getByRole('progressbar', { name: 'Video_visite.mov, 62 %' });
  await expect(ring).toBeVisible();
  await expect(ring).toHaveAttribute('aria-valuenow', '62');
  const arc = await ring.locator('circle').nth(1).getAttribute('stroke-dasharray');
  expect(Number(arc?.split(' ')[0])).toBeCloseTo(0.62 * 2 * Math.PI * 8, 1);
  await expect(ring).toBeVisible();
  await axeBothThemes(page, pane.getByRole('list', { name: 'Pièces jointes' }));
  await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
  await expect(pane.getByRole('img', { name: "Video_visite.mov n'a pas pu être lu" })).toBeVisible();
  await axeBothThemes(page, pane.getByRole('list', { name: 'Pièces jointes' }));
  await pane.getByRole('button', { name: "Réessayer d'ajouter Video_visite.mov" }).click();
  await page.evaluate(() => (window as unknown as { __release: () => void }).__release());
  await expect(pane.getByRole('img', { name: 'Video_visite.mov est joint' })).toBeVisible();
  await expect(pane.getByRole('button', { name: /^Réessayer/ })).toHaveCount(0);
});
