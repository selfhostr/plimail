// The Assistant of Écrire (retour de Noé : « il n'y a toujours pas de mode chat pour aider à la rédaction »): the
// AI button at the foot of the window, its name written, opens the AI menu whose first entry opens the one
// Assistant column about the draft; the answers stream from the MSW fixture (mocks/aiChat.ts, no provider is
// called) and go in the draft only on Remplacer le brouillon or Insérer.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const require = createRequire(import.meta.url);
const NOW = new Date('2026-11-30T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';
const shots = join(import.meta.dirname, '..', 'test-results', 'ai-chat');

async function openReply(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail?m=${THREAD}`);
  const body = page.frameLocator('iframe[title="Contenu du mail"]');
  await expect(body.getByText('On peut le lancer ce soir si tu valides de ton côté.')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Répondre', exact: true }).first().click();
  await page.getByRole('menuitem', { name: 'Répondre', exact: true }).click();
  const reply = page.getByRole('region', { name: 'Réponse' });
  await expect(reply.getByRole('textbox', { name: 'Corps du message' })).toBeVisible();
  return reply;
}

/** The AI button at the bottom left of Écrire, then the first entry of its menu. */
async function openAssistant(page: Page, reply: ReturnType<Page['getByRole']>) {
  await reply.getByRole('button', { name: 'Assistant IA' }).click();
  const first = page.getByRole('dialog', { name: 'Assistant IA' }).getByRole('menuitem').first();
  await expect(first).toContainText("Demander à l'assistant");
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

test('the AI button of Écrire opens the Assistant column on the draft, which replaces the draft on request', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('plimail.mock.chatPaceMs', '40'));
  const reply = await openReply(page);
  const editor = reply.getByRole('textbox', { name: 'Corps du message' });
  await editor.click();
  await page.keyboard.type('ok jeudi');

  // No Assistant button in the window's bar: the AI button sits in the left group of the foot (after the bin,
  // « Aa », the paper clip and the emoji), its name written.
  await expect(reply.getByRole('button', { name: 'Assistant', exact: true })).toHaveCount(0);
  const ai = reply.getByRole('button', { name: 'Assistant IA' });
  await expect(ai).toHaveText('');
  const f = await reply.locator('footer').boundingBox();
  const a = await ai.boundingBox();
  if (!f || !a) throw new Error('no box for the footer or the AI button');
  expect(a.x - f.x).toBeLessThan(200);
  expect(a.x + a.width).toBeLessThan(f.x + f.width / 2);
  expect(a.y).toBeGreaterThanOrEqual(f.y);
  await openAssistant(page, reply);
  const chat = page.getByRole('region', { name: 'Assistant' });
  await expect(chat).toBeVisible();
  await expect(chat).toContainText('Brouillon « Re: shadow run G3 »');

  // The one Assistant column, docked against the window of Écrire (here on its left, which is at the page's
  // right edge), the same height, not under it.
  await expect
    .poll(async () => {
      const c = await chat.boundingBox();
      const w = await reply.boundingBox();
      if (!c || !w) return false;
      return Math.abs(c.x + c.width - w.x) <= 1 && c.y <= w.y + 1 && c.y + c.height >= w.y + w.height - 1;
    })
    .toBe(true);

  const field = chat.getByRole('textbox', { name: 'Votre demande à l’assistant' });
  await expect(field).toBeFocused();
  await field.fill('Propose une suite');
  await page.keyboard.press('Enter');
  // Streaming: Arrêter while it writes, then the answer and its actions.
  await expect(chat.getByRole('button', { name: 'Arrêter' })).toBeVisible();
  await expect(chat.getByText(/Je lis aussi le message auquel vous répondez/)).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Remplacer le brouillon' })).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Insérer' })).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Copier' })).toBeVisible();
  await expect(editor).toHaveText('ok jeudi');

  await field.fill('Réponds que je suis d’accord pour jeudi');
  await page.keyboard.press('Enter');
  await expect(chat.getByText(/C’est d’accord pour jeudi, je serai là\./)).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Remplacer le brouillon' })).toHaveCount(2);
  await chat.getByRole('button', { name: 'Remplacer le brouillon' }).nth(1).click();
  await expect(editor).toContainText('C’est d’accord pour jeudi, je serai là.');
  await expect(editor).not.toContainText('ok jeudi');
  await expect(chat.getByText('Brouillon remplacé.')).toBeVisible();

  mkdirSync(shots, { recursive: true });
  await page.mouse.move(0, 899);
  await page.screenshot({ path: join(shots, 'assistant-beside-draft.png') });

  // Closed and opened again while writing: the conversation is still there, the caret back on the AI button.
  await chat.getByRole('button', { name: 'Fermer' }).click();
  await expect(chat).toHaveCount(0);
  await expect(ai).toBeFocused();
  await openAssistant(page, reply);
  await expect(chat.getByText('Réponds que je suis d’accord pour jeudi')).toBeVisible();
});

for (const theme of ['dark', 'light'] as const) {
  test(`axe finds no violation with the Assistant open and answering (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    const reply = await openReply(page);
    await openAssistant(page, reply);
    const chat = page.getByRole('region', { name: 'Assistant' });
    const field = chat.getByRole('textbox', { name: 'Votre demande à l’assistant' });
    await field.fill('Rends-le plus poli');
    await field.press('Enter');
    await expect(chat.getByRole('button', { name: 'Remplacer le brouillon' })).toBeVisible();
    await expect(chat).toHaveAttribute('aria-busy', 'false');
    expect(await axe(page)).toEqual([]);
    mkdirSync(shots, { recursive: true });
    await page.mouse.move(0, 899);
    await page.screenshot({ path: join(shots, `assistant-${theme}.png`) });
  });
}
