// The AI assistant: its menu against `aiOpen` of docs/design/Main.dc.html (`showAi: true`), the answers
// streamed by the MSW fixture, and axe with the menu and the panels open.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { PNG } from 'pngjs';
import { renderMockup } from './dc-render.ts';
import { compare, outDir } from './visual.ts';

const require = createRequire(import.meta.url);
const NOW = new Date('2026-11-30T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';
// The menu keeps the mockup's items, order and look. What differs (10.4 % measured, text over text): the width
// (300 px against 314), a few px of padding, and the words « Dans la langue de votre choix » where the mockup
// says « ton choix » (retour 44, vouvoiement).
const MAX_MENU_DIFF = Number(process.env.AI_MAX_DIFF_RATIO ?? 0.12);
/**
 * The menu as the mockup renders it at 1440 px: 314 px wide from x 1002 (124 from the right), 52 px from the top, down to its
 * last item (padding 6, field 38 + 4, five items of 54 with 2 between). The line on who gets the text is below.
 */
const MENU = { x: 1002, y: 52, width: 314, height: 6 + 42 + 5 * 54 + 4 * 2 };

async function openMockupWithAi(page: Page) {
  const fontDir = join(require.resolve('@fontsource-variable/inter/wght.css'), '..');
  const source = readFileSync(new URL('../../../docs/design/Main.dc.html', import.meta.url), 'utf8').replace(
    '"showAi":{"editor":"boolean","default":false}',
    '"showAi":{"editor":"boolean","default":true}',
  );
  const css = readFileSync(join(fontDir, 'wght.css'), 'utf8')
    .replaceAll("'Inter Variable'", "'Inter'")
    .replaceAll('url(./files/', 'url(http://mockup.local/fonts/');
  await page.route('https://fonts.googleapis.com/**', (r) =>
    r.fulfill({ contentType: 'text/css', body: css }),
  );
  await page.route('http://mockup.local/fonts/*', (r) =>
    r.fulfill({
      contentType: 'font/woff2',
      body: readFileSync(join(fontDir, 'files', new URL(r.request().url()).pathname.split('/').at(-1) ?? '')),
    }),
  );
  await page.route('http://mockup.local/', (r) =>
    r.fulfill({ contentType: 'text/html', body: renderMockup(source) }),
  );
  await page.goto('http://mockup.local/');
  await page.evaluate(() => document.fonts.ready);
}

async function openThread(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail?m=${THREAD}`);
  const body = page.frameLocator('iframe[title="Contenu du mail"]');
  await expect(body.getByText('On peut le lancer ce soir si tu valides de ton côté.')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function openMenu(page: Page) {
  await page.getByRole('button', { name: 'Assistant IA' }).click();
  const dialog = page.getByRole('dialog', { name: 'Assistant IA' });
  await expect(dialog.getByRole('menuitem')).toHaveCount(5);
  // Retour 70: no line under the menu on where the text goes.
  await expect(dialog.getByText(/Le texte part chez/)).toHaveCount(0);
  return dialog;
}

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe.run;
    return (await run(document)).violations;
  });
}

function crop(png: Buffer, r: typeof MENU): Buffer {
  const src = PNG.sync.read(png);
  const out = new PNG({ width: r.width, height: r.height });
  PNG.bitblt(src, out, r.x, r.y, r.width, r.height, 0, 0);
  return PNG.sync.write(out);
}

test('the menu matches aiOpen of the Main mockup', async ({ page }) => {
  await openMockupWithAi(page);
  const mockup = await page.screenshot();

  await openThread(page);
  const dialog = await openMenu(page);
  // The mockup's field shows its placeholder: no caret, no focus ring. Focus stays in the dialog.
  await dialog.evaluate((el) => (el as HTMLElement).focus());
  await page.mouse.move(1400, 880);
  const app = await page.screenshot();

  const box = await dialog.boundingBox();
  console.log(`menu box: ${JSON.stringify(box)}`);
  // The menu now opens from the actions in the mail's own header (retour 7), not from the mockup's bar above the
  // mail: it lands lower and a little narrower, so it is cropped where it is, not at the mockup's coordinates.
  if (!box) throw new Error('the AI menu has no box');
  const at = { ...MENU, x: Math.round(box.x), y: Math.round(box.y) };
  const { ratio } = compare('ai-menu', crop(mockup, MENU), crop(app, at));
  compare('ai-screen', mockup, app);
  expect(ratio).toBeLessThanOrEqual(MAX_MENU_DIFF);
});

test('a summary streams in under the header, as text', async ({ page }) => {
  await openThread(page);
  await (await openMenu(page)).getByRole('menuitem', { name: /Résumer/ }).click();
  const panel = page.getByRole('region', { name: 'Résumé' });
  await expect(panel).toHaveAttribute('aria-busy', 'true');
  await expect(panel.getByText(/Il propose de lancer le shadow run ce soir/)).toBeVisible();
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  await page.mouse.move(1400, 880);
  await page.screenshot({ path: join(outDir, 'ai-summary.png') });
});

test('extracted tasks and the proposed event wait for a confirmation', async ({ page }) => {
  await openThread(page);
  await (await openMenu(page)).getByRole('menuitem', { name: /Extraire les tâches/ }).click();
  const tasks = page.getByRole('region', { name: 'Tâches proposées' });
  await expect(tasks.getByRole('checkbox')).toHaveCount(3);
  await page.mouse.move(1400, 880);
  await page.screenshot({ path: join(outDir, 'ai-tasks.png') });

  await (await openMenu(page)).getByRole('menuitem', { name: /Ajouter à l’agenda/ }).click();
  const event = page.getByRole('region', { name: 'Événement proposé' });
  await expect(event.getByRole('textbox', { name: 'Titre' })).toHaveValue('Shadow run G3');
  await page.mouse.move(1400, 880);
  await page.screenshot({ path: join(outDir, 'ai-event.png') });
});

for (const theme of ['dark', 'light'] as const) {
  test(`axe finds no violation with the menu open, nor with an answer shown (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    await openThread(page);
    await openMenu(page);
    expect(await axe(page)).toEqual([]);
    await page.keyboard.press('Escape');
    await (await openMenu(page)).getByRole('menuitem', { name: /Traduire/ }).click();
    const panel = page.getByRole('region', { name: 'Traduction en anglais' });
    await expect(panel.getByText(/I reviewed the shadow run PR/)).toBeVisible();
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    expect(await axe(page)).toEqual([]);
    await (await openMenu(page)).getByRole('menuitem', { name: /Extraire les tâches/ }).click();
    await expect(page.getByRole('region', { name: 'Tâches proposées' }).getByRole('checkbox')).toHaveCount(3);
    expect(await axe(page)).toEqual([]);
  });
}

