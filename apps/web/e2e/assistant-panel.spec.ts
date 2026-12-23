// The Assistant's panel in each of its contexts: what is open is named in the box of the field, what can be done with
// it is offered, and beside the details of an event the panel works without closing them.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const NOW = new Date('2026-12-01T14:20:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';
const shots = process.env.SHOTS_DIR ?? join(import.meta.dirname, '..', 'test-results', 'assistant-panel');

const dock = (page: Page) => page.getByRole('region', { name: 'Assistant' });
const card = (page: Page) => dock(page).getByRole('group', { name: 'Envoyé avec votre demande' });
const field = (page: Page) => dock(page).getByRole('textbox', { name: 'Votre demande à l’assistant' });
const railButton = (page: Page) =>
  page.getByRole('navigation', { name: 'Applications' }).getByRole('button', { name: /^Assistant/ });

async function start(page: Page, path: string, theme: 'dark' | 'light', open = true) {
  await page.clock.setFixedTime(NOW);
  if (theme === 'light') {
    // Picked in Réglages like a user does (the server's preference wins over the cached one), then moved to `path`
    // without a reload: the mock server keeps it only while the page lives.
    await page.goto('/settings/general');
    await page.getByText('Clair', { exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.waitForLoadState('networkidle');
    await page.evaluate((to) => {
      history.pushState({}, '', to);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, path);
  } else await page.goto(path);
  await page.getByRole('main').waitFor();
  await page.evaluate(() => document.fonts.ready);
  if (path.startsWith('/mail?m='))
    await expect(page.frameLocator('iframe[title="Contenu du mail"]').locator('body')).not.toBeEmpty();
  if (!open) return;
  await railButton(page).click();
  await expect(field(page)).toBeVisible();
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.mouse.move(2, 898);
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe.run;
    return (await run(document)).violations;
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`a mail in context: its card, its actions, the tasks with their button (${theme})`, async ({
    page,
  }) => {
    await start(page, `/mail?m=${THREAD}`, theme);
    await expect(card(page)).toContainText('Re: shadow run G3');
    await expect(card(page)).toContainText('avec les mails précédents');
    expect((await dock(page).boundingBox())?.width).toBe(380);
    await shot(page, `mail-${theme}`);
    expect(await axe(page)).toEqual([]);
    await dock(page).getByRole('button', { name: 'Résumer' }).click();
    await expect(dock(page).getByRole('button', { name: 'Répondre', exact: true })).toBeVisible();
    await shot(page, `answer-${theme}`);
    await dock(page).getByRole('button', { name: 'Nouvelle conversation' }).click();
    await dock(page).getByRole('button', { name: 'Trouver les tâches' }).click();
    await expect(dock(page).getByRole('button', { name: 'Créer 3 tâches' })).toBeEnabled();
    await shot(page, `tasks-${theme}`);
    expect(await axe(page)).toEqual([]);
  });

  test(`nothing open: the week read in the calendar, events cited as links (${theme})`, async ({ page }) => {
    await start(page, '/contacts', theme);
    await expect(card(page)).toHaveCount(0);
    await shot(page, `nothing-${theme}`);
    await dock(page).getByRole('button', { name: 'Que contient ma semaine ?' }).click();
    await expect(dock(page).getByRole('link', { name: /^Dentiste/ })).toBeVisible();
    await expect(dock(page)).toHaveAttribute('aria-busy', 'false');
    await shot(page, `week-${theme}`);
    expect(await axe(page)).toEqual([]);
  });

  test(`an event in context: the panel works beside its details (${theme})`, async ({ page }) => {
    await start(page, '/calendar?week=2026-11-30', theme, false);
    await page.getByRole('button', { name: /^Déjeuner Sophie/ }).click();
    const details = page.getByRole('dialog');
    await expect(details).toBeVisible();
    // The rail's button answers while the details are open, and does not close them.
    await railButton(page).click();
    await expect(field(page)).toBeFocused();
    await expect(details).toBeVisible();
    await expect(card(page)).toContainText('Mardi 1 décembre 2026, 12:00 – 13:30');
    // The details stand clear of the panel.
    await expect
      .poll(async () => {
        const d = await details.boundingBox();
        const p = await dock(page).boundingBox();
        return d && p ? d.x + d.width <= p.x + 1 : false;
      })
      .toBe(true);
    await shot(page, `event-${theme}`);
    await dock(page).getByRole('button', { name: 'Préparer ce rendez-vous' }).click();
    await expect(dock(page).getByText(/Je lis l’événement ouvert/)).toBeVisible();
    await expect(details).toBeVisible();
    await field(page).click();
    await expect(details).toBeVisible();
    await shot(page, `event-answer-${theme}`);
    // The cross takes it out of the context, the details stay.
    await card(page).getByRole('button').click();
    await expect(card(page)).toHaveCount(0);
    await expect(details).toBeVisible();
    // A press on the page closes the details, not the panel.
    await page.mouse.click(700, 20);
    await expect(details).toHaveCount(0);
    await expect(dock(page)).toBeVisible();
  });
}

test('an event cited opens its details, and the next one takes its place', async ({ page }) => {
  await start(page, '/calendar?week=2026-12-14', 'dark');
  await dock(page).getByRole('button', { name: 'Que contient ma semaine ?' }).click();
  await dock(page)
    .getByRole('link', { name: /^Dentiste/ })
    .click();
  await expect(page.getByRole('dialog')).toContainText('Dentiste');
  await expect(card(page)).toContainText('Dentiste');
  await dock(page)
    .getByRole('link', { name: /^Déjeuner Sophie/ })
    .click();
  await expect(card(page)).toContainText('Déjeuner Sophie');
  await expect(page.getByRole('dialog')).toHaveCount(1);
});

test('history, a failure, and a narrow window', async ({ page }) => {
  await start(page, `/mail?m=${THREAD}`, 'dark');
  await field(page).fill('Résume ce fil');
  await page.keyboard.press('Enter');
  await expect(dock(page)).toHaveAttribute('aria-busy', 'false');
  await field(page).fill('panne');
  await page.keyboard.press('Enter');
  await expect(dock(page).getByRole('button', { name: 'Réessayer' })).toBeVisible();
  await shot(page, 'error-dark');
  await dock(page).getByRole('button', { name: 'Conversations' }).click();
  await expect(dock(page).getByRole('listitem')).toHaveCount(1);
  await shot(page, 'history-dark');
  await dock(page).getByRole('button', { name: 'Retour' }).click();
  await page.setViewportSize({ width: 900, height: 800 });
  await shot(page, 'narrow-dark');
  const d = await dock(page).boundingBox();
  expect(d && Math.round(d.x + d.width)).toBe(900);
});

for (const theme of ['dark', 'light'] as const) {
  test(`beside a window of Écrire: the draft and the mail answered, each named (${theme})`, async ({
    page,
  }) => {
    await start(page, `/mail?m=${THREAD}`, theme, false);
    await page.getByRole('button', { name: 'Répondre', exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'Répondre', exact: true }).click();
    const reply = page.getByRole('region', { name: 'Réponse' });
    await expect(reply.getByRole('textbox', { name: 'Corps du message' })).toBeVisible();
    await railButton(page).click();
    await expect(card(page)).toHaveCount(2);
    await expect(card(page).first()).toContainText('Brouillon « Re: shadow run G3 »');
    await shot(page, `draft-${theme}`);
    await dock(page).getByRole('button', { name: 'Raccourcir' }).click();
    await expect(dock(page).getByRole('button', { name: 'Remplacer le brouillon' })).toBeVisible();
    await shot(page, `draft-answer-${theme}`);
    // The mail answered may be left out, the draft may not.
    await card(page).nth(1).getByRole('button').click();
    await expect(card(page)).toHaveCount(1);
    await expect(card(page).getByRole('button')).toHaveCount(0);
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`files: what was read of each, and joined to the mail only when asked (${theme})`, async ({
    page,
  }) => {
    await start(page, `/mail?m=${THREAD}`, theme);
    await dock(page)
      .locator('input[type=file]')
      .setInputFiles([
        {
          name: 'Offre fenêtres 2027.pdf',
          mimeType: 'application/pdf',
          buffer: Buffer.from('%PDF-1.4 offre'),
        },
        { name: 'scan du contrat.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 scan') },
      ]);
    await expect(dock(page).getByText(/Illisible/)).toBeVisible();
    await shot(page, `files-${theme}`);
    expect(await axe(page)).toEqual([]);
    await field(page).fill('Réponds avec cette offre');
    await field(page).press('Enter');
    const attach = dock(page).getByRole('checkbox', { name: 'Joindre « Offre fenêtres 2027.pdf » au mail' });
    await expect(attach).not.toBeChecked();
    await attach.check();
    await shot(page, `files-answer-${theme}`);
    expect(await axe(page)).toEqual([]);
    await dock(page).getByRole('button', { name: 'Répondre avec ce texte' }).click();
    await expect(
      page.getByRole('dialog').getByRole('listitem').getByText('Offre fenêtres 2027.pdf'),
    ).toBeVisible();
    await shot(page, `files-joined-${theme}`);
  });

  test(`an event proposed, with what it overlaps (${theme})`, async ({ page }) => {
    await start(page, '/mail', theme);
    await field(page).fill('Mets la visite dans mon agenda');
    await field(page).press('Enter');
    await expect(dock(page).getByText('En même temps :')).toBeVisible();
    await expect(dock(page).getByRole('button', { name: "Ajouter à l'agenda" })).toBeEnabled();
    // Every field of the form within the panel.
    const panel = await dock(page).boundingBox();
    for (const label of ['Titre', 'Début', 'Fin', 'Lieu']) {
      const b = await dock(page).getByLabel(label, { exact: true }).boundingBox();
      expect((b?.x ?? 0) + (b?.width ?? 9999)).toBeLessThanOrEqual(
        (panel?.x ?? 0) + (panel?.width ?? 0) - 12,
      );
    }
    await dock(page)
      .getByText(/Vérifiez/)
      .hover();
    await expect(dock(page).getByText(/^Répondu par/)).toHaveCSS('opacity', '1');
    await page.screenshot({ path: join(shots, `proposal-${theme}.png`) });
    expect(await axe(page)).toEqual([]);
  });
}
