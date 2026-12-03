// Importing and exporting an agenda as .ics, a calendar file in a mail, and the event a search opens. Screenshots go
// to test-results/calendar-ics, axe runs in both themes.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'calendar-ics');
const NOW = new Date('2026-12-01T14:20:00+01:00');

const ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:one',
  'SUMMARY:Atelier maquettes',
  'DTSTART:20261215T090000Z',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:dup-two',
  'SUMMARY:Point hebdo',
  'DTSTART:20261216T080000Z',
  'RRULE:FREQ=WEEKLY',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:three',
  'SUMMARY:Retro de fin d’année',
  'DTSTART;VALUE=DATE:20261222',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

async function shot(page: Page, name: string) {
  mkdirSync(outDir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(theme, () => {
    test.beforeEach(async ({ page }) => {
      await page.clock.setFixedTime(NOW);
    });
    const open = async (page: Page, path: string) => {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      if (theme === 'light')
        await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
    };

    test('import preview and report', async ({ page }) => {
      await open(page, '/calendar?week=2026-11-30');
      await page.getByRole('button', { name: 'Nouvel agenda' }).click();
      await page.getByRole('menuitem', { name: 'Importer un fichier .ics' }).click();
      const dialog = page.getByRole('dialog', { name: 'Importer un fichier .ics' });
      await dialog.getByLabel('Fichier .ics').setInputFiles({
        name: 'agenda.ics',
        mimeType: 'text/calendar',
        buffer: Buffer.from(ICS),
      });
      await expect(dialog.getByText(/3 événements dans le fichier : 2 à importer/)).toBeVisible();
      await shot(page, `import-preview-${theme}`);
      expect(await violations(page)).toEqual([]);
      await dialog.getByRole('button', { name: 'Importer 2 événements' }).click();
      const report = page.getByRole('dialog', { name: 'Import terminé' });
      await expect(report.getByText(/2 événements importés, 1 ignoré/)).toBeVisible();
      await shot(page, `import-report-${theme}`);
      expect(await violations(page)).toEqual([]);
    });

    test('a search opens the event', async ({ page }) => {
      await open(page, '/calendar?week=2026-11-30');
      await page.getByRole('button', { name: 'Rechercher', exact: true }).click();
      await page.getByRole('searchbox').fill('dent');
      await page
        .getByRole('button', { name: /Dentiste/ })
        .first()
        .click();
      const details = page.getByRole('dialog', { name: 'Dentiste' });
      await expect(details).toBeVisible();
      await shot(page, `search-open-${theme}`);
      expect(await violations(page)).toEqual([]);
    });
  });
}
