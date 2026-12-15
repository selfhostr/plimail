// Events carry no darker bar on their left, in the week, the day, the agenda, the month and the sidebar's list;
// the calendar's colour picker takes a colour of its own beside the presets.
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-12-01T14:20:00+01:00');

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(NOW);
});

async function leftBorder(page: Page, name: RegExp) {
  return page
    .getByRole('button', { name })
    .first()
    .evaluate((el) => {
      const c = getComputedStyle(el);
      return {
        left: c.borderLeftWidth,
        top: c.borderTopWidth,
        leftColor: c.borderLeftColor,
        topColor: c.borderTopColor,
        background: c.backgroundColor,
      };
    });
}

for (const view of ['', '&view=day']) {
  test(`a timed event has the same border on every side (${view || 'week'})`, async ({ page }) => {
    await page.goto(`/calendar?week=2026-12-01${view}`);
    const b = await leftBorder(page, /Déjeuner Sophie/);
    expect(b.left).toBe(b.top);
    expect(b.leftColor).toBe(b.topColor);
    expect(b.background).not.toBe('rgba(0, 0, 0, 0)');
  });
}

test('the sidebar list has no bar, a dot at most', async ({ page }) => {
  await page.goto('/calendar?week=2026-11-30');
  await expect(page.getByRole('button', { name: /Déjeuner Sophie/ })).toBeVisible();
  const bars = await page.evaluate(
    () =>
      [...document.querySelectorAll<HTMLElement>('[class*="_bar_"]')].filter(
        (el) => el.getBoundingClientRect().width === 3,
      ).length,
  );
  expect(bars).toBe(0);
});

test('the colour picker offers the presets and a colour of its own', async ({ page }) => {
  await page.goto('/calendar?week=2026-11-30');
  await page.getByRole('button', { name: /Options de l'agenda Perso/ }).click();
  await page.getByRole('menuitem', { name: 'Couleur' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('radio')).toHaveCount(8);
  const picker = dialog.getByLabel('Autre couleur');
  await expect(picker).toHaveAttribute('type', 'color');
  await picker.fill('#123456');
  await expect(dialog.locator('[data-custom]')).toHaveCSS('background-color', 'rgb(18, 52, 86)');
  // the check on a dark colour is light
  await expect(dialog.locator('[data-custom] span')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await dialog.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(dialog).toHaveCount(0);
});
