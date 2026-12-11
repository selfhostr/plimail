// The Assistant column: the first entry of the reading pane's AI menu opens a column at the right of the window, the
// answers stream from the MSW fixture (mocks/aiChat.ts, no provider is called) about the message open, each
// message keeps its own conversation, and an answer becomes a reply only on Répondre avec ce texte.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const NOW = new Date('2026-11-30T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';
const OPENER = '00000000-0000-4000-8000-000000007003';
const shots = join(import.meta.dirname, '..', 'test-results', 'ai-dock');

async function openMessage(page: Page, id = THREAD) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail?m=${id}`);
  const body = page.frameLocator('iframe[title="Contenu du mail"]');
  await expect(body.locator('body')).not.toBeEmpty();
  await page.evaluate(() => document.fonts.ready);
  return page.getByRole('region', { name: 'Lecture' });
}

/** The first entry of the AI menu, Assistant: there is no Assistant button of its own. */
async function openAssistant(page: Page, where: ReturnType<Page['getByRole']>) {
  await expect(where.getByRole('button', { name: 'Assistant', exact: true })).toHaveCount(0);
  await where.getByRole('button', { name: 'Assistant IA' }).click();
  const first = page.getByRole('dialog', { name: 'Assistant IA' }).getByRole('menuitem').first();
  await expect(first).toContainText('Assistant');
  await first.click();
}

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe.run;
    return (await run(document)).violations;
  });
}

test('the Assistant column talks about the open message, keeps its conversation, and starts a reply', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('plimail.mock.chatPaceMs', '40'));
  const reading = await openMessage(page);
  await openAssistant(page, reading);
  const dock = page.getByRole('region', { name: 'Assistant' });
  await expect(dock).toBeVisible();
  await expect(dock).toContainText('À propos de « Re: shadow run G3 »');

  // A column at the right edge of the window, the full height, the reading pane still wide beside it.
  const view = page.viewportSize() ?? { width: 1440, height: 900 };
  const d = await dock.boundingBox();
  const r = await reading.boundingBox();
  if (!d || !r) throw new Error('no box for the column or the reading pane');
  expect(Math.round(d.x + d.width)).toBe(view.width);
  expect(d.x).toBeGreaterThanOrEqual(r.x + r.width - 1);
  expect(d.height).toBeGreaterThan(view.height - 2);
  expect(r.width).toBeGreaterThan(400);

  const field = dock.getByRole('textbox', { name: 'Votre demande à l’assistant' });
  await expect(field).toBeFocused();
  await dock.getByRole('button', { name: 'Résume ce fil' }).click();
  // Streaming: Arrêter while it writes, then the answer and its actions.
  await expect(dock.getByRole('button', { name: 'Arrêter' })).toBeVisible();
  await expect(dock.getByText(/Je lis le message ouvert et son fil/)).toBeVisible();
  await expect(dock.getByRole('button', { name: 'Répondre avec ce texte' })).toBeVisible();

  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 899);
  await page.screenshot({ path: join(shots, 'assistant-column.png') });

  // Another message of the list: a conversation of its own. Back to the first: its conversation is there.
  const list = page.getByRole('region', { name: 'Liste des mails' });
  await list.getByRole('button', { name: 'Afficher les mails du fil' }).click();
  await list.locator(`a[href*="${OPENER}"]`).first().click();
  await expect(dock).toBeVisible();
  await expect(dock).toContainText('À propos de « shadow run G3 »');
  await expect(dock.getByText(/Résumé du fil/)).toHaveCount(0);
  await expect(field).not.toBeFocused();
  await list.locator(`a[href*="${THREAD}"]`).first().click();
  await expect(dock).toContainText('À propos de « Re: shadow run G3 »');
  await expect(dock.getByText(/Résumé du fil/)).toBeVisible();

  // A reply: Écrire opens on the open message with the answer, beside the column and not over it.
  await field.fill('Propose une réponse');
  await page.keyboard.press('Enter');
  await dock.getByRole('button', { name: 'Répondre avec ce texte' }).nth(1).click();
  const reply = page.getByRole('region', { name: 'Réponse' });
  const editor = reply.getByRole('textbox', { name: 'Corps du message' });
  await expect(editor).toContainText('Je valide, vous pouvez lancer ce soir.');
  const w = await reply.boundingBox();
  const d2 = await dock.boundingBox();
  if (!w || !d2) throw new Error('no box for Écrire or the column');
  expect(w.x + w.width).toBeLessThanOrEqual(d2.x + 1);
  await expect(dock.getByText('Réponse ouverte dans Écrire.')).toBeVisible();
});

test('Ctrl J opens the column on any screen and closes it again', async ({ page }) => {
  await page.clock.setFixedTime(NOW);
  await page.goto('/calendar');
  await page.getByRole('main').waitFor();
  await page.keyboard.press('Control+j');
  const dock = page.getByRole('region', { name: 'Assistant' });
  await expect(dock).toBeVisible();
  await expect(dock).toContainText('Aucun mail ouvert');
  await page.keyboard.press('Escape');
  await expect(dock).toHaveCount(0);
  await page.keyboard.press('Control+j');
  await expect(dock).toBeVisible();
});

for (const theme of ['dark', 'light'] as const) {
  test(`axe finds no violation with the Assistant column open and answering (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    const reading = await openMessage(page);
    await openAssistant(page, reading);
    const dock = page.getByRole('region', { name: 'Assistant' });
    await dock.getByRole('button', { name: 'Propose une réponse' }).click();
    await expect(dock.getByRole('button', { name: 'Répondre avec ce texte' })).toBeVisible();
    await expect(dock).toHaveAttribute('aria-busy', 'false');
    expect(await axe(page)).toEqual([]);
    mkdirSync(shots, { recursive: true });
    await page.mouse.move(0, 899);
    await page.screenshot({ path: join(shots, `assistant-column-${theme}.png`) });
  });
}
