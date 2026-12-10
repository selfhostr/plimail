// "Chercher dans mes mails": the AI button at the right of the search field opens the Assistant column in search
// mode, which says who gets the snippets, shows the searches the model runs and lists what it found as links.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chatRequests, setChatPace } from '../../mocks/aiChat.ts';
import { resetAiMock } from '../../mocks/aiFixtures.ts';
import { id } from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { wireMessage } from './chat.ts';
import { resetDock } from './dock.ts';

const shadow = id(7001);
const parcel = id(7102);
const PARCEL = 'Distribution effectuée : colis de Digitec';

beforeEach(() => {
  resetAiMock({}, 0);
  mail.resetMailMock();
  resetDock();
  chatRequests.length = 0;
  setChatPace(0);
});
afterEach(() => setChatPace(10));

const button = () => screen.findByRole('button', { name: "Chercher avec l'IA" });
const dock = () => screen.findByRole('region', { name: 'Assistant' });
const field = (panel: HTMLElement) =>
  within(panel).getByRole('textbox', { name: 'Votre demande à l’assistant' });

async function openSearch() {
  const view = await renderApp('/mail');
  const ai = await button();
  // At the right of the search field, in its row.
  const box = screen.getByRole('searchbox', { name: /Rechercher/ }).closest('search') as HTMLElement;
  expect(box.nextElementSibling).toBe(ai);
  expect(ai.getAttribute('aria-expanded')).toBe('false');
  await userEvent.click(ai);
  const panel = await dock();
  expect(ai.getAttribute('aria-expanded')).toBe('true');
  return { ...view, panel, ai };
}

