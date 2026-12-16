import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accounts } from '../mocks/fixtures.ts';
import { preferencePatches, resetPreferences } from '../mocks/handlers.ts';
import { server } from '../mocks/server.ts';
import { closeLayer } from '../palette/openState.ts';
import { resetFaviconCache } from '../screens/mail/Favicon.tsx';
import { renderApp } from '../test/renderApp.tsx';
import { stubLayout } from '../test/virtualList.ts';
import { resetSearchStore } from './store.ts';

stubLayout();

let calls: URL[] = [];

beforeEach(() => {
  resetSearchStore();
  resetPreferences();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
  calls = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (url.pathname === '/api/search') calls.push(url);
  });
});
afterEach(() => {
  server.events.removeAllListeners();
  closeLayer();
  resetFaviconCache();
  resetSearchStore();
  vi.useRealTimers();
});

const list = () => screen.getByRole('region', { name: 'Liste des mails' });
const field = () => within(list()).getByRole('searchbox', { name: 'Rechercher' }) as HTMLInputElement;
const panel = () => within(list()).findByRole('region', { name: 'Filtres' });
const lastQ = () => calls.at(-1)?.searchParams.get('q');

async function openPanel() {
  await userEvent.click(within(list()).getByRole('button', { name: /^Filtres de recherche/ }));
  return panel();
}

describe('the filter panel', () => {
  it('writes the operators into the field and the URL as the filters are set', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail?q=facture');
    const p = await openPanel();
    await user.type(within(p).getByRole('textbox', { name: 'De' }), 'mathieu');
    await user.click(within(p).getByRole('checkbox', { name: 'A une pièce jointe' }));
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ q: 'facture from:mathieu has:attachment' }),
    );
    expect(field().value).toBe('facture from:mathieu has:attachment');
    await waitFor(() => expect(lastQ()).toBe('facture from:mathieu has:attachment'));
  });

  it('shows what the typed operators say', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    const p = await openPanel();
    await user.type(field(), 'banque subject:"Calendrier de" is:unread is:starred after:2026-10-31');
    expect((within(p).getByRole('textbox', { name: 'Objet' }) as HTMLInputElement).value).toBe(
      'Calendrier de',
    );
    expect((within(p).getByRole('textbox', { name: 'Contient' }) as HTMLInputElement).value).toBe('banque');
    expect((within(p).getByRole('checkbox', { name: 'Non lu' }) as HTMLInputElement).checked).toBe(true);
    expect((within(p).getByRole('checkbox', { name: 'Suivi' }) as HTMLInputElement).checked).toBe(true);
    expect((within(p).getByRole('combobox', { name: 'Période' }) as HTMLSelectElement).value).toBe('30d');
    expect(within(list()).getByRole('button', { name: /^Filtres de recherche/ }).textContent).toBe('4');
  });

  it('counts the period from today: 7 jours is after: seven days back', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail?q=facture');
    const p = await openPanel();
    await user.selectOptions(within(p).getByRole('combobox', { name: 'Période' }), '7d');
    await waitFor(() => expect(router.state.location.search).toEqual({ q: 'facture after:2026-11-23' }));
    await user.selectOptions(within(p).getByRole('combobox', { name: 'Période' }), 'custom');
    expect(within(p).getByLabelText('Du')).toBeTruthy();
    expect(within(p).getByLabelText('Au')).toBeTruthy();
  });

  it('limits the search to an account with ?acc=, in all its folders', async () => {
    const user = userEvent.setup();
    const target = accounts[1];
    const { router } = await renderApp('/mail?q=shadow');
    const p = await openPanel();
    await user.selectOptions(within(p).getByRole('combobox', { name: 'Compte' }), target?.id as string);
    await waitFor(() => expect(router.state.location.search).toEqual({ q: 'shadow', acc: target?.id }));
    await waitFor(() => expect(calls.at(-1)?.searchParams.get('accountId')).toBe(target?.id));
    expect(calls.at(-1)?.searchParams.has('folder')).toBe(false);
  });

  it('offers "Toutes les boîtes mail", and searches without an account when it is chosen', async () => {
    const user = userEvent.setup();
    const home = accounts[1];
    const { router } = await renderApp(`/mail/${home?.id}/INBOX?q=shadow`);
    const p = await openPanel();
    const account = within(p).getByRole('combobox', { name: 'Compte' }) as HTMLSelectElement;
    // The account of the screen is the default one; the list also offers every mailbox at once.
    expect(account.value).toBe(home?.id);
    expect(within(account).getByRole('option', { name: 'Toutes les boîtes mail' })).toBeTruthy();
    await user.selectOptions(account, 'all');
    await waitFor(() => expect(router.state.location.search).toMatchObject({ q: 'shadow', acc: 'all' }));
    await waitFor(() => expect(calls.at(-1)?.searchParams.has('accountId')).toBe(false));
    // Back to the default account: the URL carries nothing for it.
    await user.selectOptions(account, home?.id as string);
    await waitFor(() => expect(router.state.location.search).toEqual({ q: 'shadow' }));
  });

  it('keeps what it cannot express, and the size is not offered as working', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail?q=-from:spam%20facture');
    const p = await openPanel();
    await user.type(within(p).getByRole('textbox', { name: 'Objet' }), 'avril');
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ q: 'facture subject:avril -from:spam' }),
    );
    expect(within(p).queryByRole('combobox', { name: 'Taille' })).toBeNull();
  });

  it('resets the filters but keeps the words', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail?q=facture%20from:a%20has:attachment');
    const p = await openPanel();
    await user.click(within(p).getByRole('button', { name: 'Réinitialiser' }));
    await waitFor(() => expect(router.state.location.search).toEqual({ q: 'facture' }));
  });
});

