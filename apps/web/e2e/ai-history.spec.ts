// The history of the Assistant: a conversation is saved once answered, listed, reopened and deleted from the
// column (answers come from the MSW fixture, mocks/aiChat.ts; the conversations from mocks/aiFixtures.ts).
import { expect, type Page, test } from '@playwright/test';

const NOW = new Date('2026-11-30T12:00:00+01:00');
const THREAD = '00000000-0000-4000-8000-000000007001';

async function openAssistant(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto(`/mail?m=${THREAD}`);
  const reading = page.getByRole('region', { name: 'Lecture' });
  await expect(page.frameLocator('iframe[title="Contenu du mail"]').locator('body')).not.toBeEmpty();
  await reading.getByRole('button', { name: 'Assistant IA' }).click();
  await page.getByRole('dialog', { name: 'Assistant IA' }).getByRole('menuitem').first().click();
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
  await field.fill('Propose une réponse');
  await field.press('Enter');
  await expect(dock.getByRole('button', { name: 'Répondre avec ce texte' })).toBeVisible();

  await dock.getByRole('button', { name: 'Historique' }).click();
  const list = dock.getByRole('list', { name: 'Conversations précédentes' });
  await expect(list.getByRole('listitem')).toHaveCount(2);

  await list
    .getByRole('button', { name: /Résume ce fil/ })
    .first()
    .click();
  await expect(dock.getByText(/Je lis le message ouvert et son fil/)).toBeVisible();
  await expect(dock.getByText('Vous', { exact: true })).toHaveCount(1);

  await dock.getByRole('button', { name: 'Historique' }).click();
  await dock.getByRole('button', { name: /Supprimer la conversation : Résume/ }).click();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await dock.getByRole('button', { name: 'Supprimer toutes les conversations' }).click();
  await expect(dock.getByText('Aucune conversation enregistrée.')).toBeVisible();
});
