import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../mocks/server.ts';
import { GMAIL, PERSO, setSyncScenario } from '../mocks/syncStatusFixtures.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  // A fixed clock: the mock dates the last sync from it, the page measures its age with it.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 9, 0));
  setSyncScenario('trouble');
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

function card(name: string) {
  return screen.getByRole('region', { name });
}

function description(el: HTMLElement): string {
  const ids = el.getAttribute('aria-describedby')?.split(' ') ?? [];
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
}

describe('État de la synchronisation', () => {
  it('shows each account with its state, its mode and the last successful sync', async () => {
    await renderApp('/status');
    expect(await screen.findByRole('heading', { level: 1, name: 'État de la synchronisation' })).toBeTruthy();
    await screen.findByText('Sondage toutes les 60 s');
    expect(within(card('Perso')).getByText('IDLE actif')).toBeTruthy();
    expect(within(card('Perso')).getByText('il y a 2 min')).toBeTruthy();
    expect(within(card('Proton')).getByText('À surveiller')).toBeTruthy();
    expect(within(card('Proton')).getByText('Aucune synchronisation réussie depuis 3 h.')).toBeTruthy();
    expect(within(card('Factures')).getByText('Désactivé')).toBeTruthy();
    expect(within(card('Factures')).getByText("Compte désactivé, rien n'est synchronisé.")).toBeTruthy();
    expect(within(card('Association')).getByText('Jamais')).toBeTruthy();
  });

  it('gives the cause of an error, the raw message, the history and the action that fixes it', async () => {
    await renderApp(`/status?account=${GMAIL}`);
    const gmail = await screen.findByRole('region', { name: 'Gmail' });
    const alert = await within(gmail).findByRole('alert');
    expect(within(alert).getByText('Mot de passe refusé')).toBeTruthy();
    expect(within(alert).getByText('AUTHENTICATIONFAILED Invalid credentials (Failure)')).toBeTruthy();
    expect(within(alert).getByRole('link', { name: 'Changer le mot de passe' }).getAttribute('href')).toBe(
      '/settings/accounts',
    );
    expect(await within(gmail).findByText('ETIMEDOUT imap.gmail.test:993', { exact: false })).toBeTruthy();
    // Opened from a dot or a notice: that account has the focus.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Gmail'));

    await userEvent.click(within(alert).getByRole('button', { name: 'Réessayer' }));
    expect(await within(alert).findByText('La connexion échoue toujours.')).toBeTruthy();
  });

  it("lists the folders with the server's numbers apart from Plimail's, and never an estimate as certain", async () => {
    await renderApp(`/status?account=${PERSO}`);
    const perso = await screen.findByRole('region', { name: 'Perso' });
    const table = await within(perso).findByRole('table');
    const row = (name: string) => within(table).getByRole('row', { name: new RegExp(`^${name}`) });
    await within(table).findByRole('rowheader', { name: 'Corbeille' });
    expect(within(row('Corbeille')).getAllByText('Pas encore relevé')).toHaveLength(2);
    expect(within(row('Archives')).getAllByText(/Relevé ancien/)).toHaveLength(2);
    expect(within(row('Archives')).getByText(/^1\s204 · 0 non lus$/)).toBeTruthy();
    expect(within(row('Envoyés')).getByText('Écart, resynchro prévue')).toBeTruthy();
    expect(within(row('Réception')).getByText('À jour')).toBeTruthy();
  });

  it('shows the backfill progress the engine sends over /ws', async () => {
    await renderApp('/status');
    const asso = await screen.findByRole('region', { name: 'Association' });
    const bar = await within(asso).findByRole('progressbar', { name: "Récupération de l'historique" });
    expect(bar.getAttribute('aria-valuenow')).toBe('35');
  });

  it('says the mode is unknown when the server has no sync-status route yet, instead of guessing', async () => {
    server.use(
      http.get('*/api/sync-status', () => HttpResponse.json({ error: 'Not found' }, { status: 404 })),
    );
    setSyncScenario('calm');
    await renderApp('/status');
    const perso = await screen.findByRole('region', { name: 'Perso' });
    expect(
      await within(perso).findByText('Le serveur ne donne pas encore le mode de connexion.'),
    ).toBeTruthy();
    expect(
      within(perso).getByText("L'historique des erreurs n'est pas encore fourni par le serveur."),
    ).toBeTruthy();
  });
});

