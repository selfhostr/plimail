import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { seedContactGroup } from '../../mocks/contactGroups.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const row = (n: number, name: string, email: string, auto = false) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  uid: `u${n}`,
  display_name: name,
  first_name: name.split(' ')[0] ?? null,
  last_name: name.split(' ')[1] ?? null,
  primary_email: email,
  emails: [{ value: email, primary: true }],
  phones: [],
  organization: null,
  notes: null,
  is_auto: auto,
  send_count: 0,
  last_sent: null,
  etag: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  has_contact_photo: false,
});

const mine = [row(1, 'Zoé Perret', 'zoe@perret.ch'), row(2, 'Yann Collet', 'yann@collet.ch')];
const collected = [row(3, 'Xavier Auto', 'xavier@auto.ch', true)];

/** The contacts of the app, served 2 at a time so that the paging is exercised. */
function serve(all: ReturnType<typeof row>[], calls: URL[] = []) {
  server.use(
    // No CardDAV account: the contacts of the app are all there is.
    http.get('*/api/address-books', () => HttpResponse.json([])),
    http.get('*/api/contacts', ({ request }) => {
      const url = new URL(request.url);
      calls.push(url);
      const offset = Number(url.searchParams.get('offset') ?? 0);
      return HttpResponse.json({ contacts: all.slice(offset, offset + 2), total: all.length });
    }),
  );
}

