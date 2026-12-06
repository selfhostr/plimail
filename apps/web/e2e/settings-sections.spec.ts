// Every settings section at 1440×900 in both themes, with the mock server's data: a screenshot for the PR
// (there is no mockup per section; they reuse the language of Reglages.dc.html) and axe with no violation.
// A few dialogs too, since most of a section's work happens in them.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'settings');
const NOW = new Date('2026-12-01T09:00:00+01:00');

const sections = [
  ['accounts', 'Comptes et identités'],
  ['mail', 'Courrier'],
  ['calendar', 'Agenda et contacts'],
  ['security', 'Sécurité et confidentialité'],
  ['system', 'Système'],
] as const;

const themes = ['dark', 'light'] as const;

async function open(page: Page, section: string, title: string, theme: string) {
  await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
  await page.clock.setFixedTime(NOW);
  await page.goto(`/settings/${section}`);
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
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

for (const theme of themes) {
  for (const [section, title] of sections) {
    test(`${theme} ${section}: screenshot, axe`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await open(page, section, title, theme);
      await page.screenshot({ path: join(outDir, `${section}-${theme}.png`) });
      expect(await violations(page)).toEqual([]);
    });
  }

  test(`${theme} dialogs: add an account, confirm turning off two-factor`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await open(page, 'accounts', 'Comptes et identités', theme);
    await page.getByRole('button', { name: 'Ajouter un compte', exact: true }).click();
    const add = page.getByRole('dialog', { name: 'Ajouter un compte mail' });
    await expect(add).toBeVisible();
    await page.screenshot({ path: join(outDir, `dialog-add-account-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
    await page.keyboard.press('Escape');

    await open(page, 'security', 'Sécurité et confidentialité', theme);
    await page
      .getByRole('region', { name: 'Double authentification' })
      .getByRole('button', { name: 'Désactiver', exact: true })
      .click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.screenshot({ path: join(outDir, `dialog-totp-off-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });
}
