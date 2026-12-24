// « Services et clés »: the assistant's account, the transcription of the voice notes on the same account or another,
// the Giphy key, and « Tester ». A key is sent once and never shown again; the model in force is always written.
import { ai } from '@plimail/contract';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHandlers, resetAdminMocks, resetMicrosoftApp } from '../mocks/admin.ts';
import { aiSettings, resetAiMock } from '../mocks/aiFixtures.ts';
import { testMock } from '../mocks/aiModels.ts';
import { resetTranscriptionMock, transcriptionPuts } from '../mocks/chatTranscription.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';

let puts: Record<string, unknown>[] = [];

beforeEach(() => {
  resetAdminMocks();
  resetMicrosoftApp();
  resetAiMock({}, 0);
  resetTranscriptionMock();
  testMock.assistant = null;
  server.use(...adminHandlers);
  puts = [];
  server.events.removeAllListeners();
  server.events.on('request:start', async ({ request }) => {
    if (request.method === 'PUT' && new URL(request.url).pathname === ai.updateInstance.path) {
      puts.push(await request.clone().json());
    }
  });
});

async function open(path = '/settings/admin/services') {
  const { router } = await renderApp(path);
  await screen.findByRole('dialog', { name: 'Services et clés' });
  const group = async (name: string) => within(await screen.findByRole('region', { name }));
  const assistant = await group('Assistant IA');
  await assistant.findByRole('combobox', { name: 'Fournisseur' });
  const notes = await group('Transcription des notes vocales');
  await notes.findByRole('combobox', { name: 'Service' });
  return { router, assistant, notes, gifs: await group('Messagerie'), user: userEvent.setup() };
}

/** The assistant on OpenRouter: one address, one key, for both services. */
const onOpenRouter = () =>
  resetAiMock({}, 0, {
    provider: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'mistralai/mistral-5-flash',
    hasKey: true,
    ready: true,
    fromEnvironment: false,
  });

describe('admin: the assistant', () => {
  it('opens at the old address of « Assistant IA »', async () => {
    const { router } = await open('/settings/admin/ai');
    expect(router.state.location.pathname).toBe('/settings/admin/services');
  });

  it('starts from the environment, and says what the account lacks', async () => {
    const { assistant } = await open();
    expect(assistant.getByText(/^Lu dans la configuration du serveur/)).toBeTruthy();
    expect((assistant.getByRole('combobox', { name: 'Fournisseur' }) as HTMLSelectElement).value).toBe(
      'mistral',
    );
    expect(assistant.getByText('Clé manquante')).toBeTruthy();
    expect(assistant.queryByRole('button', { name: 'Tester' })).toBeNull();
    expect((assistant.getByRole('textbox', { name: 'Modèle' }) as HTMLInputElement).value).toBe(
      'mistral-small-latest',
    );
  });

  it('takes the key once and never shows it again; the account is then offered to every user', async () => {
    const { assistant, user } = await open();
    const key = assistant.getByLabelText('Clé API') as HTMLInputElement;
    expect(key.type).toBe('password');
    await user.type(key, 'sk-instance-123');
    await user.click(assistant.getByRole('button', { name: 'Enregistrer la clé' }));
    expect(await assistant.findByText('En vigueur : mistral-small-latest')).toBeTruthy();
    expect(puts).toEqual([{ apiKey: 'sk-instance-123' }]);
    expect(document.body.innerHTML).not.toContain('sk-instance-123');
    expect(aiSettings().instance).toMatchObject({ provider: 'mistral', model: 'mistral-small-latest' });
  });

  it('imposes a model, says it is in force, and turns personal accounts off', async () => {
    onOpenRouter();
    const { assistant, user } = await open();
    const model = await assistant.findByRole('combobox', { name: 'Modèle' });
    await user.clear(model);
    await user.type(model, 'mistralai/a-new-one{Enter}');
    expect(await assistant.findByText('En vigueur : mistralai/a-new-one')).toBeTruthy();
    expect(assistant.getByText('Enregistré, en vigueur')).toBeTruthy();
    await user.click(
      assistant.getByRole('switch', { name: 'Autoriser chacun à utiliser son propre compte' }),
    );
    await waitFor(() => expect(puts).toEqual([{ model: 'mistralai/a-new-one' }, { allowPersonal: false }]));
    expect(aiSettings().providers).toEqual([]);
  });

  it('sets how much one person may ask in a day, or no limit', async () => {
    onOpenRouter();
    const { assistant, user } = await open();
    const limit = assistant.getByRole('combobox', { name: 'Questions par personne et par jour' });
    expect((limit as HTMLSelectElement).value).toBe('300');
    await user.selectOptions(limit, '100');
    await user.selectOptions(limit, 'Sans limite');
    await waitFor(() => expect(puts).toEqual([{ dailyLimit: 100 }, { dailyLimit: null }]));
  });

  it('tests the account: the model that answered, or why not, in words', async () => {
    onOpenRouter();
    const { assistant, user } = await open();
    await user.click(assistant.getByRole('button', { name: 'Tester' }));
    expect(await assistant.findByText('0,6 s')).toBeTruthy();
    expect(assistant.getByText('mistralai/mistral-5-flash')).toBeTruthy();
    testMock.assistant = 'credit';
    await user.click(assistant.getByRole('button', { name: 'Tester' }));
    expect(await assistant.findByText('Plus de crédit sur ce compte.')).toBeTruthy();
    expect(assistant.getByText('Échec')).toBeTruthy();
  });

  it('says there were too many tests', async () => {
    onOpenRouter();
    server.use(
      http.post(`*${ai.testInstance.path}`, () =>
        HttpResponse.json({ error: 'Too many tests' }, { status: 429 }),
      ),
    );
    const { assistant, user } = await open();
    await user.click(assistant.getByRole('button', { name: 'Tester' }));
    expect(await assistant.findByText(/Trop de tests/)).toBeTruthy();
  });

  it('shows « Accès réservé » when the server refuses the page (an admin demoted meanwhile)', async () => {
    server.use(
      http.get(`*${ai.getInstance.path}`, () =>
        HttpResponse.json({ error: 'Admin access required' }, { status: 403 }),
      ),
    );
    await renderApp('/settings/admin/services');
    expect(await screen.findByRole('heading', { level: 2, name: 'Accès réservé' })).toBeTruthy();
  });
});

