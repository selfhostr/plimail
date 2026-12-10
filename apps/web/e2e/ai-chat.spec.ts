// The Assistant of Écrire (retour de Noé : « il n'y a toujours pas de mode chat pour aider à la rédaction »): a
// labelled button in the window's bar opens a conversation beside the draft, the answers stream from the MSW
// fixture (mocks/aiChat.ts, no provider is called) and go in the draft only on Remplacer le brouillon or Insérer.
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

async function axe(page: Page) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const run = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: unknown[] }> } })
      .axe.run;
    return (await run(document)).violations;
  });
}

test('Assistant opens beside the draft, reads the mail answered, and replaces the draft on request', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('plimail.mock.chatPaceMs', '40'));
  const reply = await openReply(page);
  const editor = reply.getByRole('textbox', { name: 'Corps du message' });
  await editor.click();
  await page.keyboard.type('ok jeudi');

  const toggle = reply.getByRole('button', { name: 'Assistant', exact: true });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveText('Assistant');
  await toggle.click();
  const chat = page.getByRole('region', { name: 'Assistant de rédaction' });
  await expect(chat).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  // Beside the draft, both whole and inside the viewport, the draft still wide enough to write in.
  const view = page.viewportSize() ?? { width: 1440, height: 900 };
  const c = await chat.boundingBox();
  const e = await editor.boundingBox();
  if (!c || !e) throw new Error('no box for the assistant or the draft');
  expect(c.x).toBeGreaterThanOrEqual(e.x + e.width - 1);
  expect(c.x + c.width).toBeLessThanOrEqual(view.width);
  expect(c.height).toBeGreaterThan(400);
  expect(e.width).toBeGreaterThan(400);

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

  // Closed and opened again while writing: the conversation is still there.
  await toggle.click();
  await expect(chat).toHaveCount(0);
  await toggle.click();
  await expect(chat.getByText('Réponds que je suis d’accord pour jeudi')).toBeVisible();
});

for (const theme of ['dark', 'light'] as const) {
  test(`axe finds no violation with the Assistant open and answering (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('plimail.theme', t), theme);
    const reply = await openReply(page);
    await reply.getByRole('button', { name: 'Assistant', exact: true }).click();
    const chat = page.getByRole('region', { name: 'Assistant de rédaction' });
    await chat.getByRole('button', { name: 'Rends-le plus poli' }).click();
    await expect(chat.getByRole('button', { name: 'Remplacer le brouillon' })).toBeVisible();
    await expect(chat).toHaveAttribute('aria-busy', 'false');
    expect(await axe(page)).toEqual([]);
    mkdirSync(shots, { recursive: true });
    await page.mouse.move(0, 899);
    await page.screenshot({ path: join(shots, `assistant-${theme}.png`) });
  });
}
