// The administration at 1440×900 in both themes, on the mock server: its pages in the settings, a
// screenshot of each and of the dialogs that matter (delete with the typed name, the invite link), and axe with
// no violation. There is no mockup for it: it reuses the language of Reglages.dc.html through the settings kit.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { settingsPage } from './settingsPage.ts';

const require = createRequire(import.meta.url);
const outDir = join(import.meta.dirname, '..', 'test-results', 'admin');
const NOW = new Date('2026-12-01T09:00:00+01:00');

const sections = [
  ['users', 'Utilisateurs'],
  ['signup', 'Inscriptions'],
  ['chat', 'Organisations'],
  ['services', 'Services et clés'],
  ['email', 'Mails automatiques'],
  ['bots', 'Bots'],
  ['health', 'État du serveur'],
  ['backup', 'Sauvegarde'],
  ['audit', 'Journal d’activité'],
] as const;

const themes = ['dark', 'light'] as const;

/**
 * Opens a section. The light theme is picked in Réglages as a user does (the server's preference wins over
 * the cached one, and the mock server keeps it only while the page lives), then the app moves without reload.
 */
async function open(page: Page, section: string, title: string, theme: string) {
  await page.clock.setFixedTime(NOW);
  if (section === 'bots') await page.addInitScript(() => localStorage.setItem('plimail.mock.bots', '1'));
  if (theme === 'light') {
    await page.goto('/settings/general');
    await page.getByText('Clair', { exact: true }).click();
    await adminNav(page).getByRole('link', { name: title }).click();
  } else {
    await page.goto(`/settings/admin/${section}`);
  }
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('status', { name: 'Chargement…' })).toHaveCount(0);
}

function adminNav(page: Page) {
  return page
    .getByRole('navigation', { name: 'Sections des réglages' })
    .getByRole('group', { name: 'Administration' });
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
    test(`${theme} admin ${section}: screenshot, axe`, async ({ page }) => {
      mkdirSync(outDir, { recursive: true });
      await open(page, section, title, theme);
      await page.screenshot({ path: join(outDir, `${section}-${theme}.png`) });
      expect(await violations(page)).toEqual([]);
    });
  }

  test(`${theme} admin dialogs: delete with the typed name, invite link, row menu`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await open(page, 'users', 'Utilisateurs', theme);
    await page.getByRole('button', { name: 'Actions pour claire' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.screenshot({ path: join(outDir, `menu-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
    await page.getByRole('menuitem', { name: /^Supprimer/ }).click();
    const d = page.getByRole('alertdialog', { name: 'Supprimer claire ?' });
    await expect(d).toBeVisible();
    await expect(d.getByRole('button', { name: 'Supprimer définitivement' })).toBeDisabled();
    await d.getByLabel('Tapez « claire » pour confirmer').fill('claire');
    await expect(d.getByRole('button', { name: 'Supprimer définitivement' })).toBeEnabled();
    await page.screenshot({ path: join(outDir, `dialog-delete-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Inviter', exact: true }).click();
    const inv = page.getByRole('dialog', { name: 'Inviter quelqu’un' });
    await inv.getByLabel('Adresse e-mail').fill('nina@example.org');
    await inv.getByRole('combobox', { name: 'Expiration' }).selectOption('30');
    await inv.getByRole('button', { name: "Créer l'invitation" }).click();
    await expect(page.getByRole('dialog', { name: 'Invitation créée' })).toBeVisible();
    await page.screenshot({ path: join(outDir, `dialog-invite-${theme}.png`) });
    expect(await violations(page)).toEqual([]);
  });

  test(`${theme} admin: a group of Réglages, and the old address leads to it`, async ({ page }) => {
    mkdirSync(outDir, { recursive: true });
    await open(page, 'users', 'Utilisateurs', theme);
    await expect(settingsPage(page, 'Utilisateurs')).toBeVisible();
    await expect(adminNav(page).getByRole('link')).toHaveCount(9);
    await page.screenshot({ path: join(outDir, `settings-group-${theme}.png`) });
    await page.goto('/admin/audit');
    await expect(page).toHaveURL(/\/settings\/admin\/audit$/);
    await expect(settingsPage(page, 'Journal d’activité')).toBeVisible();
  });

  test(`${theme} admin: a user who is not an admin sees no group and no page`, async ({ page }) => {
    await page.addInitScript(() => {
      const page = globalThis as { __mockNotAdmin?: boolean; __mockNoChat?: boolean };
      page.__mockNotAdmin = true;
      // Outside the chat too: its admins keep the page of their bots, which shows as soon as the chat has answered.
      page.__mockNoChat = true;
    });
    await page.goto('/settings/general');
    await expect(page.getByRole('heading', { level: 1, name: 'Général' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Sections des réglages' })).toBeVisible();
    await expect(adminNav(page)).toHaveCount(0);
    await page.goto('/settings/admin/users');
    await expect(page.getByRole('heading', { level: 2, name: 'Accès réservé' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Utilisateurs' })).toHaveCount(0);
  });

  test(`${theme} admin audit: the log of the days asked for, as a file`, async ({ page }) => {
    await open(page, 'audit', 'Journal d’activité', theme);
    await page.getByText('Actions admin', { exact: true }).click();
    await expect(page.getByRole('list', { name: 'Événements' }).getByRole('listitem').first()).toBeVisible();
    await page.getByRole('button', { name: 'Télécharger' }).click();
    const file = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: 'CSV (tableur)' }).click();
    expect((await file).suggestedFilename()).toMatch(/^plimail-audit-.*\.csv$/);
  });
}

for (const [width, name] of [
  [760, 'narrow window'],
  [390, 'phone'],
] as const) {
  test(`admin on a ${name}: nothing runs past the edge, the controls share their lines`, async ({ page }) => {
    // Every page of the administration, one after the other.
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 844 });
    for (const [section, title] of sections) {
      await open(page, section, title, 'dark');
      const { over, ends } = await page.evaluate(() => {
        const scroll = document.querySelector('[data-settings-page] [class*="scroll"]') as HTMLElement;
        // A field goes under its label and starts where it does; a switch stays at the end of its row.
        const lines = (selector: string, side: 'left' | 'right') =>
          new Set(
            [...scroll.querySelectorAll(selector)].map((el) => Math.round(el.getBoundingClientRect()[side])),
          ).size;
        return {
          over: scroll.scrollWidth - scroll.clientWidth,
          ends: Math.max(
            lines('[class*="ctl"] :is(input:not([role]), select)', 'left'),
            lines('[role="switch"]', 'right'),
          ),
        };
      });
      expect(over, `${section}: wider than its window`).toBeLessThanOrEqual(0);
      expect(ends, `${section}: controls on several lines`).toBeLessThanOrEqual(1);
    }
  });
}
