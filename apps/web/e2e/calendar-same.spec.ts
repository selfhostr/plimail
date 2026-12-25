// The same event in several calendars shown as one, the all-day zone that keeps its height, and the month's bars.
import { expect, type Page, test } from '@playwright/test';
import { HOLIDAYS, serveEvents } from './calendarEvents.ts';

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T09:50:00+01:00'));
  await serveEvents(page, HOLIDAYS);
});

const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`nothing at ${selector}`);
  return b;
};

test('the hours stay where they are from a week with one bar to a week with many', async ({ page }) => {
  await page.goto('/calendar?week=2026-12-21');
  await expect(page.getByRole('button', { name: /^Vacances/ })).toHaveCount(1);
  const crowded = await box(page, '[data-print-body]');
  const zone = await box(page, '[data-all-day]');
  // Two rows of 22 px, 2 px between, 4 px above and below, and the line.
  expect(zone.height).toBe(55);
  await page.goto('/calendar?week=2026-12-14');
  await expect(page.getByRole('button', { name: 'Entretien vélo' })).toBeVisible();
  const calm = await box(page, '[data-print-body]');
  expect([calm.y, calm.height]).toEqual([crowded.y, crowded.height]);
  await page.goto('/calendar?week=2026-12-07');
  await expect(page.getByRole('button', { name: /Dentiste/ })).toBeVisible();
  expect((await box(page, '[data-empty]')).height).toBe(8);
});

test('a dot joins on the day its calendar does', async ({ page }) => {
  await page.goto('/calendar?week=2026-12-21');
  const dots = page.locator('[data-merged][data-cut-end] [data-dots]');
  await expect(dots).toHaveCount(2);
  const heads = page.locator('[data-col]');
  for (const [i, head] of [
    [0, 2],
    [1, 3],
  ] as const) {
    const dot = await dots.nth(i).boundingBox();
    const day = await heads.nth(head).boundingBox();
    expect((dot?.x ?? 0) - (day?.x ?? 0)).toBeGreaterThan(0);
    expect((dot?.x ?? 0) - (day?.x ?? 0)).toBeLessThan(24);
  }
});

test('« + n » opens the rest of its day, the arrow unfolds all of it', async ({ page }) => {
  await page.goto('/calendar?week=2026-12-21');
  await page.getByRole('button', { name: '+ 1, vendredi 25 décembre 2026' }).click();
  const dialog = page.getByRole('dialog', { name: 'vendredi 25 décembre 2026' });
  await dialog.getByRole('listitem').getByRole('button').click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Modifier' })).toBeVisible();
  // Escape is heard from inside the dialog: wait for the focus to be there (without it, 2 runs out of 8 kept the dialog).
  await page.waitForFunction(() => document.activeElement?.closest('[role="dialog"]'));
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const before = await box(page, '[data-all-day]');
  await page.getByRole('button', { name: 'Journée' }).click();
  await expect(page.getByRole('button', { name: /^\+ / })).toHaveCount(0);
  expect((await box(page, '[data-all-day]')).height).toBe(before.height + 24);
});

test('the month draws what lasts across its days, cut at the end of the week', async ({ page }) => {
  await page.goto('/calendar?view=month&week=2026-12-01');
  const bars = page.getByRole('button', { name: /^Vacances/ });
  await expect(bars).toHaveCount(2);
  const weeks = page.locator('[data-week]');
  const [last, next] = [await bars.nth(0).boundingBox(), await bars.nth(1).boundingBox()];
  const row = await weeks.nth(3).boundingBox();
  if (!last || !next || !row) throw new Error('not laid out');
  // From Wednesday to the edge of the week, then from the edge of the next.
  expect(last.x).toBeCloseTo(row.x + (row.width * 2) / 7 + 4, 0);
  expect(last.x + last.width).toBeCloseTo(row.x + row.width, 0);
  expect(next.x).toBeCloseTo(row.x, 0);
  // Timed events sit under the bars of their day.
  const lunch = await page.getByRole('button', { name: /Marché de Noël/ }).boundingBox();
  expect(lunch?.y ?? 0).toBeGreaterThanOrEqual(last.y + last.height);
});

test('a bar of the month is dragged by days and weeks, and opened from the keyboard', async ({ page }) => {
  const sent: string[] = [];
  await page.exposeFunction('sawWrite', (body: string) => sent.push(body));
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = async (input, init) => {
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (method !== 'PATCH') return real(input, init);
      const body = init?.body ?? (input instanceof Request ? await input.clone().text() : '');
      await (window as unknown as { sawWrite: (b: string) => Promise<void> }).sawWrite(String(body));
      return Response.json({ ok: true });
    };
  });
  await page.goto('/calendar?view=month&week=2026-12-01');
  const bar = page.getByRole('button', { name: /^Entretien vélo/ });
  const from = await bar.boundingBox();
  const week = await page.locator('[data-week]').first().boundingBox();
  if (!from || !week) throw new Error('not laid out');
  const [x, y] = [from.x + 20, from.y + 8];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + week.width / 7, y - week.height, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => sent.length).toBe(1);
  expect(JSON.parse(sent[0] ?? '{}')).toMatchObject({ start: '2026-12-09', end: '2026-12-10' });
  await page
    .getByRole('button', { name: /^Vacances/ })
    .first()
    .focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Vacances' }).getByRole('listitem')).toHaveCount(3);
});

test('nothing spills out of the agenda at 760 px and at the width of a phone', async ({ page }) => {
  for (const width of [760, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const view of ['', '&view=day', '&view=month', '&view=list']) {
      await page.goto(`/calendar?week=2026-12-23${view}`);
      await expect(page.getByRole('button', { name: /^Vacances/ }).first()).toBeVisible();
      const spill = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(spill).toBeLessThanOrEqual(0);
    }
  }
});