describe('the AI search', () => {
  it('says the snippets go to the provider, by name, before anything is sent', async () => {
    const { panel } = await openSearch();
    expect(panel.textContent).toContain('Chercher dans mes mails');
    expect(panel.textContent).toContain(
      'La recherche IA envoie votre demande, les en-têtes et de courts extraits des mails trouvés à Mistral AI.',
    );
    await waitFor(() => expect(document.activeElement).toBe(field(panel)));
    expect(chatRequests).toHaveLength(0);
  });

  it('says the snippets stay on the server with a local model', async () => {
    resetAiMock({ provider: 'ollama', baseUrl: 'https://ollama.example', model: 'llama3' }, 0);
    const { panel } = await openSearch();
    expect(panel.textContent).toContain('au modèle de ce serveur (Ollama) : rien ne quitte le serveur.');
  });

  it('asks in search mode, shows the searches, lists the mail found as links that open it', async () => {
    const { panel, router } = await openSearch();
    await userEvent.type(field(panel), 'le suivi du colis{Enter}');
    const list = await within(panel).findByRole('list', { name: '1 mail trouvé' });
    expect(chatRequests[0]).toEqual({
      messages: [{ role: 'user', content: 'le suivi du colis' }],
      context: { draft: null, replyTo: null, search: true },
    });
    const searches = within(panel).getByRole('list', { name: 'Recherches lancées' });
    expect(
      within(searches)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Recherche : suivi', 'Recherche : colis']);
    expect(within(panel).getByText('J’ai trouvé un mail qui correspond.')).toBeTruthy();
    const link = within(list).getByRole('link');
    expect(link.textContent).toContain('La Poste');
    expect(link.textContent).toContain(PARCEL);
    expect(link.getAttribute('href')).toMatch(new RegExp(`/INBOX\\?m=${parcel}$`));
    // Nothing to paste or reply with: the answer is the list.
    expect(within(panel).queryByRole('button', { name: 'Copier' })).toBeNull();

    await userEvent.click(link);
    await waitFor(() => expect(router.state.location.search).toMatchObject({ m: parcel }));
    await within(screen.getByRole('region', { name: 'Lecture' })).findByRole('heading', { name: PARCEL });
    // The column stays on the search, with its list, while the message is read.
    expect((await dock()).textContent).toContain('Chercher dans mes mails');
  });

  it('refines from what it listed: the next request carries the list of the earlier answer', async () => {
    const { panel } = await openSearch();
    await userEvent.type(field(panel), 'colis{Enter}');
    await within(panel).findByRole('list', { name: '1 mail trouvé' });
    await userEvent.type(field(panel), 'seulement ceux de la Poste{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(2));
    const earlier = chatRequests[1]?.messages[1];
    expect(earlier?.role).toBe('assistant');
    expect(earlier?.content).toMatch(
      /\[Listed:\n\d{4}-\d{2}-\d{2} · La Poste · Distribution effectuée : colis de Digitec\]$/,
    );
    expect(chatRequests[1]?.context).toEqual({ draft: null, replyTo: null, search: true });
  });

  it('says when nothing is found', async () => {
    const { panel } = await openSearch();
    await userEvent.type(field(panel), 'zzzz introuvable{Enter}');
    expect(await within(panel).findByText('Aucun mail trouvé.')).toBeTruthy();
  });

  it('keeps its conversation apart from the one about the message open', async () => {
    const { panel, router } = await openSearch();
    await userEvent.type(field(panel), 'colis{Enter}');
    await within(panel).findByRole('list', { name: '1 mail trouvé' });
    await act(() => router.history.push(`/mail?m=${shadow}`));
    await userEvent.click(
      await within(screen.getByRole('region', { name: 'Lecture' })).findByRole('button', {
        name: 'Assistant IA',
      }),
    );
    const menu = await screen.findByRole('dialog', { name: 'Assistant IA' });
    await userEvent.click((await within(menu).findAllByRole('menuitem'))[0] as HTMLElement);
    await waitFor(async () =>
      expect((await dock()).textContent).toContain('À propos de « Re: shadow run G3 »'),
    );
    expect((await dock()).textContent).not.toContain('1 mail trouvé');
    await userEvent.click(await button());
    expect(await within(await dock()).findByRole('list', { name: '1 mail trouvé' })).toBeTruthy();
  });

  it('closes on its button and on Échap, the caret back on the button', async () => {
    const { panel, ai } = await openSearch();
    fireEvent.keyDown(field(panel), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Assistant' })).toBeNull());
    expect(document.activeElement).toBe(ai);
    await userEvent.click(ai);
    await dock();
    await userEvent.click(ai);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Assistant' })).toBeNull());
  });

  it('sends nothing while the assistant is off, and says how to turn it on', async () => {
    resetAiMock({ enabled: false }, 0);
    const { panel } = await openSearch();
    expect(await within(panel).findByText("L'assistant IA est désactivé : rien n'est envoyé.")).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'Activer dans les réglages' })).toBeTruthy();
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(chatRequests).toHaveLength(0);
  });

  it('has no button where the instance offers no assistant', async () => {
    resetAiMock({ enabled: false, providers: [], instance: null }, 0);
    await renderApp('/mail');
    await screen.findByRole('searchbox', { name: /Rechercher/ });
    await waitFor(() => expect(screen.queryByRole('button', { name: "Chercher avec l'IA" })).toBeNull());
  });
});

describe('wireMessage', () => {
  it('sends role and text only, an answer of search mode with what it listed', () => {
    expect(wireMessage({ role: 'user', content: 'x', searches: ['a'] })).toEqual({
      role: 'user',
      content: 'x',
    });
    expect(
      wireMessage({
        role: 'assistant',
        content: 'Trouvé.',
        found: [
          {
            id: 'i',
            accountId: 'a',
            folder: 'INBOX',
            subject: 'Facture',
            fromName: null,
            fromEmail: 'billing@example.org',
            date: '2026-11-03T08:00:00.000Z',
            snippet: null,
            isRead: true,
            hasAttachments: false,
          },
        ],
      }),
    ).toEqual({
      role: 'assistant',
      content: 'Trouvé.\n\n[Listed:\n2026-11-03 · billing@example.org · Facture]',
    });
  });
});
