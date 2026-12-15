// « Écrire » in the left column: one primary button and, right of it, one direct icon button that opens the
// message in a window of its own; no menu, no chevron.
import { expect, test } from '@playwright/test';

test('the icon beside Écrire opens the compose page directly', async ({ page, context }) => {
  await page.goto('/mail');
  const write = page.getByRole('button', { name: 'Écrire', exact: true });
  const pop = page.getByRole('button', { name: 'Ouvrir dans une nouvelle fenêtre' });
  await expect(pop).toBeVisible();
  await expect(page.getByRole('button', { name: 'Options du nouveau message' })).toHaveCount(0);
  // it sits on the right of Écrire, on the same line, as the dropdown arrow did
  const a = await write.boundingBox();
  const b = await pop.boundingBox();
  expect(b && a && b.x >= a.x + a.width - 1).toBe(true);
  expect(Math.abs((b?.y ?? 0) + (b?.height ?? 0) / 2 - ((a?.y ?? 0) + (a?.height ?? 0) / 2))).toBeLessThan(2);
  const [popup] = await Promise.all([context.waitForEvent('page'), pop.click()]);
  await expect(page.getByRole('menu')).toHaveCount(0);
  expect(new URL(popup.url()).pathname).toBe('/compose');
  expect(new URL(popup.url()).searchParams.has('new')).toBe(true);
  // the floating window did not open in the page
  await expect(page.getByRole('dialog', { name: "Fenêtre d'écriture" })).toHaveCount(0);
});
