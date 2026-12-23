// The history of the Assistant: a conversation is saved once answered, listed, reopened and deleted from the
// column (answers come from the MSW fixture, mocks/aiChat.ts; the conversations from mocks/aiFixtures.ts).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-11-30T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';

async function openAssistant(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail?m=${THREAD}`);
  await expect(page.frameLocator('iframe[title="Contenu du mail"]').locator('body')).not.toBeEmpty();
  await page
    .getByRole('navigation', { name: 'Applications' })
    .getByRole('button', { name: /^Assistant/ })
    .click();
  const dock = page.getByRole('region', { name: 'Assistant' });
  await expect(dock).toBeVisible();
  return dock;
}

test('the Assistant keeps its conversations: list, reopen, new, delete', async ({ page }) => {
  const dock = await openAssistant(page);
  const field = dock.getByRole('textbox', { name: 'Votre demande à l’assistant' });
  await field.fill('Résume ce fil');
  await field.press('Enter');
  await expect(dock.getByText(/Je lis le message ouvert et son fil/)).toBeVisible();

  await dock.getByRole('button', { name: 'Nouvelle conversation' }).click();
  await expect(dock.getByText('Vous', { exact: true })).toHaveCount(0);
  // The past conversation is not offered again: only what can be done with the open mail.
  await expect(dock.getByRole('button', { name: 'Résume ce fil' })).toHaveCount(0);
  await field.fill('Propose une réponse');
  await field.press('Enter');
  await expect(dock.getByRole('button', { name: 'Répondre avec ce texte' })).toBeVisible();

  await dock.getByRole('button', { name: 'Conversations' }).click();
  const list = dock.getByRole('list', { name: 'Conversations' });
  await expect(list.getByRole('listitem')).toHaveCount(2);

  await list
    .getByRole('button', { name: /Résume ce fil/ })
    .first()
    .click();
  await expect(dock.getByText(/Je lis le message ouvert et son fil/)).toBeVisible();
  await expect(dock.getByText('Vous', { exact: true })).toHaveCount(1);

  await dock.getByRole('button', { name: 'Conversations' }).click();
  await page.mouse.move(0, 899);
  mkdirSync(join(import.meta.dirname, '..', 'test-results', 'ai-history'), { recursive: true });
  await page.screenshot({
    path: join(import.meta.dirname, '..', 'test-results', 'ai-history', 'history.png'),
  });
  // A deletion is asked for first, in the row: Annuler leaves it.
  await dock.getByRole('button', { name: /Supprimer la conversation : Résume/ }).click();
  await expect(dock.getByText('Supprimer cette conversation ?')).toBeVisible();
  await dock.getByRole('button', { name: 'Annuler' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await dock.getByRole('button', { name: /Supprimer la conversation : Résume/ }).click();
  await dock.getByRole('button', { name: 'Supprimer', exact: true }).click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await dock.getByRole('button', { name: 'Tout supprimer' }).click();
  await expect(dock.getByText(/Supprimer toutes les conversations/)).toBeVisible();
  await dock.getByRole('button', { name: 'Supprimer', exact: true }).click();
  await expect(dock.getByText('Aucune conversation.')).toBeVisible();
  // Back to the conversation by the arrow.
  await dock.getByRole('button', { name: 'Retour' }).click();
  await expect(field).toBeVisible();
});
