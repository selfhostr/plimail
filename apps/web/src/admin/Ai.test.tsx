// The instance's AI page: read only, from what the server offers.
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHandlers, resetAdminMocks } from '../mocks/admin.ts';
import { resetAiMock } from '../mocks/aiFixtures.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  resetAdminMocks();
  resetAiMock();
  server.use(...adminHandlers);
});

async function open() {
  await renderApp('/settings/admin/ai');
  await screen.findByRole('heading', { level: 1, name: 'Assistant IA' });
}

describe('admin: AI', () => {
  it('lists the providers the server allows with their default model and the variable that sets it', async () => {
    await open();
    const mistral = await screen.findByRole('region', { name: 'Mistral AI' });
    expect(within(mistral).getByText('mistral-small-latest')).toBeTruthy();
    expect(within(mistral).getByText('À changer avec AI_MISTRAL_MODEL')).toBeTruthy();
    expect(within(mistral).getByText('Fournie par chaque utilisateur')).toBeTruthy();
    expect(screen.getByText("Lecture seule : défini par l'environnement du serveur.")).toBeTruthy();
  });

  it('has no control that writes: everything comes from the environment', async () => {
    await open();
    await screen.findByRole('region', { name: 'Mistral AI' });
    const group = screen.getByRole('region', { name: 'Fournisseurs autorisés' });
    for (const role of ['textbox', 'combobox', 'checkbox', 'switch', 'radio']) {
      expect(within(group).queryAllByRole(role)).toHaveLength(0);
    }
    // The (i) next to the title is the only button.
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Plus d’informations']);
  });

  it('says how to turn the assistant on when no provider is offered', async () => {
    resetAiMock({ providers: [], enabled: false });
    await open();
    expect(await screen.findByText(/désactivé sur cette instance/)).toBeTruthy();
    expect(screen.getByText(/AI_PROVIDERS \(ollama/)).toBeTruthy();
  });
});