describe('suggestions', () => {
  it('completes an operator with the keyboard', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    await user.click(field());
    await user.keyboard('is');
    const box = await within(list()).findByRole('listbox', { name: 'Suggestions' });
    expect(
      within(box)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual([expect.stringContaining('is:unread'), expect.stringContaining('is:starred')]);
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(field().value).toBe('is:starred ');
  });

  it('proposes contacts after from: and writes the address', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    await user.click(field());
    await user.keyboard('from:marc');
    const option = await within(list()).findByRole('option', { name: /Marc Rochat/ });
    await user.click(option);
    expect(field().value).toBe('from:marc.rochat@exemple.ch ');
  });

  it('remembers a search and offers it again, and forgets on demand', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    await user.click(field());
    await user.keyboard('raiffeisen{Enter}');
    await waitFor(() => expect(lastQ()).toBe('raiffeisen'));
    await user.click(within(list()).getByRole('button', { name: 'Effacer la recherche' }));
    await user.click(field());
    const box = await within(list()).findByRole('listbox', { name: 'Suggestions' });
    expect(within(box).getByRole('option', { name: 'raiffeisen' })).toBeTruthy();
    await user.click(within(box).getByRole('button', { name: 'Effacer' }));
    await waitFor(() => expect(within(list()).queryByRole('listbox')).toBeNull());
  });

  it('closes the suggestions with Échap before it empties the field', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    await user.click(field());
    await user.keyboard('fr');
    await within(list()).findByRole('listbox');
    await user.keyboard('{Escape}');
    expect(within(list()).queryByRole('listbox')).toBeNull();
    expect(field().value).toBe('fr');
  });
});