describe('admin: the transcription', () => {
  it("runs on the assistant's account with only a model to choose, the one in force written in the field", async () => {
    onOpenRouter();
    const { notes } = await open();
    expect(
      (notes.getByRole('combobox', { name: 'Service' }) as HTMLSelectElement).selectedOptions[0]?.text,
    ).toBe('Même compte que l’assistant');
    const model = (await notes.findByRole('combobox', { name: 'Modèle' })) as HTMLInputElement;
    expect(model.value).toBe('mistralai/voxtral-mini-transcribe-3-1');
    expect(notes.getByText('En vigueur : mistralai/voxtral-mini-transcribe-3-1')).toBeTruthy();
    expect(notes.queryByLabelText('Adresse')).toBeNull();
    expect(notes.queryByLabelText('Clé API')).toBeNull();
  });

  it('lists the models with their price per hour, and picking one puts it in force', async () => {
    onOpenRouter();
    const { notes, user } = await open();
    await user.click(await notes.findByRole('button', { name: /^Voir les modèles/ }));
    const list = await screen.findByRole('listbox');
    expect(within(list).getAllByRole('option')).toHaveLength(5);
    const turbo = within(list).getByRole('option', { name: /whisper-large-v3-turbo/ });
    expect(turbo.textContent).toContain('0,012 $ par heure');
    expect(within(list).getByRole('option', { name: /gpt-4o-mini/ }).textContent).toContain(
      'Prix non précisé',
    );
    await user.click(turbo);
    await waitFor(() => expect(transcriptionPuts).toEqual([{ model: 'openai/whisper-large-v3-turbo' }]));
    expect(await screen.findByText('En vigueur : openai/whisper-large-v3-turbo')).toBeTruthy();
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('still takes a name typed by hand when the list cannot be read', async () => {
    onOpenRouter();
    server.use(http.get(`*${ai.listModels.path}`, () => HttpResponse.json({ error: 'x' }, { status: 502 })));
    const { notes, user } = await open();
    const model = await notes.findByRole('textbox', { name: 'Modèle' });
    await user.clear(model);
    await user.type(model, 'openai/whisper-1');
    await user.tab();
    await waitFor(() => expect(transcriptionPuts).toEqual([{ model: 'openai/whisper-1' }]));
    // Emptied, it is the default again, and the field says which.
    await user.clear(model);
    await user.tab();
    await waitFor(() => expect(transcriptionPuts.at(-1)).toEqual({ model: null }));
    expect((model as HTMLInputElement).value).toBe('mistralai/voxtral-mini-transcribe-3-1');
  });

  it('asks another service for its address, then its key, sent once and never shown again', async () => {
    const { notes, user } = await open();
    await user.selectOptions(notes.getByRole('combobox', { name: 'Service' }), 'Un autre service');
    expect(transcriptionPuts).toEqual([]);
    expect(notes.queryByLabelText('Clé API')).toBeNull();
    await user.type(notes.getByLabelText('Adresse'), 'https://stt.example.org/v1');
    await user.tab();
    const key = (await notes.findByLabelText('Clé API')) as HTMLInputElement;
    expect(key.type).toBe('password');
    await user.type(key, 'sk-stt-123');
    await user.click(notes.getByRole('button', { name: 'Enregistrer la clé' }));
    await waitFor(() => expect(notes.queryByLabelText('Clé API')).toBeNull());
    expect(document.body.innerHTML).not.toContain('sk-stt-123');
    expect(transcriptionPuts).toEqual([
      { baseUrl: 'https://stt.example.org/v1', model: null },
      { apiKey: 'sk-stt-123' },
    ]);
    await user.selectOptions(notes.getByRole('combobox', { name: 'Service' }), 'Même compte que l’assistant');
    await waitFor(() => expect(transcriptionPuts.at(-1)).toEqual({ baseUrl: null, model: null }));
    await waitFor(() => expect(notes.queryByLabelText('Adresse')).toBeNull());
  });

  it('turns it off and on again, and keeps the service that was set', async () => {
    onOpenRouter();
    const { notes, user } = await open();
    const service = () => notes.getByRole('combobox', { name: 'Service' }) as HTMLSelectElement;
    await user.selectOptions(service(), 'Désactivée');
    // Nothing else to say nor to set.
    await waitFor(() => expect(notes.queryByRole('combobox', { name: 'Modèle' })).toBeNull());
    expect(service().selectedOptions[0]?.text).toBe('Désactivée');
    expect(notes.queryByRole('button', { name: 'Tester' })).toBeNull();
    expect(notes.queryByText(/En vigueur/)).toBeNull();

    await user.selectOptions(service(), 'Un autre service');
    await user.type(notes.getByLabelText('Adresse'), 'https://stt.example.org/v1');
    await user.tab();
    expect(await notes.findByLabelText('Clé API')).toBeTruthy();
    await user.selectOptions(service(), 'Désactivée');
    await waitFor(() => expect(notes.queryByLabelText('Adresse')).toBeNull());
    await user.selectOptions(service(), 'Un autre service');
    const address = (await notes.findByLabelText('Adresse')) as HTMLInputElement;
    expect(address.value).toBe('https://stt.example.org/v1');
    expect(transcriptionPuts).toEqual([
      { off: true },
      { baseUrl: 'https://stt.example.org/v1', model: null, off: false },
      { off: true },
      { off: false },
    ]);
  });

  it('refuses an address that is not https, in its own words', async () => {
    const { notes, user } = await open();
    await user.selectOptions(notes.getByRole('combobox', { name: 'Service' }), 'Un autre service');
    await user.type(notes.getByLabelText('Adresse'), 'http://stt.local');
    await user.tab();
    expect(await notes.findByText('L’adresse doit être une URL https sur un hôte public.')).toBeTruthy();
  });

  it('tests both recordings, and says which model read them when the chosen one does not', async () => {
    onOpenRouter();
    const { notes, user } = await open();
    await user.click(notes.getByRole('button', { name: 'Tester' }));
    expect(await notes.findByText('Note d’iPhone (m4a)')).toBeTruthy();
    expect(notes.getByText('Note de Chrome (webm)')).toBeTruthy();
    expect(notes.getAllByText('Transcrite par mistralai/voxtral-mini-transcribe-3-1')).toHaveLength(2);
    const model = notes.getByRole('combobox', { name: 'Modèle' });
    await user.clear(model);
    await user.type(model, 'cohere/transcribe-2-nano');
    await user.tab();
    // Another model: the old results are no longer about it.
    await waitFor(() => expect(notes.queryByText('Note d’iPhone (m4a)')).toBeNull());
    await user.click(await notes.findByRole('button', { name: 'Tester' }));
    expect(
      await notes.findAllByText(
        'Transcrite par openai/whisper-large-v3-turbo : le modèle choisi ne lit pas ce format',
      ),
    ).toHaveLength(2);
  });
});

describe('admin: the link previews', () => {
  it('are on, and turning them off is saved at once and stays off', async () => {
    const { user } = await open();
    const toggle = async () =>
      within(await screen.findByRole('region', { name: 'Messagerie' })).findByRole('switch', {
        name: 'Aperçus des liens',
      });
    const state = async () => (await toggle()).getAttribute('aria-checked');
    const saved = async () => (await fetch('/api/admin/chat/link-previews')).json();
    expect(await state()).toBe('true');
    await user.click(await toggle());
    await waitFor(async () => expect(await saved()).toEqual({ enabled: false }));
    await waitFor(async () => expect(await state()).toBe('false'));
    await user.click(await toggle());
    await waitFor(async () => expect(await saved()).toEqual({ enabled: true }));
  });

  it('go back to what is in force when saving fails, and say so', async () => {
    server.use(
      http.put('*/api/admin/chat/link-previews', () => HttpResponse.json({ error: 'x' }, { status: 500 })),
    );
    const { user } = await open();
    const region = within(await screen.findByRole('region', { name: 'Messagerie' }));
    await user.click(await region.findByRole('switch', { name: 'Aperçus des liens' }));
    expect(await region.findByRole('alert')).toBeTruthy();
    expect((await (await fetch('/api/admin/chat/link-previews')).json()).enabled).toBe(true);
  });
});

describe('admin: the Giphy key', () => {
  it('saves a key as a password field, replaces it and deletes it', async () => {
    const { gifs, user } = await open();
    expect(await gifs.findByText('Gratuite sur developers.giphy.com')).toBeTruthy();
    const field = gifs.getByLabelText('Clé Giphy (recherche de GIF)') as HTMLInputElement;
    expect(field.type).toBe('password');
    await user.type(field, 'abcdefgh1234');
    await user.click(gifs.getByRole('button', { name: 'Enregistrer la clé' }));
    expect(await gifs.findByText('Enregistrée')).toBeTruthy();
    // The key is gone from the page: nothing to read back.
    expect(screen.queryByDisplayValue('abcdefgh1234')).toBeNull();
    expect(gifs.queryByLabelText('Clé Giphy (recherche de GIF)')).toBeNull();
    await user.click(gifs.getByRole('button', { name: 'Remplacer' }));
    await user.type(gifs.getByLabelText('Clé Giphy (recherche de GIF)'), 'zzzzzzzz9999');
    await user.click(gifs.getByRole('button', { name: 'Enregistrer la clé' }));
    await user.click(await gifs.findByRole('button', { name: 'Supprimer la clé' }));
    expect(await gifs.findByText('Gratuite sur developers.giphy.com')).toBeTruthy();
  });
});

describe('admin: Microsoft 365', () => {
  it('takes the application, its secret and its directory, one field at a time, and gives them up', async () => {
    const { user } = await open();
    const app = within(await screen.findByRole('region', { name: 'Microsoft 365' }));
    const saved = async () => (await (await fetch('/api/integrations')).json()).microsoft;
    expect(app.getByText('Inactif')).toBeTruthy();
    expect(app.getByText('https://mail.exemple.ch/oauth/microsoft/callback')).toBeTruthy();
    // Nothing to fill in before there is an application.
    expect(app.queryByLabelText('Secret de l’application')).toBeNull();

    await user.type(app.getByLabelText('ID de l’application'), 'app-1{Enter}');
    expect(await app.findByText('Actif')).toBeTruthy();
    const secret = app.getByLabelText('Secret de l’application') as HTMLInputElement;
    expect(secret.type).toBe('password');
    await user.type(secret, 'the-secret{Enter}');
    expect(await app.findByText('Enregistrée')).toBeTruthy();
    expect(screen.queryByDisplayValue('the-secret')).toBeNull();
    await user.type(app.getByLabelText('ID de l’annuaire'), 'contoso.example{Enter}');
    await waitFor(async () =>
      expect(await saved()).toMatchObject({
        clientId: 'app-1',
        secretSet: true,
        tenantId: 'contoso.example',
      }),
    );

    await user.clear(app.getByLabelText('ID de l’application'));
    await user.tab();
    expect(await app.findByText('Inactif')).toBeTruthy();
    expect(await saved()).toMatchObject({ clientId: null, secretSet: false });
  });
});
