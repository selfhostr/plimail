// Printing the agenda: ink on white paper, the week and the month readable, none of the interface. Run in the
// dark theme on screen, which is the one that would leak onto the sheet.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const outDir = join(import.meta.dirname, '..', 'test-results', 'calendar-print');
const NOW = new Date('2026-12-01T14:20:00+01:00');

async function printed(page: Page, url: string) {
  await page.clock.setFixedTime(NOW);
  await page.goto(url);
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
  });
  await page
    .getByRole('button', { name: /Dentiste/ })
    .first()
    .waitFor();
  await page.waitForLoadState('networkidle');
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
}

for (const [name, url] of [
  ['week', '/calendar?week=2026-11-30'],
  ['month', '/calendar?view=month&week=2026-12-01'],
] as const) {
  test(`the ${name} prints black on white without the interface`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await printed(page, url);
    const look = await page.evaluate(() => {
      const rgb = (el: Element, prop: 'backgroundColor' | 'color') => getComputedStyle(el)[prop];
      const ev = [...document.querySelectorAll('button')].find((b) => /Dentiste/.test(b.textContent ?? ''));
      const box = ev?.getBoundingClientRect();
      return {
        body: rgb(document.body, 'backgroundColor'),
        bodyInk: rgb(document.body, 'color'),
        eventInk: ev ? rgb(ev, 'color') : null,
        eventHeight: box?.height ?? 0,
        aside: getComputedStyle(document.querySelector('aside') as Element).display,
        buttons: [...document.querySelectorAll('[data-print-header] > *')].map(
          (e) => getComputedStyle(e).display,
        ),
      };
    });
    expect(look.body).toBe('rgb(255, 255, 255)');
    expect(look.bodyInk).toBe('rgb(0, 0, 0)');
    expect(look.eventInk).toBe('rgb(0, 0, 0)');
    expect(look.eventHeight).toBeGreaterThan(10);
    expect(look.aside).toBe('none');
    expect(look.buttons.filter((d) => d !== 'none')).toHaveLength(1); // the title alone
    await page.screenshot({ path: join(outDir, `${name}.png`), fullPage: true });
    await page.pdf({
      path: join(outDir, `${name}.pdf`),
      format: 'A4',
      landscape: true,
      margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' },
    });
  });
}
