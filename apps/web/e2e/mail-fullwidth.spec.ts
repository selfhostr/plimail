// The mail screen uses the whole width: the list resizes by a handle, the body frame fills the reading pane.
import { createRequire } from 'node:module';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const NOW = new Date('2026-11-30T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';

async function open(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail?m=${THREAD}`);
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await list.getByRole('button', { name: 'Afficher les mails du fil' }).click();
  const body = page.frameLocator('iframe[title="Contenu du mail"]');
  await expect(body.getByText('On peut le lancer ce soir si tu valides de ton côté.')).toBeVisible();
  return list;
}

type Axe = { run: (c: Document, o: object) => Promise<{ violations: unknown[] }> };

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const { run } = (window as unknown as { axe: Axe }).axe;
    return (await run(document, { iframes: false })).violations;
  });
}

for (const width of [1280, 2560]) {
  test(`the body fills the reading pane and the list resizes at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const list = await open(page);
    const frame = page.locator('iframe[title="Contenu du mail"]');
    const pane = frame.locator('xpath=ancestor::article[1]');
    const widthOf = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())?.width ?? 0;

    // No centered column: the frame takes the article's width, less only its side padding.
    const frameWidth = await widthOf(frame);
    expect(frameWidth).toBeGreaterThan(0);
    const paneWidth = await widthOf(pane);
    expect(paneWidth - frameWidth).toBeLessThanOrEqual(100);

    const handle = page.getByRole('separator', { name: 'Largeur de la liste des mails' });
    await expect.poll(async () => Math.round(await widthOf(list))).toBe(400);
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    await expect(handle).toHaveAttribute('aria-valuenow', '416');
    await expect.poll(async () => Math.round(await widthOf(list))).toBe(416);
    await expect.poll(() => widthOf(frame)).toBeLessThan(frameWidth);

    // Drag it: the list follows the pointer, and the body takes what is left.
    const box = await handle.boundingBox();
    if (!box) throw new Error('no handle');
    await page.mouse.move(box.x, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 200, { steps: 5 });
    await page.mouse.up();
    await expect.poll(async () => Math.round(await widthOf(list))).toBe(536);

    // Remembered by this browser.
    await page.reload();
    await expect(page.getByRole('separator')).toHaveAttribute('aria-valuenow', '536');
    // And never past the bounds.
    await page.getByRole('separator').focus();
    await page.keyboard.press('End');
    await expect(page.getByRole('separator')).toHaveAttribute('aria-valuenow', '720');
    expect(await axe(page)).toEqual([]);
  });
}
