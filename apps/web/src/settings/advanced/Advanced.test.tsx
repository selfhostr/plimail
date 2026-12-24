import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { advancedHandlers, advancedMock, resetAdvancedMocks } from '../../mocks/settings/advanced.ts';
import { renderApp } from '../../test/renderApp.tsx';

// This section's mock server answers before the app-wide one (which other screens share).
beforeEach(() => server.use(...advancedHandlers));

beforeEach(() => resetAdvancedMocks());

/** The button of a row: « Vérifier » is the word of two of them. */
const inRow = async (label: string, name: string) =>
  within(
    await waitFor(() => {
      const row = document.querySelector<HTMLElement>(`div[data-setting="${label}"]`);
      if (!row) throw new Error(`no row ${label}`);
      return row;
    }),
  ).getByRole('button', { name });

describe('settings advanced', () => {
  it('shows that it is up to date', async () => {
    await renderApp('/settings/advanced');
    expect(await screen.findByText('À jour')).toBeTruthy();
  });

  it('announces an update with a link to the release', async () => {
    advancedMock.update = {
      current: '0.1.0',
      latest: '0.2.0',
      url: 'https://example.test/r/0.2.0',
      updateAvailable: true,
      disabled: false,
    };
    await renderApp('/settings/advanced');
    expect(await screen.findByText('Version 0.2.0 disponible')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Voir la version' }).getAttribute('href')).toBe(
      'https://example.test/r/0.2.0',
    );
  });

  it('checks the update again on demand', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/advanced');
    await screen.findByText('À jour');
    const before = advancedMock.updateChecks;
    expect(screen.queryByText(/^Vérifié à /)).toBeNull();
    await user.click(await inRow('Version', 'Vérifier'));
    await waitFor(() => expect(advancedMock.updateChecks).toBe(before + 1));
    // The same answer as before, so the time of the check is what shows it ran.
    expect(await screen.findByText(/^Vérifié à \d{2}:\d{2}:\d{2}$/)).toBeTruthy();
  });

  it('syncs all the accounts now', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/advanced');
    await user.click(await inRow('Vérifier les nouveaux mails', 'Vérifier'));
    expect(await screen.findByText('Lancée')).toBeTruthy();
    expect(advancedMock.syncNow).toEqual([{}]);
  });

  it('shows an error when the sync cannot start', async () => {
    server.use(http.post('*/api/mail/sync', () => HttpResponse.json({ error: 'x' }, { status: 404 })));
    const user = userEvent.setup();
    await renderApp('/settings/advanced');
    await user.click(await inRow('Vérifier les nouveaux mails', 'Vérifier'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Impossible de lancer/);
  });

  it('asks before rebuilding the index, and says what it costs', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/advanced');
    await user.click(await screen.findByRole('button', { name: 'Réparer la recherche' }));
    const dialog = await screen.findByRole('alertdialog');
    // Several accounts: which one is asked there.
    expect(within(dialog).getByRole('combobox', { name: 'Compte à réparer' })).toBeTruthy();
    expect(within(dialog).getByText(/Perso.*peut durer longtemps/)).toBeTruthy();
    expect(advancedMock.reindexes).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(advancedMock.reindexes).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Réparer la recherche' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Réparer' }));
    expect(await screen.findByText('Réparation lancée')).toBeTruthy();
    expect(advancedMock.reindexes).toEqual([fx.accounts[0]?.id]);
  });

  it('says when a reindex is already running', async () => {
    advancedMock.reindexRunning.add(fx.accounts[0]?.id ?? '');
    const user = userEvent.setup();
    await renderApp('/settings/advanced');
    await user.click(await screen.findByRole('button', { name: 'Réparer la recherche' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Réparer' }));
    expect(await screen.findByText('Déjà en cours')).toBeTruthy();
  });

  it('keeps the dialog open with an error when the reindex fails', async () => {
    advancedMock.reindexFails = true;
    const user = userEvent.setup();
    await renderApp('/settings/advanced');
    await user.click(await screen.findByRole('button', { name: 'Réparer la recherche' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Réparer' }));
    expect(await screen.findByText(/Impossible de lancer la réparation/)).toBeTruthy();
  });
});
