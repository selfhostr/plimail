import { ai } from '@plimail/contract';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { aiSettings, resetAiMock } from '../mocks/aiFixtures.ts';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { settingsPage } from '../test/dialogs.ts';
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
  const main = await settingsPage('Assistant IA');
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

  it.each([
    ['Mistral AI', false, 'Mistral AI'],
    ['Ollama', true, 'Ollama, sur ce serveur'],
  ])('says where the text goes to someone who cannot change it: %s', async (label, local, said) => {
    server.use(http.get('*/api/auth/me', () => HttpResponse.json({ user: { ...fx.me, isAdmin: false } })));
    resetAiMock({ provider: null, instance: { provider: 'p', label, model: 'm', local } }, 0);
    const { main } = await open();
    expect(await within(main).findByText(said)).toBeTruthy();
    expect(within(main).queryByRole('combobox', { name: 'Service' })).toBeNull();
  });

  it.each([
    [{ label: 'stt.example.org', local: false }, 'stt.example.org'],
    [{ label: '', local: true }, 'Sur ce serveur'],
  ])('says who transcribes the voice notes: %o', async (voiceNotes, said) => {
    resetAiMock({ voiceNotes }, 0);
    const { main } = await open();
    expect(within(main).getByText('Transcription des notes vocales')).toBeTruthy();
    expect(within(main).getByText(said)).toBeTruthy();
  });

  it('says nothing of voice notes when nobody transcribes them', async () => {
    const { main } = await open();
    expect(within(main).queryByText('Transcription des notes vocales')).toBeNull();
  });

  it('asks for the address of a provider that has one, and for no key it does not need', async () => {
    const { main, user } = await open();
    await user.selectOptions(within(main).getByRole('combobox', { name: 'Service' }), 'ollama');
    expect(await within(main).findByRole('textbox', { name: 'Adresse du serveur' })).toBeTruthy();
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
    // The field to type another one is back.
    await waitFor(() => expect(within(main).getByLabelText('Clé API').tagName).toBe('INPUT'));
    expect(puts.at(-1)).toEqual({ apiKey: null });
  });

  it('sets the default translation language', async () => {
    const { main, user } = await open();
    await user.selectOptions(within(main).getByRole('combobox', { name: 'Traduire vers' }), 'de');
    await waitFor(() => expect(aiSettings().translateTo).toBe('de'));
  });

  it('prefills the default model and does not save it unless it is changed', async () => {
    const { main, user } = await open();
    const model = within(main).getByRole('textbox', { name: 'Modèle' }) as HTMLInputElement;
    expect(model.value).toBe('mistral-small-latest');
    await user.click(model);
    await user.tab();
    expect(puts).toEqual([]);
    await user.clear(model);
    await user.type(model, 'mistral-large-latest');
    await user.tab();
    await waitFor(() => expect(aiSettings().model).toBe('mistral-large-latest'));
  });

  it('asks for a model where the provider has no default', async () => {
    resetAiMock({ provider: 'ollama', baseUrl: 'https://ollama.example.com', hasKey: false }, 0);
    const { main } = await open();
    const model = within(main).getByRole('textbox', { name: 'Modèle' }) as HTMLInputElement;
    expect(model.value).toBe('');
    expect(model.getAttribute('placeholder')).toBe('Obligatoire');
  });

  it('warns that changing provider or address erases the key, then says it did', async () => {
    const { main, user } = await open();
    expect(within(main).getByText('En changer efface la clé enregistrée.')).toBeTruthy();
    await user.selectOptions(within(main).getByRole('combobox', { name: 'Service' }), 'anthropic');
    await waitFor(() => expect(aiSettings().hasKey).toBe(false));
    expect(await within(main).findByText(/La clé enregistrée a été effacée/)).toBeTruthy();
  });

  it('shows the server’s refusal of a private or non-https address', async () => {
    resetAiMock({ provider: 'ollama', hasKey: false }, 0);
    const { main, user } = await open();
    const url = within(main).getByRole('textbox', { name: 'Adresse du serveur' });
    await user.type(url, 'http://192.168.1.10:11434');
    await user.tab();
    expect((await within(main).findByRole('alert')).textContent).toBe(
      'L’adresse doit être en https et sur un hôte public.',
    );
    expect(aiSettings().baseUrl).toBeNull();
    await user.clear(url);
    await user.type(url, 'https://ollama.example.com');
    await user.tab();
    await waitFor(() => expect(aiSettings().baseUrl).toBe('https://ollama.example.com'));
  });

  it('says the administrator turned the assistant off when no provider is offered', async () => {
    resetAiMock({ enabled: false, providers: [] }, 0);
    await renderApp('/settings/ai');
    const main = await settingsPage('Assistant IA');
    expect(await within(main).findByText('L’assistant IA est désactivé par l’administrateur.')).toBeTruthy();
    expect(within(main).queryByRole('switch')).toBeNull();
  });

  describe("the instance's account", () => {
    const instanceAccount = {
      provider: 'openai-compatible',
      label: 'Compatible OpenAI',
      model: 'mistralai/mistral-small-3.2-24b-instruct',
      local: false,
    };

    it('is offered first, with the model the administrator imposes and no field to change it', async () => {
      resetAiMock({ provider: null, hasKey: false, instance: instanceAccount }, 0);
      const { main, user } = await open();
      const select = within(main).getByRole('combobox', { name: 'Service' }) as HTMLSelectElement;
      expect(select.value).toBe('');
      expect(select.options[0]?.textContent).toBe('Celui du serveur, Compatible OpenAI');
      expect(within(main).getByText('mistralai/mistral-small-3.2-24b-instruct')).toBeTruthy();
      expect(within(main).getByText('Choisi par l’administrateur')).toBeTruthy();
      expect(within(main).queryByRole('textbox', { name: 'Modèle' })).toBeNull();
      expect(within(main).queryByLabelText('Clé API')).toBeNull();
      // An account of one's own: its provider, its key, its model.
      await user.selectOptions(select, 'mistral');
      expect(await within(main).findByRole('textbox', { name: 'Modèle' })).toBeTruthy();
      expect(within(main).getByLabelText('Clé API')).toBeTruthy();
      // And back to the instance's.
      await user.selectOptions(select, '');
      await waitFor(() => expect(within(main).queryByRole('textbox', { name: 'Modèle' })).toBeNull());
      expect(puts).toEqual([{ provider: 'mistral' }, { provider: null }]);
    });

    it('shows a non-administrator only the switch and the translation language', async () => {
      resetAiMock({ provider: null, hasKey: false, instance: instanceAccount }, 0);
      (globalThis as { __mockNotAdmin?: boolean }).__mockNotAdmin = true;
      try {
        const { main } = await open();
        expect(within(main).getByRole('combobox', { name: 'Traduire vers' })).toBeTruthy();
        expect(within(main).queryByRole('combobox', { name: 'Service' })).toBeNull();
        expect(within(main).queryByText('mistralai/mistral-small-3.2-24b-instruct')).toBeNull();
        expect(within(main).queryByLabelText('Clé API')).toBeNull();
      } finally {
        (globalThis as { __mockNotAdmin?: boolean }).__mockNotAdmin = false;
      }
    });

    it('is the only choice when the administrator does not allow personal accounts', async () => {
      resetAiMock({ provider: null, hasKey: false, instance: instanceAccount, providers: [] }, 0);
      const { main } = await open();
      expect(within(main).queryByRole('combobox', { name: 'Service' })).toBeNull();
      expect(within(main).getByText('Celui du serveur, Compatible OpenAI')).toBeTruthy();
      expect(within(main).queryByRole('textbox')).toBeNull();
    });
  });
});
