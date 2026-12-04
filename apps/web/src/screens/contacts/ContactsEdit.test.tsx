import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as cx from '../../mocks/contactsFixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const sophie = cx.contacts[4]?.id as string;

/** The page behind an open dialog is hidden from the accessibility tree, so a dialog is opened after loading. */
async function open(path = '/contacts', then?: string) {
  const view = await renderApp(path);
  await screen.findByRole('link', { name: /Léa Dubois/ });
  if (then) view.router.history.push(then);
  return view;
}

afterEach(() => vi.useRealTimers());

describe('creating and editing a contact', () => {
  it('opens the form on ?new=1, validates, and creates the card with every field', async () => {
    const user = userEvent.setup();
    const { router } = await open('/contacts', '/contacts?new=1');
    const form = await screen.findByRole('dialog', { name: 'Nouveau contact' });
    await user.click(within(form).getByRole('button', { name: 'Créer' }));
    expect(within(form).getByText('Donnez au moins un nom, une société ou un e-mail.')).toBeTruthy();

    await user.type(within(form).getByRole('textbox', { name: 'Prénom' }), 'Paul');
    await user.type(within(form).getByRole('textbox', { name: 'Nom' }), 'Durand');
    await user.type(within(form).getByRole('textbox', { name: 'Société' }), 'Durand SA');
    await user.type(within(form).getByLabelText('E-mails 1'), 'paul@durand.ch');
    await user.click(within(form).getByRole('button', { name: '+ E-mail' }));
    await user.type(within(form).getByLabelText('E-mails 2'), 'paul@perso.ch');
    await user.selectOptions(within(form).getByLabelText('Libellé e-mails 2'), 'home');
    await user.type(within(form).getByLabelText('Téléphones 1'), '+41 79 000 00 00');
    await user.type(within(form).getByRole('textbox', { name: 'Ville' }), 'Lausanne');
    await user.type(within(form).getByLabelText('Anniversaire'), '1985-06-02');
    await user.type(within(form).getByRole('textbox', { name: 'Notes' }), 'Voisin');
    await user.click(within(form).getByRole('button', { name: 'Créer' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const made = cx.contacts.find((c) => c.formattedName === 'Paul Durand');
    expect(made?.emails).toEqual([
      { value: 'paul@durand.ch', types: ['work'], pref: true },
      { value: 'paul@perso.ch', types: ['home'], pref: false },
    ]);
    expect(made?.organization).toBe('Durand SA');
    expect(cx.detailOf(made?.id as string)).toMatchObject({
      birthday: '1985-06-02',
      note: 'Voisin',
      addresses: [{ city: 'Lausanne' }],
    });
    await waitFor(() => expect(router.state.location.search).toEqual({ c: made?.id }));
    expect(await screen.findByText('Paul Durand ajouté.')).toBeTruthy();
  });

  it('opens the form from the Nouveau contact button of the left column', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('button', { name: 'Nouveau contact' }));
    expect(await screen.findByRole('dialog', { name: 'Nouveau contact' })).toBeTruthy();
  });

  it('edits a card under its etag and keeps what the form does not show', async () => {
    const bodies: Record<string, unknown>[] = [];
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'PUT') bodies.push(await request.clone().json());
    });
    const user = userEvent.setup();
    await open(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(await within(card).findByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: 'Modifier le contact' });
    const first = within(form).getByRole('textbox', { name: 'Prénom' }) as HTMLInputElement;
    await waitFor(() => expect(first.value).toBe('Sophie'));
    await user.clear(first);
    await user.type(first, 'Sofia');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bodies[0]).toMatchObject({ etag: '"e5"', formattedName: 'Sofia Martin' });
    // Only the fields that changed: the photo, birthday, address and note the screen holds are not sent back.
    expect(Object.keys(bodies[0] ?? {}).sort()).toEqual(['etag', 'formattedName', 'name']);
    expect(cx.detailOf(sophie).addresses?.[0]?.street).toBe('Rue du Lac 12');
    expect((await screen.findAllByText('Sofia Martin')).length).toBeGreaterThan(0);
    server.events.removeAllListeners();
  });

  it('tells a conflict apart in the form', async () => {
    server.use(
      http.put('*/api/address-books/contacts/:id', () =>
        HttpResponse.json({ error: 'changed', code: 'conflict' }, { status: 409 }),
      ),
    );
    const user = userEvent.setup();
    await open(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(await within(card).findByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: 'Modifier le contact' });
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    expect((await within(form).findAllByRole('alert'))[0]?.textContent).toMatch(/a changé ailleurs/);
  });

  it('makes a favourite and filters on the Favoris entry', async () => {
    const user = userEvent.setup();
    const { router } = await open(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(await within(card).findByRole('button', { name: 'Ajouter aux favoris' }));
    await waitFor(() =>
      expect(
        within(card).getByRole('button', { name: 'Retirer des favoris' }).getAttribute('aria-pressed'),
      ).toBe('true'),
    );
    expect(within(card).queryByText('Favoris')).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Contacts et groupes' });
    expect(within(nav).queryByRole('link', { name: /^Favoris/ })).toBeTruthy();
    await user.click(within(nav).getByRole('link', { name: /Favoris ?1/ }));
    await waitFor(() => expect(router.state.location.search).toMatchObject({ group: 'Favoris' }));
    const list = screen.getByRole('region', { name: 'Liste des contacts' });
    await waitFor(() => expect(within(list).getAllByRole('link')).toHaveLength(1));
  });
});

