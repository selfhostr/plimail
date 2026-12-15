// Écrire in a window of its own (/compose?new=1): the form is the whole page. Fields, body, formatting bar and foot
// take the window's width, Envoyer at the right edge; the Assistant, if opened, takes its column on the right and the
// form gives it the room.
import { expect, type Page, test } from '@playwright/test';

test.use({ viewport: { width: 1700, height: 1000 } });

async function widths(page: Page) {
  return page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('[data-compose-pane]');
    const rect = (el: Element | null | undefined) => {
      const r = el?.getBoundingClientRect();
      return r ? { x: r.x, right: r.right, width: r.width } : null;
    };
    const footer = pane?.querySelector('footer');
    return {
      view: window.innerWidth,
      pane: rect(pane),
      footer: rect(footer),
      send: rect([...(footer?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Envoyer')),
      body: rect(pane?.querySelector('[contenteditable="true"]')),
      field: rect(pane?.querySelector('input[type="text"], input:not([type])')),
    };
  });
}

test('the standalone compose page fills the window: fields, body, foot, Envoyer at the right edge', async ({
  page,
}) => {
  await page.goto('/compose?new=1');
  await expect(page.getByRole('textbox', { name: 'Corps du message' })).toBeVisible();
  const w = await widths(page);
  // Not capped at 840 px: the foot spans the window less its side padding (32 px each side).
  expect(w.footer?.width ?? 0).toBeGreaterThan(w.view - 100);
  expect(w.body?.width ?? 0).toBeGreaterThan(w.view - 100);
  expect(w.send?.right ?? 0).toBeGreaterThan(w.view - 100);
  expect(w.send?.right ?? 0).toBeLessThanOrEqual(w.view);
});

test('with the Assistant open in the standalone page, the form shrinks and the column sits at the right', async ({
  page,
}) => {
  await page.goto('/compose?new=1');
  await expect(page.getByRole('textbox', { name: 'Corps du message' })).toBeVisible();
  const before = await widths(page);
  await page.keyboard.press('Control+j');
  const dock = page.locator('#assistant-dock');
  await expect(dock).toBeVisible();
  await expect
    .poll(async () => (await widths(page)).footer?.width ?? 0)
    .toBeLessThan((before.footer?.width ?? 0) - 300);
  const box = await dock.boundingBox();
  const after = await widths(page);
  expect(Math.round((box?.x ?? 0) + (box?.width ?? 0))).toBe(after.view);
  expect(after.footer?.right ?? 0).toBeLessThanOrEqual((box?.x ?? 0) + 1);
});