describe('entries', () => {
  it('opens from an account of Réglages › Comptes, on that account', async () => {
    const { router } = await renderApp('/settings/accounts');
    await userEvent.click(await screen.findByRole('button', { name: "Plus d'actions : Gmail" }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'État de la synchronisation' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/status'));
    expect(router.state.location.search).toEqual({ account: GMAIL });
    expect(await screen.findByRole('region', { name: 'Gmail' })).toBeTruthy();
  });
});

describe('account dots', () => {
  it('give each account its state in words, not only a colour', async () => {
    await renderApp('/mail');
    const nav = screen.getByRole('navigation', { name: 'Boîtes aux lettres' });
    const gmail = await within(nav).findByRole('button', { name: /^Gmail/ });
    await waitFor(() => expect(description(gmail)).toBe('Mot de passe refusé'));
    const proton = within(nav).getByRole('button', { name: /^Proton/ });
    expect(description(proton)).toBe('Aucune synchronisation réussie depuis 3 h.');
    const perso = within(nav).getByRole('button', { name: /^Perso/ });
    await waitFor(() => expect(description(perso)).toBe('Synchronisé il y a 2 min · IDLE actif'));
    expect(gmail.querySelector('[data-level]')?.getAttribute('data-level')).toBe('error');
    // Only an error is drawn: no green dot when all is well, and no orange one either.
    expect(proton.querySelector('[data-level]')).toBeNull();
    expect(perso.querySelector('[data-level]')).toBeNull();
    expect(gmail.querySelector('[data-level]')?.getAttribute('title')).toBe('Mot de passe refusé');
  });
});

describe('notification centre', () => {
  it('lists what needs attention, marks it read and clears it, and remembers that', async () => {
    const { unmount } = await renderApp('/mail');
    const bell = await screen.findByRole('button', { name: /^Notifications ?, 4 non lues$/ });
    await userEvent.click(bell);
    const dialog = await screen.findByRole('dialog', { name: 'Notifications' });
    for (const text of [
      'Gmail : Mot de passe refusé',
      'Envoi programmé échoué',
      'Plimail 1.5.0 est disponible',
      'Règle en échec : Factures vers Comptabilité',
      "Quota de l'assistant IA atteint",
    ]) {
      expect(within(dialog).getByText(text)).toBeTruthy();
    }
    expect(
      within(dialog).getByRole('link', { name: 'Voir : Gmail : Mot de passe refusé' }).getAttribute('href'),
    ).toBe(`/status?account=${GMAIL}`);

    expect(within(dialog).getAllByText(', Non lue')).toHaveLength(4);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Tout marquer lu' }));
    await waitFor(() => expect(within(dialog).queryAllByText(', Non lue')).toHaveLength(0));
    // The open dialog hides the rest of the page from assistive tech: its trigger is looked up hidden.
    expect(screen.getByRole('button', { name: 'Notifications', hidden: true })).toBeTruthy();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Vider' }));
    // Nothing left: the bell goes, and its list with it.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Notifications' })).toBeNull());
    expect(screen.queryByRole('button', { name: /^Notifications/ })).toBeNull();

    // Cleared stays cleared: the bell does not come back.
    unmount();
    await expectNoBell();
  });

  it('puts the bell in the rail, above the assistant and the profile, with a dot while something is unread', async () => {
    await renderApp('/mail');
    const bell = await screen.findByRole('button', { name: /^Notifications ?, 4 non lues$/ });
    expect(bell.querySelector('[data-unread-dot]')).not.toBeNull();
    const profile = screen.getByRole('button', { name: /^Noé ?Profil et réglages$/ });
    const apps = screen.getByRole('navigation', { name: 'Applications' });
    const assistant = within(apps).getByRole('button', { name: 'Assistant' });
    expect(apps.contains(bell)).toBe(true);
    expect(bell.compareDocumentPosition(assistant) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(assistant.compareDocumentPosition(profile) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Not under the « À venir » tile any more.
    expect(
      within(screen.getByRole('region', { name: 'À venir' })).queryByRole('button', {
        name: /^Notifications/,
      }),
    ).toBeNull();
    expect(bell.closest('[class*="hideCompact"]')).toBeNull();
  });

  it('has no bell when there is nothing to report', async () => {
    setSyncScenario('calm');
    await expectNoBell();
  });
});

async function expectNoBell() {
  await renderApp('/mail');
  const nav = screen.getByRole('navigation', { name: 'Boîtes aux lettres' });
  await within(nav).findByRole('button', { name: /^Gmail/ });
  // Give the notice queries time to answer: the bell must stay away after them, not only before.
  await new Promise((r) => setTimeout(r, 150));
  expect(screen.queryByRole('button', { name: /^Notifications/ })).toBeNull();
}
