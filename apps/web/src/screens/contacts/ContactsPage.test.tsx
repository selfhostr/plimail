import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import * as cx from '../../mocks/contactsFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const sophie = cx.contacts[4]?.id as string;

async function openContacts(path = '/contacts') {
  const view = await renderApp(path);
  await screen.findByRole('link', { name: /Léa Dubois/ });
  return view;
}

describe('contacts screen', () => {
  it('lists the cards by letter with e-mail, phone and groups, and the groups in the left column', async () => {
    await openContacts();
    const list = screen.getByRole('region', { name: 'Liste des contacts' });
    const rows = within(list).getAllByRole('link');
    expect(rows.map((r) => r.querySelector('span:nth-child(2)')?.textContent)).toEqual([
      'Léa Dubois',
      'Lucas Favre',
      'Marc Rochat',
      'Mathieu',
      'Sarah Keller',
      'Sophie Martin',
    ]);
    const lea = rows[0]?.textContent ?? '';
    expect(lea).toContain('lea.dubois@exemple.ch');
    expect(lea).toContain('+41 78 555 12 34');
    expect(lea).toContain('Famille');
    const nav = screen.getByRole('navigation', { name: 'Contacts et groupes' });
    expect(within(nav).getByRole('link', { name: /Tous les contacts ?248/ })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: /Amis ?2/ })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: /Famille ?1/ })).toBeTruthy();
  });

  it('filters by the group of the URL', async () => {
    await renderApp('/contacts?group=Amis');
    await screen.findByRole('link', { name: /Sarah Keller/ });
    const list = screen.getByRole('region', { name: 'Liste des contacts' });
    expect(within(list).getAllByRole('link')).toHaveLength(2);
    expect(within(list).queryByRole('link', { name: /Léa/ })).toBeNull();
  });

  it('searches the list locally without calling the server again', async () => {
    let calls = 0;
    server.events.on('request:start', ({ request }) => {
      if (new URL(request.url).pathname.endsWith('/contacts')) calls++;
    });
    const user = userEvent.setup();
    await openContacts();
    const before = calls;
    await user.type(screen.getByRole('textbox', { name: 'Rechercher un contact' }), 'sarah');
    const list = screen.getByRole('region', { name: 'Liste des contacts' });
    expect(within(list).getAllByRole('link')).toHaveLength(1);
    await user.clear(screen.getByRole('textbox', { name: 'Rechercher un contact' }));
    await user.type(screen.getByRole('textbox', { name: 'Rechercher un contact' }), 'zzz');
    expect(screen.getByText('Aucun contact ne correspond.')).toBeTruthy();
    expect(calls).toBe(before);
    server.events.removeAllListeners();
  });

  it('has no card panel until a contact is chosen, and none again once it is closed', async () => {
    const user = userEvent.setup();
    const { router } = await openContacts();
    expect(screen.queryByRole('complementary', { name: 'Fiche contact' })).toBeNull();
    await user.click(screen.getByRole('link', { name: /Sophie Martin/ }));
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(within(card).getByRole('button', { name: 'Fermer la fiche' }));
    expect(screen.queryByRole('complementary', { name: 'Fiche contact' })).toBeNull();
    expect(router.state.location.href).toBe('/contacts');
  });

  it('opens the card named by the URL', async () => {
    await openContacts(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    expect(within(card).getByRole('heading', { name: 'Sophie Martin' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Sophie Martin/ }).getAttribute('aria-current')).toBe('page');
  });

  it('opens the card on a click and puts the contact in the URL', async () => {
    const user = userEvent.setup();
    const { router } = await openContacts();
    await user.click(screen.getByRole('link', { name: /Sophie Martin/ }));
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    expect(within(card).getByRole('heading', { name: 'Sophie Martin' })).toBeTruthy();
    expect(within(card).getByText('Graphiste, Atelier Lumen')).toBeTruthy();
    expect(within(card).getByText('+41 79 123 45 67')).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Écrire' }).getAttribute('href')).toBe(
      'mailto:sophie.martin@exemple.ch',
    );
    expect(within(card).getByText('Rue du Lac 12')).toBeTruthy();
    expect(within(card).getByText('14 mars 1991')).toBeTruthy();
    expect(router.state.location.search).toEqual({ c: sophie });
  });

  it('removes a group from a card with the etag it was read with', async () => {
    const bodies: unknown[] = [];
    server.use(
      http.put('*/api/address-books/contacts/:id', async ({ request, params }) => {
        const body = (await request.json()) as { categories: string[] };
        bodies.push([params.id, body]);
        const base = cx.contacts[4];
        return HttpResponse.json({
          ...cx.detailOf(sophie),
          ...base,
          categories: body.categories,
          etag: '"e5b"',
        });
      }),
    );
    const user = userEvent.setup();
    await openContacts(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(within(card).getByRole('button', { name: 'Retirer du groupe Club de foot' }));
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toEqual([sophie, { categories: ['Amis'], etag: '"e5"' }]);
    await waitFor(() => expect(within(card).queryByText('Club de foot')).toBeNull());
  });

  it('tells a conflict apart and offers no editing on a read-only book', async () => {
    server.use(
      http.put('*/api/address-books/contacts/:id', () =>
        HttpResponse.json({ error: 'changed', code: 'conflict' }, { status: 409 }),
      ),
    );
    const user = userEvent.setup();
    await openContacts(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(within(card).getByRole('button', { name: 'Retirer du groupe Amis' }));
    expect((await within(card).findByRole('alert')).textContent).toMatch(/a changé ailleurs/);
  });

  it('hides the edit controls of a read-only book', async () => {
    server.use(
      http.get('*/api/address-books', () => HttpResponse.json([{ ...cx.books[0], readOnly: true }])),
    );
    await openContacts(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    expect(within(card).getByText('Club de foot')).toBeTruthy();
    for (const name of ['Modifier', 'Supprimer', 'Ajouter aux favoris', 'Retirer du groupe Amis']) {
      expect(within(card).queryByRole('button', { name })).toBeNull();
    }
  });

  it('creates a group from the column, empty until a card holds it', async () => {
    const user = userEvent.setup();
    const { router } = await openContacts();
    await user.click(screen.getByRole('button', { name: 'Nouveau groupe' }));
    await user.type(screen.getByRole('textbox', { name: 'Nom du nouveau groupe' }), 'Voisins{Enter}');
    const nav = screen.getByRole('navigation', { name: 'Contacts et groupes' });
    expect(await within(nav).findByRole('link', { name: 'Voisins' })).toBeTruthy();
    await waitFor(() => expect(router.state.location.search).toEqual({ group: 'Voisins' }));
  });

  it('says so when the address books cannot be loaded', async () => {
    server.use(http.get('*/api/address-books', () => HttpResponse.json({ error: 'x' }, { status: 500 })));
    await renderApp('/contacts');
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
  });
});
