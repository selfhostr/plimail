// The instance's AI page: the account everyone uses, its imposed model and key, and the switch for personal
// accounts. The key is sent once and never shown again.
import { ai } from '@plimail/contract';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { adminHandlers, resetAdminMocks } from '../mocks/admin.ts';
import { aiSettings, resetAiMock } from '../mocks/aiFixtures.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';

let puts: Record<string, unknown>[] = [];

beforeEach(() => {
  resetAdminMocks();
  resetAiMock({}, 0);
  server.use(...adminHandlers);
  puts = [];
  server.events.removeAllListeners();
  server.events.on('request:start', async ({ request }) => {
    if (request.method === 'PUT' && new URL(request.url).pathname === ai.updateInstance.path) {
      puts.push(await request.clone().json());
    }
  });
});

async function open() {
  await renderApp('/settings/admin/ai');
  const dialog = await screen.findByRole('dialog', { name: 'Assistant IA' });
  await within(dialog).findByRole('combobox', { name: 'Fournisseur' });
  return { dialog, user: userEvent.setup() };
}

describe('admin: AI', () => {
  it('starts from the environment, and says what the account lacks', async () => {
    const { dialog } = await open();
    expect(within(dialog).getByText("Valeurs par défaut lues dans l'environnement du serveur")).toBeTruthy();
    expect((within(dialog).getByRole('combobox', { name: 'Fournisseur' }) as HTMLSelectElement).value).toBe(
      'mistral',
    );
    expect(within(dialog).getByText('Incomplet : clé manquante')).toBeTruthy();
    expect((within(dialog).getByRole('textbox', { name: 'Modèle imposé' }) as HTMLInputElement).value).toBe(
      'mistral-small-latest',
    );
  });

  it('takes the key once and never shows it again; the account is then offered to every user', async () => {
    const { dialog, user } = await open();
    const key = within(dialog).getByLabelText('Clé API') as HTMLInputElement;
    expect(key.type).toBe('password');
    await user.type(key, 'sk-instance-123');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer la clé' }));
    expect(await within(dialog).findByText('Prêt : les utilisateurs peuvent s’en servir')).toBeTruthy();
    expect(puts).toEqual([{ apiKey: 'sk-instance-123' }]);
    expect(document.body.innerHTML).not.toContain('sk-instance-123');
    expect(aiSettings().instance).toMatchObject({ provider: 'mistral', model: 'mistral-small-latest' });
  });

  it('imposes a model and turns personal accounts off', async () => {
    const { dialog, user } = await open();
    const model = within(dialog).getByRole('textbox', { name: 'Modèle imposé' });
    await user.clear(model);
    await user.type(model, 'mistral-large-latest');
    await user.tab();
    await user.click(within(dialog).getByRole('switch', { name: 'Autoriser les comptes personnels' }));
    await waitFor(() => expect(puts).toEqual([{ model: 'mistral-large-latest' }, { allowPersonal: false }]));
    expect(aiSettings().providers).toEqual([]);
  });

  it('shows « Accès réservé » when the server refuses the page (an admin demoted meanwhile)', async () => {
    server.use(
      http.get(`*${ai.getInstance.path}`, () =>
        HttpResponse.json({ error: 'Admin access required' }, { status: 403 }),
      ),
    );
    await renderApp('/settings/admin/ai');
    expect(await screen.findByRole('heading', { level: 2, name: 'Accès réservé' })).toBeTruthy();
  });
});
