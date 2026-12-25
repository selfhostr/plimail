// The rows of the calendars above the hours, and the same event of several calendars shown as one in the month.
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

test('each calendar has its own row above the hours, and the hours keep their height', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/calendar?week=2026-12-21');
  const zone = page.locator('[data-all-day]');
  await expect(zone.getByRole('group')).toHaveCount(4);
  await expect(zone.getByRole('button', { name: /^vacances/i })).toHaveCount(3);
  const rows = await zone
    .getByRole('button')
    .evaluateAll((all) => all.map((e) => e.getBoundingClientRect().y));
  expect(new Set(rows).size).toBeGreaterThanOrEqual(4);
  expect((await box(page, '[data-print-body]')).height).toBe(1512);
  expect((await box(page, '[data-all-day]')).height).toBeLessThanOrEqual(300);
  await page.goto('/calendar?week=2026-12-07');
  await expect(page.getByRole('button', { name: /Dentiste/ })).toBeVisible();
  expect((await box(page, '[data-empty]')).height).toBe(8);
});

test('a timed card drags to another hour and day', async ({ page }) => {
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
  await page.goto('/calendar?week=2026-12-21');
  const card = await page.getByRole('button', { name: /Marché de Noël/ }).boundingBox();
  const day = await page.locator('[data-day="2026-12-23"]').boundingBox();
  if (!card || !day) throw new Error('not laid out');
  await page.mouse.move(card.x + 20, card.y + 20);
  await page.mouse.down();
  await page.mouse.move(card.x + 20 + day.width, card.y + 20 + 63, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => sent.length).toBe(1);
  expect(JSON.parse(sent[0] ?? '{}')).toMatchObject({ start: '2026-12-24T12:00:00.000Z' });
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
    for (const view of ['', '&view=month', '&view=list']) {
      await page.goto(`/calendar?week=2026-12-23${view}`);
      await expect(page.getByRole('button', { name: /^Vacances/ }).first()).toBeVisible();
      const spill = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(spill).toBeLessThanOrEqual(0);
    }
  }
});
