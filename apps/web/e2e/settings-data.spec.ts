// Réglages > Données at 1440×900 in both themes with the mock server's data: screenshots for the PR and axe
// with no violation, on the page, with a file previewed, and on the deletion dialog.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'settings-data');

async function open(page: Page, theme: string) {
  await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
  await page.goto('/settings/data');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('heading', { level: 1, name: 'Sécurité et données' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('status', { name: 'Chargement…' })).toHaveCount(0);
}

async function violations(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const axe = (window as unknown as { axe: { run: (c: Document) => Promise<{ violations: unknown[] }> } })
      .axe;
    return (await axe.run(document)).violations;
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`${theme} données: screenshot, preview of a file, axe`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 1900 });
    await open(page, theme);
    await page.screenshot({ path: join(outDir, `data-${theme}.png`) });
    expect(await violations(page)).toEqual([]);

    const mbox = [1, 2, 2, 3]
      .map(
        (n) =>
          `From a@x.test Mon Dec  1 10:00:00 2026\nMessage-ID: <${n}@x>\nSubject: Mail ${n}\n\ncorps\n\n`,
      )
      .join('');
    // Importer opens a menu whose item opens the window of that import (d7605a279).
    await page.getByRole('button', { name: 'Importer', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Mails (.mbox)' }).click();
    await page
      .getByLabel('Fichier : Mails (.mbox)')
      .setInputFiles({ name: 'boite.mbox', mimeType: 'application/mbox', buffer: Buffer.from(mbox) });
    await expect(page.getByText('4 messages dans ce fichier')).toBeVisible();
    await page.screenshot({ path: join(outDir, `data-preview-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });

  test(`${theme} données: delete my account dialog`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await open(page, theme);
    await page.getByRole('button', { name: 'Supprimer', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Supprimer votre compte' })).toBeVisible();
    await page.screenshot({ path: join(outDir, `dialog-delete-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });
}
