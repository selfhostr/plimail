// Offline: flag changes wait in a visible queue and go out when the network is back; archive, move and
// delete are refused with a message; a queued change the server refuses is said, never dropped.
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { id } from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { flagQueue } from '../../offline/offline.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { resetFaviconCache } from './Favicon.tsx';

const bank = id(7101);
const recraft = id(7103);
let calls: string[] = [];
let online = true;

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  calls = [];
  server.events.on('request:start', ({ request }) => {
    calls.push(`${request.method} ${new URL(request.url).pathname}`);
  });
});
afterEach(() => {
  // TanStack Query listens to these events too: leave it online for the next test.
  network(true);
  server.events.removeAllListeners();
  resetFaviconCache();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function network(up: boolean) {
  online = up;
  act(() => {
    window.dispatchEvent(new Event(up ? 'online' : 'offline'));
  });
}

function list() {
  return screen.getByRole('region', { name: 'Liste des mails' });
}

function row(name: RegExp) {
  return within(list())
    .findByRole('link', { name })
    .then((l) => l.closest('[data-row]') as HTMLElement);
}

describe('offline', () => {
  it('keeps a flag change for the network, says how many wait, and sends it when the network is back', async () => {
    await renderApp('/mail');
    const recraftRow = await row(/^Recraft,/);
    network(false);
    expect(await screen.findByText('Hors ligne')).toBeTruthy();

    await userEvent.click(within(recraftRow).getByRole('button', { name: 'Suivre ce mail' }));
    expect(
      within(recraftRow).getByRole('button', { name: 'Suivre ce mail' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(await screen.findByText('· 1 action en attente')).toBeTruthy();
    expect(calls.some((c) => c.startsWith('PATCH'))).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();

    network(true);
    await waitFor(() => expect(calls).toContain(`PATCH /api/mail/messages/${recraft}/star`));
    await waitFor(() => expect(flagQueue().list()).toEqual([]));
    expect(screen.queryByText('Hors ligne')).toBeNull();
  });

  it('refuses to archive offline, says so, and leaves the message where it is', async () => {
    const { router } = await renderApp(`/mail?m=${bank}`);
    const reading = screen.getByRole('region', { name: 'Lecture' });
    const archive = await within(reading).findByRole('button', { name: 'Archiver' });
    network(false);
    await userEvent.click(archive);
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Hors ligne : archiver, déplacer, supprimer et mettre de côté demandent le réseau. Rien n'a été fait.",
    );
    expect(router.state.location.search).toEqual({ m: bank });
    expect(await row(/^Banque Raiffeisen,/)).toBeTruthy();
    expect(calls.some((c) => c.includes('bulk-archive') || c.startsWith('DELETE'))).toBe(false);
    expect(
      flagQueue()
        .list()
        .some((i) => i.messageId === bank && i.flag === 'read'),
    ).toBe(false);
  });

  it('says so when the server refuses a queued change, until it is closed', async () => {
    server.use(
      http.patch('*/api/mail/messages/:id/star', () =>
        HttpResponse.json({ error: 'Message not found' }, { status: 404 }),
      ),
    );
    await renderApp('/mail');
    const recraftRow = await row(/^Recraft,/);
    network(false);
    await userEvent.click(within(recraftRow).getByRole('button', { name: 'Suivre ce mail' }));
    network(true);
    const alert = await screen.findByText(
      "Une action en attente (suivre) n'a pas pu être faite : le mail n'existe plus.",
    );
    const line = alert.closest('[role="alert"]') as HTMLElement;
    await userEvent.click(within(line).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByText(/Une action en attente/)).toBeNull();
  });

  it('keeps a change whose request lost the network, instead of undoing it', async () => {
    server.use(http.patch('*/api/mail/messages/:id/star', () => HttpResponse.error()));
    await renderApp('/mail');
    const recraftRow = await row(/^Recraft,/);
    await userEvent.click(within(recraftRow).getByRole('button', { name: 'Suivre ce mail' }));
    await waitFor(() =>
      expect(
        flagQueue()
          .list()
          .map((i) => i.key),
      ).toEqual([`${recraft}:starred`]),
    );
    expect(
      within(recraftRow).getByRole('button', { name: 'Suivre ce mail' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await screen.findByText('Envoi de 1 action en attente…')).toBeTruthy();
  });
});