describe('smart folders', () => {
  const side = () => screen.getByRole('navigation', { name: 'Boîtes aux lettres' });

  it('saves from the panel, lists in the sidebar with an unread count, and runs on click', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail?q=raiffeisen');
    const p = await openPanel();
    await user.type(within(p).getByRole('textbox', { name: 'Nom de la recherche' }), 'Banque');
    await user.click(within(p).getByRole('button', { name: 'Enregistrer' }));
    const link = await within(side()).findByRole('link', { name: /Banque/ });
    expect(preferencePatches.at(-1)).toEqual({
      savedSearches: [{ id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: 'Banque', q: 'raiffeisen' }],
    });
    await user.click(link);
    await waitFor(() => expect(router.state.location.search).toEqual({ q: 'raiffeisen' }));
    await waitFor(() =>
      expect(calls.some((u) => u.searchParams.get('q') === 'raiffeisen is:unread')).toBe(true),
    );
  });

  it('renames and deletes', async () => {
    const user = userEvent.setup();
    await renderApp('/mail?q=has:attachment%20facture');
    const p = await openPanel();
    await user.type(within(p).getByRole('textbox', { name: 'Nom de la recherche' }), 'Factures');
    await user.click(within(p).getByRole('button', { name: 'Enregistrer' }));
    await user.click(await within(side()).findByRole('button', { name: 'Actions pour Factures' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Renommer' }));
    const input = within(side()).getByRole('textbox', { name: 'Nouveau nom' });
    await user.clear(input);
    await user.type(input, 'Reçus{Enter}');
    expect(await within(side()).findByRole('link', { name: /Reçus/ })).toBeTruthy();
    await user.click(within(side()).getByRole('button', { name: 'Actions pour Reçus' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer' }));
    await waitFor(() => expect(within(side()).queryByRole('link', { name: /Reçus/ })).toBeNull());
  });
});

describe('highlighting', () => {
  it('marks the searched words in the list and in the subject, never in the body', async () => {
    const user = userEvent.setup();
    await renderApp('/mail?q=raiffeisen%20calendrier');
    const link = await within(list()).findByRole('link', { name: /^Banque Raiffeisen,/ });
    expect([...link.querySelectorAll('mark')].map((m) => m.textContent)).toContain('Raiffeisen');
    expect([...list().querySelectorAll('mark')].map((m) => m.textContent)).toContain('Calendrier');
    await user.click(link);
    const pane = await screen.findByRole('article');
    expect(pane.querySelector('h2 mark')?.textContent).toBe('Calendrier');
    expect(pane.querySelector('iframe')?.contentDocument?.querySelector('mark') ?? null).toBeNull();
  });

  it('marks nothing when there is no search', async () => {
    await renderApp('/mail');
    await within(list()).findByRole('link', {
      name: /^Mathieu, moi, Re: shadow run G3, Conversation de 3 mails/,
    });
    expect(list().querySelector('mark')).toBeNull();
  });
});

describe('the palette beyond mail', () => {
  const palette = () => screen.findByRole('dialog', { name: 'Palette de commandes' });

  it('finds events and tasks in sections of their own', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await user.keyboard('{Control>}k{/Control}');
    const input = within(await palette()).getByRole('searchbox');
    await user.type(input, 'shadow');
    const menu = within(await palette()).getByRole('menu', { name: 'Commandes' });
    const event = await within(menu).findByRole('menuitem', { name: /Point shadow run/ });
    const task = await within(menu).findByRole('menuitem', { name: /Valider le shadow run/ });
    // Each in the section of its own, under its heading.
    const heading = (name: string) => within(menu).getByText(name);
    expect(heading('Événements').parentElement).toBe(event.parentElement);
    expect(heading('Tâches').parentElement).toBe(task.parentElement);
    await user.click(event);
    await waitFor(() => expect(router.state.location.pathname).toBe('/calendar'));
    expect(router.state.location.search).toEqual({ week: '2026-12-01' });
  });

  it('opens a contact from the palette', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/tasks');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(within(await palette()).getByRole('searchbox'), 'lucas fav');
    const menu = within(await palette()).getByRole('menu', { name: 'Commandes' });
    const contact = await within(menu).findByRole('menuitem', { name: /Lucas Favre/ });
    expect(within(menu).getByText('Contacts').parentElement).toBe(contact.parentElement);
    await user.click(contact);
    await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'));
    expect(router.state.location.search).toHaveProperty('c');
  });
});