describe('deleting a contact', () => {
  it('asks first, deletes, and brings the card back on Annuler', async () => {
    const user = userEvent.setup();
    await open(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(await within(card).findByRole('button', { name: 'Supprimer' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Supprimer Sophie Martin ?' });
    expect(cx.has(sophie)).toBe(true);
    await user.click(within(ask).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(cx.has(sophie)).toBe(false));
    const toast = await screen.findByText('Sophie Martin supprimé.');
    await waitFor(() => expect(screen.queryByRole('link', { name: /Sophie Martin/ })).toBeNull());
    await user.click(within(toast.parentElement as HTMLElement).getByRole('button', { name: 'Annuler' }));
    expect(await screen.findByRole('link', { name: /Sophie Martin/ })).toBeTruthy();
    const back = cx.contacts.find((c) => c.formattedName === 'Sophie Martin');
    expect(back?.categories).toEqual(['Amis', 'Club de foot']);
    expect(cx.detailOf(back?.id as string).note).toBe('Rencontrée au club. Préfère les mails le matin.');
  });

  it('does nothing when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    await open(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(await within(card).findByRole('button', { name: 'Supprimer' }));
    const ask = await screen.findByRole('alertdialog');
    await user.click(within(ask).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(cx.has(sophie)).toBe(true);
  });

  it('reports a failed delete and keeps the card', async () => {
    server.use(
      http.delete('*/api/address-books/contacts/:id', () =>
        HttpResponse.json({ error: 'x' }, { status: 502 }),
      ),
    );
    const user = userEvent.setup();
    await open(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(await within(card).findByRole('button', { name: 'Supprimer' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Supprimer' }),
    );
    expect(await screen.findByText('La suppression a échoué.')).toBeTruthy();
    expect(cx.has(sophie)).toBe(true);
  });
});

describe('groups', () => {
  it('renames a group on every card that holds it', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/contacts?group=Amis');
    await screen.findByRole('link', { name: /Sarah Keller/ });
    await user.click(screen.getByRole('button', { name: 'Renommer le groupe' }));
    const form = await screen.findByRole('dialog', { name: 'Renommer le groupe' });
    const input = within(form).getByRole('textbox', { name: 'Nouveau nom du groupe' });
    await user.clear(input);
    await user.type(input, 'Copains{Enter}');
    await waitFor(() => expect(router.state.location.search).toEqual({ group: 'Copains' }));
    expect(cx.contacts.filter((c) => c.categories.includes('Copains'))).toHaveLength(2);
    expect(cx.contacts.some((c) => c.categories.includes('Amis'))).toBe(false);
    expect(cx.contacts[4]?.categories).toEqual(['Club de foot', 'Copains']);
  });

  it('deletes a group after a confirmation, keeping the cards', async () => {
    const user = userEvent.setup();
    await renderApp('/contacts?group=Amis');
    await user.click(await screen.findByRole('button', { name: 'Supprimer le groupe' }));
    expect(cx.contacts.some((c) => c.categories.includes('Amis'))).toBe(true);
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Supprimer le groupe' }),
    );
    await waitFor(() => expect(cx.contacts.some((c) => c.categories.includes('Amis'))).toBe(false));
    expect(cx.contacts).toHaveLength(6);
  });
});

describe('import and export', () => {
  it('imports a .vcf and reports what it took', async () => {
    const user = userEvent.setup();
    const { router } = await open('/contacts', '/contacts?import=1');
    const dialog = await screen.findByRole('dialog', { name: 'Importer des contacts' });
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'UID:new-1',
      'FN:Nina Roth',
      'EMAIL:nina@roth.ch',
      'END:VCARD',
      'BEGIN:VCARD',
      'VERSION:3.0',
      'UID:uid-1',
      'FN:Léa Dubois',
      'END:VCARD',
    ].join('\r\n');
    await user.upload(
      within(dialog).getByLabelText('Fichier vCard'),
      new File([vcf], 'contacts.vcf', { type: 'text/vcard' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Importer' }));
    expect(await screen.findByText('1 contact importé, 1 ignoré.')).toBeTruthy();
    expect(cx.contacts.some((c) => c.formattedName === 'Nina Roth')).toBe(true);
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(await screen.findByRole('link', { name: /Nina Roth/ })).toBeTruthy();
  });

  it('refuses a file that is not a vCard', async () => {
    const user = userEvent.setup();
    await open('/contacts', '/contacts?import=1');
    const dialog = await screen.findByRole('dialog', { name: 'Importer des contacts' });
    await user.upload(within(dialog).getByLabelText('Fichier vCard'), new File(['hello'], 'x.vcf'));
    await user.click(within(dialog).getByRole('button', { name: 'Importer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/pas une vCard valide/);
  });

  it('exports the books as one .vcf', async () => {
    let saved: Blob | undefined;
    URL.createObjectURL = (b: Blob | MediaSource) => {
      saved = b as Blob;
      return 'blob:x';
    };
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = () => {};
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('button', { name: 'Exporter' }));
    expect(await screen.findByText('6 contacts exportés.')).toBeTruthy();
    expect(await saved?.text()).toContain('FN:Sophie Martin');
  });
});

describe('duplicates', () => {
  it('previews the merge of two cards sharing an e-mail, then merges them', async () => {
    cx.createContact(cx.books[0]?.id as string, {
      formattedName: 'S. Martin',
      emails: [
        { value: 'SOPHIE.MARTIN@exemple.ch', types: ['home'], pref: true },
        { value: 'sophie@atelier.ch', types: ['work'], pref: false },
      ],
      phones: [{ value: '+41 21 000 00 00', types: ['work'], pref: true }],
      categories: ['Atelier'],
      note: 'Double',
    });
    const user = userEvent.setup();
    await open();
    await user.click(await screen.findByRole('button', { name: '1 doublon' }));
    const dialog = await screen.findByRole('dialog', { name: 'Fusionner les doublons' });
    const set = await within(dialog).findByRole('region', { name: 'Même e-mail : sophie.martin@exemple.ch' });
    await within(set).findByText('Fiches retirées');
    expect(within(set).getAllByText('sophie@atelier.ch').length).toBe(2);
    expect(within(set).getByText('Amis, Club de foot, Atelier')).toBeTruthy();
    expect(cx.contacts).toHaveLength(7);

    await user.click(within(set).getByRole('button', { name: /Fusionner/ }));
    await waitFor(() => expect(cx.contacts).toHaveLength(6));
    const merged = cx.contacts.find((c) => c.emails.some((e) => e.value === 'sophie@atelier.ch'));
    expect(merged?.phones.map((p) => p.value).sort()).toEqual(['+41 21 000 00 00', '+41 79 123 45 67']);
    expect(merged?.categories).toEqual(['Amis', 'Club de foot', 'Atelier']);
    expect(cx.detailOf(merged?.id as string).note).toMatch(/Rencontrée au club[\s\S]*Double/);
  });

  it('offers no merge button without duplicates', async () => {
    await open();
    expect(screen.queryByRole('button', { name: /doublon/ })).toBeNull();
  });
});

describe('from a card', () => {
  it('opens the composition and the mail search with the address', async () => {
    const user = userEvent.setup();
    const { router } = await open(`/contacts?c=${sophie}`);
    const card = await screen.findByRole('complementary', { name: 'Fiche contact' });
    await user.click(within(card).getByRole('button', { name: 'Voir les mails' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    expect(router.state.location.href).toContain('q=from%3Asophie.martin%40exemple.ch');
  });
});
