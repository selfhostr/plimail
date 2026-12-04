import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { preferencePatches, resetPreferences } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

let lists: URL[] = [];

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});
beforeEach(() => {
  lists = [];
  server.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/api/mail/messages') lists.push(url);
  });
});
afterEach(() => {
  resetPreferences();
  server.events.removeAllListeners();
});

describe('sort menu', () => {
  it('sorts the folder by sender: the list is asked again in that order and the choice is saved', async () => {
    await renderApp('/mail');
    await waitFor(() => expect(lists.length).toBeGreaterThan(0));
    expect(lists.at(-1)?.searchParams.get('sort')).toBeNull();

    await userEvent.click(await screen.findByRole('button', { name: 'Options de la liste' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Expéditeur' }));

    await waitFor(() =>
      expect(preferencePatches.at(-1)).toEqual({
        listSort: { 'all:INBOX': { sort: 'from', dir: 'asc', starredFirst: false } },
      }),
    );
    await waitFor(() => expect(lists.at(-1)?.searchParams.get('sort')).toBe('from'));
    expect(lists.at(-1)?.searchParams.get('dir')).toBe('asc');
    expect(
      await screen.findByRole('button', { name: /^Options de la liste, tri : Expéditeur, A à Z/ }),
    ).toBeTruthy();
  });

  it('puts the starred first, and goes back to the default order', async () => {
    await renderApp('/mail');
    await userEvent.click(await screen.findByRole('button', { name: 'Options de la liste' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Suivis en premier' }));
    await waitFor(() => expect(lists.at(-1)?.searchParams.get('starredFirst')).toBe('true'));

    await userEvent.click(await screen.findByRole('button', { name: /^Options de la liste, tri : / }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Ordre par défaut' }));
    await waitFor(() => expect(preferencePatches.at(-1)).toEqual({ listSort: {} }));
    expect(await screen.findByRole('button', { name: 'Options de la liste' })).toBeTruthy();
  });

  it('selects every listed row', async () => {
    await renderApp('/mail');
    await userEvent.click(await screen.findByRole('button', { name: 'Options de la liste' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Tout sélectionner' }));
    expect(await screen.findByRole('toolbar', { name: /sélection/i })).toBeTruthy();
  });

  it('marks the whole folder of an account read after asking, one call per inbox in the unified list', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post('*/api/mail/mark-all-read', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ok: true });
      }),
    );
    await renderApp('/mail');
    await userEvent.click(await screen.findByRole('button', { name: 'Options de la liste' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Tout marquer comme lu' }));
    expect(bodies).toEqual([]);
    await userEvent.click(await screen.findByRole('button', { name: 'Marquer comme lus' }));
    await waitFor(() => expect(bodies.length).toBeGreaterThan(0));
    for (const b of bodies) expect(b).toMatchObject({ folder: 'INBOX' });
    expect(await screen.findByText('Mails marqués comme lus.')).toBeTruthy();
  });

  it('is not offered while searching', async () => {
    await renderApp('/mail?q=banque');
    await within(screen.getByRole('region', { name: 'Liste des mails' }))
      .findByText(/résultat|Aucun|banque/i)
      .catch(() => {});
    expect(screen.queryByRole('button', { name: 'Options de la liste' })).toBeNull();
  });
});