test('Réglages › Assistant IA, captured and checked by axe in both themes', async ({ page }) => {
  for (const theme of ['dark', 'light'] as const) {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    await page.goto('/settings/ai');
    await expect(page.getByRole('switch', { name: "Activer l'assistant IA" })).toBeChecked();
    await expect(page.getByText('Le texte part chez Mistral AI.')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outDir, `ai-settings-${theme}.png`) });
    expect(await axe(page)).toEqual([]);
  }
});

for (const theme of ['dark', 'light'] as const) {
  test(`Réglages: the key warning, a refused address and the administrator's switch (${theme})`, async ({
    page,
  }) => {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    await page.goto('/settings/ai');
    await expect(page.getByRole('textbox', { name: 'Modèle' })).toHaveValue('mistral-small-latest');
    await expect(page.getByText(/efface la clé enregistrée/)).toBeVisible();
    await page.getByRole('combobox', { name: 'Fournisseur' }).selectOption('openai-compatible');
    await expect(page.getByText(/La clé enregistrée a été effacée/)).toBeVisible();
    const url = page.getByRole('textbox', { name: 'Adresse du serveur' });
    await url.fill('http://192.168.1.10:11434');
    await url.blur();
    await expect(page.getByRole('alert')).toHaveText('The address must be https and on a public host');
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(outDir, `ai-settings-address-${theme}.png`) });
    expect(await axe(page)).toEqual([]);

    await page.evaluate(() => localStorage.setItem('plimail.mock.aiAdminOff', '1'));
    await page.reload();
    await expect(page.getByText("Désactivé par l'administrateur")).toBeVisible();
    await page.screenshot({ path: join(outDir, `ai-settings-admin-off-${theme}.png`) });
    expect(await axe(page)).toEqual([]);
  });

  test(`a quota counts down in the panel, a dead provider is named (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    await openThread(page);
    const dialog = await openMenu(page);
    await dialog.getByRole('textbox', { name: "Demander à l'IA" }).fill('quota');
    await page.keyboard.press('Enter');
    const panel = page.getByRole('region', { name: 'Réponse' });
    await expect(panel.getByRole('alert')).toContainText('Quota atteint. Réessayez dans 1:');
    await expect(panel.getByRole('button', { name: 'Réessayer' })).toBeDisabled();
    await page.mouse.move(1400, 880);
    await page.screenshot({ path: join(outDir, `ai-quota-${theme}.png`) });
    expect(await axe(page)).toEqual([]);

    await panel.getByRole('button', { name: 'Fermer' }).click();
    const again = await openMenu(page);
    await again.getByRole('textbox', { name: "Demander à l'IA" }).fill('panne');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'Réponse' }).getByRole('alert')).toHaveText(
      'Le fournisseur est injoignable. Réessayez dans un moment.',
    );
    await page.screenshot({ path: join(outDir, `ai-unreachable-${theme}.png`) });
    expect(await axe(page)).toEqual([]);
  });
}
