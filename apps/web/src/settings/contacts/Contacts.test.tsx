import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it } from 'vitest';
import { server } from '../../mocks/server.ts';
import { contactsHandlers, contactsMock, resetContactsMocks } from '../../mocks/settings/contacts.ts';
import { renderApp } from '../../test/renderApp.tsx';

// This section's mock server answers before the app-wide one (which other screens share).
beforeEach(() => server.use(...contactsHandlers));

beforeEach(() => resetContactsMocks());

describe('settings contacts', () => {
  it('lists the address books of each account with count, read only and error', async () => {
    await renderApp('/settings/contacts');
    const list = await screen.findByRole('list', { name: 'Carnets de Nextcloud' });
    expect(within(list).getByText('120 contacts')).toBeTruthy();
    expect(within(list).getByText('23 contacts · lecture seule')).toBeTruthy();
    expect(within(list).getByText('Certificat refusé')).toBeTruthy();
  });

  it('says all of an account with one book on its own line', async () => {
    contactsMock.books = contactsMock.books.slice(0, 1);
    await renderApp('/settings/contacts');
    expect(await screen.findByText(/^120 contacts · /)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Carnets de Nextcloud' })).toBeNull();
  });

  it('synchronises the account of a book', async () => {
    const user = userEvent.setup();
    await renderApp('/settings/contacts');
    await user.click(await screen.findByRole('button', { name: 'Synchroniser Nextcloud' }));
    expect(await screen.findByText('Synchronisé.')).toBeTruthy();
    expect(contactsMock.syncs).toEqual(['card-1']);
  });

  it('says so when a sync is already running', async () => {
    contactsMock.syncStatus = 409;
    const user = userEvent.setup();
    await renderApp('/settings/contacts');
    await user.click(await screen.findByRole('button', { name: 'Synchroniser Nextcloud' }));
    expect(await screen.findByText(/déjà en cours/)).toBeTruthy();
  });

  it('points to Comptes when there is no CardDAV account', async () => {
    contactsMock.accounts = [];
    contactsMock.books = [];
    await renderApp('/settings/contacts');
    const link = await screen.findByRole('link', { name: 'Comptes' });
    expect(link.getAttribute('href')).toBe('/settings/accounts');
  });

  it('shows an error when the books cannot be loaded', async () => {
    server.use(http.get('*/api/address-books', () => HttpResponse.json({ error: 'boom' }, { status: 500 })));
    await renderApp('/settings/contacts');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Impossible de charger/));
  });
});