describe('the contacts of the app on the contacts screen', () => {
  it('lists them with the collected ones in their own book, and filters by book', async () => {
    const user = userEvent.setup();
    serve([...mine, ...collected]);
    await renderApp('/contacts');
    await screen.findByRole('link', { name: /Zoé Perret/ });
    const list = screen.getByRole('region', { name: 'Liste des contacts' });
    expect(within(list).getByRole('link', { name: /Xavier Auto/ })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Contacts et groupes' });
    await user.click(within(nav).getByRole('link', { name: /Collectés automatiquement ?1/ }));
    await waitFor(() => expect(within(list).queryByRole('link', { name: /Zoé Perret/ })).toBeNull());
    expect(within(list).getByRole('link', { name: /Xavier Auto/ })).toBeTruthy();
  });

  it('reads the detail, edits and deletes a contact through contacts.*', async () => {
    const user = userEvent.setup();
    serve(mine);
    const seen: string[] = [];
    server.use(
      http.get('*/api/contacts/:id', ({ params }) =>
        HttpResponse.json({ ...mine[0], id: params.id, photo_data: null, vcard: null }),
      ),
      http.patch('*/api/contacts/:id', async ({ request, params }) => {
        seen.push(`PATCH ${params.id} ${JSON.stringify(await request.json())}`);
        return HttpResponse.json({ ...mine[0], display_name: 'Zoé Nouvelle' });
      }),
      http.delete('*/api/contacts/:id', ({ params }) => {
        seen.push(`DELETE ${params.id}`);
        return HttpResponse.json({ ok: true });
      }),
    );
    const { router } = await renderApp('/contacts');
    await user.click(await screen.findByRole('link', { name: /Zoé Perret/ }));
    expect((await screen.findAllByText('zoe@perret.ch')).length).toBeGreaterThan(0);
    expect(router.state.location.search.c).toBe(`local:${mine[0]?.id}`);

    await user.click(await screen.findByRole('button', { name: /Modifier/ }));
    const form = await screen.findByRole('dialog');
    const given = within(form).getByRole('textbox', { name: 'Prénom' });
    await user.clear(given);
    await user.type(given, 'Nouvelle');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(seen.some((x) => x.startsWith(`PATCH ${mine[0]?.id} `))).toBe(true));
    expect(seen[0]).toContain('"firstName":"Nouvelle"');

    await user.click(await screen.findByRole('button', { name: /Supprimer/ }));
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(seen).toContain(`DELETE ${mine[0]?.id}`));
  });

  it('creates a contact in the local book when no address book exists', async () => {
    const user = userEvent.setup();
    serve(mine);
    let body: unknown;
    server.use(
      http.post('*/api/contacts', async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(row(9, 'Paul Durand', 'paul@durand.ch'), { status: 201 });
      }),
    );
    await renderApp('/contacts?new=1');
    const form = await screen.findByRole('dialog', { name: 'Nouveau contact' });
    await user.type(within(form).getByRole('textbox', { name: 'Prénom' }), 'Paul');
    await user.type(within(form).getByLabelText('E-mails 1'), 'paul@durand.ch');
    await user.click(within(form).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(body).toMatchObject({ firstName: 'Paul' }));
  });

  it('pages through the whole list', async () => {
    const calls: URL[] = [];
    serve([...mine, ...collected], calls);
    await renderApp('/contacts');
    await screen.findByRole('link', { name: /Xavier Auto/ });
    expect(calls.map((u) => u.searchParams.get('offset'))).toContain('2');
  });
  it('shows the groups of the server on the contacts of the app and filters by them', async () => {
    seedContactGroup('Voisins', [mine[0]?.id as string]);
    seedContactGroup('Vide');
    serve([...mine, ...collected]);
    const user = userEvent.setup();
    await renderApp('/contacts');
    const nav = screen.getByRole('navigation', { name: 'Contacts et groupes' });
    expect(await within(nav).findByRole('link', { name: /Voisins ?1/ })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: /Vide/ })).toBeTruthy();
    const list = screen.getByRole('region', { name: 'Liste des contacts' });
    await user.click(within(nav).getByRole('link', { name: /Voisins/ }));
    await waitFor(() => expect(within(list).queryByRole('link', { name: /Yann Collet/ })).toBeNull());
    expect(within(list).getByRole('link', { name: /Zoé Perret/ })).toBeTruthy();
  });

  it('puts a contact of the app in a new group and takes it out again', async () => {
    serve(mine);
    server.use(
      http.get('*/api/contacts/:id', ({ params }) =>
        HttpResponse.json({ ...mine[0], id: params.id, photo_data: null, vcard: null }),
      ),
    );
    const seen: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method !== 'GET' && request.url.includes('/api/contact-groups')) {
        seen.push(`${request.method} ${new URL(request.url).pathname}`);
      }
    });
    const user = userEvent.setup();
    await renderApp(`/contacts?c=local:${mine[0]?.id}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(await within(card).findByRole('button', { name: '+ Groupe' }));
    await user.type(within(card).getByRole('combobox', { name: 'Ajouter à un groupe' }), 'Voisins{Enter}');
    expect(await within(card).findByText('Voisins')).toBeTruthy();
    expect(within(card).queryByRole('alert')).toBeNull();
    expect(seen[0]).toBe('POST /api/contact-groups');
    expect(seen[1]).toMatch(/^POST \/api\/contact-groups\/[^/]+\/members$/);

    await user.click(within(card).getByRole('button', { name: 'Retirer du groupe Voisins' }));
    await waitFor(() => expect(within(card).queryByText('Voisins')).toBeNull());
    expect(seen.at(-1)).toMatch(/^DELETE \/api\/contact-groups\/[^/]+\/members\/[^/]+$/);
    server.events.removeAllListeners('request:start');
  });

  it('renames and deletes a group of the app in one call each', async () => {
    seedContactGroup('Voisins', [mine[0]?.id as string]);
    serve(mine);
    const user = userEvent.setup();
    const { router } = await renderApp('/contacts?group=Voisins');
    await user.click(await screen.findByRole('button', { name: 'Renommer le groupe' }));
    const form = await screen.findByRole('dialog', { name: 'Renommer le groupe' });
    const input = within(form).getByRole('textbox', { name: 'Nouveau nom du groupe' });
    await user.clear(input);
    await user.type(input, 'Quartier{Enter}');
    await waitFor(() => expect(router.state.location.search).toEqual({ group: 'Quartier' }));
    const nav = screen.getByRole('navigation', { name: 'Contacts et groupes' });
    expect(await within(nav).findByRole('link', { name: /Quartier ?1/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Supprimer le groupe' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Supprimer le groupe' }),
    );
    await waitFor(() => expect(within(nav).queryByRole('link', { name: /Quartier/ })).toBeNull());
    expect(await screen.findByRole('link', { name: /Zoé Perret/ })).toBeTruthy();
  });
});
