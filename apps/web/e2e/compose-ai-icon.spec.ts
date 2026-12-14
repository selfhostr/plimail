// The AI button of Écrire is an icon like the others of the foot: same size, same style, no label, no pill.
import { expect, test } from '@playwright/test';

test('the AI button is an icon the size of its siblings, named « Assistant IA »', async ({ page }) => {
  await page.goto('/mail');
  await page.getByRole('button', { name: 'Écrire', exact: true }).click();
  const win = page.getByRole('dialog', { name: "Fenêtre d'écriture" });
  const footer = win.locator('footer');
  const ai = footer.getByRole('button', { name: 'Assistant IA' });
  const emoji = footer.getByRole('button', { name: 'Emoji' });
  const attach = footer.getByRole('button', { name: 'Joindre un fichier' });
  await expect(ai).toBeVisible();
  await expect(ai).toHaveText('');
  const look = (l: typeof ai) =>
    l.evaluate((el) => {
      const c = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const svg = el.querySelector('svg')?.getBoundingClientRect();
      return {
        w: r.width,
        h: r.height,
        icon: [svg?.width, svg?.height],
        radius: c.borderTopLeftRadius,
        border: c.borderTopWidth,
        bg: c.backgroundColor,
        color: c.color,
      };
    });
  const a = await look(ai);
  expect(a).toEqual(await look(emoji));
  expect(a).toEqual(await look(attach));
  expect(a.border).toBe('0px');
  expect(a.bg).toBe('rgba(0, 0, 0, 0)');
  // the tooltip says what it is
  await ai.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Assistant IA');
});
