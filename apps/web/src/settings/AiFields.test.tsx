import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { aiSettings, resetAiMock } from '../mocks/aiFixtures.ts';
import { server } from '../mocks/server.ts';
import { ai } from '../screens/ai/contract.ts';
import { renderApp } from '../test/renderApp.tsx';

/** Bodies of every settings update. */
let puts: Record<string, unknown>[] = [];

beforeEach(() => {
  resetAiMock({}, 0);
  puts = [];
  server.events.removeAllListeners();
  server.events.on('request:start', async ({ request }) => {
    if (request.method === 'PUT' && new URL(request.url).pathname === ai.updateSettings.path) {
      puts.push(await request.clone().json());
    }
  });
});

async function open() {
  await renderApp('/settings/ai');
  const main = screen.getByRole('main');
  await within(main).findByRole('switch', { name: "Activer l'assistant IA" });
  return { main, user: userEvent.setup() };
}

describe('Réglages › Assistant IA', () => {
  it('turns the assistant off and on', async () => {
    const { main, user } = await open();
    const toggle = within(main).getByRole('switch', { name: "Activer l'assistant IA" }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    await user.click(toggle);
    await waitFor(() => expect(aiSettings().enabled).toBe(false));
    expect(puts).toEqual([{ enabled: false }]);
    await waitFor(() => expect(toggle.checked).toBe(false));
  });

  it('says where the text goes for the chosen provider', async () => {
    const { main, user } = await open();
    expect(within(main).getByText('Le texte part chez Mistral AI.')).toBeTruthy();
    await user.selectOptions(within(main).getByRole('combobox', { name: 'Fournisseur' }), 'ollama');
    expect(await within(main).findByText('Le texte reste sur ce serveur (Ollama).')).toBeTruthy();
    expect(within(main).getByRole('textbox', { name: 'Adresse du serveur' })).toBeTruthy();
    expect(within(main).queryByLabelText('Clé API')).toBeNull();
  });

  it('sends a key once and never shows it again', async () => {
    resetAiMock({ hasKey: false }, 0);
    const { main, user } = await open();
    const key = within(main).getByLabelText('Clé API') as HTMLInputElement;
    expect(key.type).toBe('password');
    await user.type(key, 'sk-secret-123');
    await user.click(within(main).getByRole('button', { name: 'Enregistrer la clé' }));
    await within(main).findByRole('button', { name: 'Remplacer' });
    expect(puts).toEqual([{ apiKey: 'sk-secret-123' }]);
    expect(document.body.innerHTML).not.toContain('sk-secret-123');
    expect(within(main).getByText(/Une clé est enregistrée\./)).toBeTruthy();
    await user.click(within(main).getByRole('button', { name: 'Supprimer la clé' }));
    await within(main).findByRole('button', { name: 'Enregistrer la clé' });
    expect(puts.at(-1)).toEqual({ apiKey: null });
  });

  it('sets the default translation language', async () => {
    const { main, user } = await open();
    await user.selectOptions(within(main).getByRole('combobox', { name: 'Traduire vers' }), 'de');
    await waitFor(() => expect(aiSettings().translateTo).toBe('de'));
  });
});
