import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { server } from '../../mocks/server.ts';
import {
  resetSignaturesMocks,
  signatureAccountHandlers,
  signatureAccounts,
  signaturesHandlers,
  signatureWorkId,
} from '../../mocks/settings/signatures.ts';
import { findNestedDialog, nestedDialog } from '../../test/dialogs.ts';
import { renderApp } from '../../test/renderApp.tsx';

// This section's mock server answers before the app-wide one (which other screens share).
beforeEach(() => server.use(...signaturesHandlers));

// jsdom lays nothing out; ProseMirror asks for the caret's coordinates after each change.
beforeAll(() => {
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = empty;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  document.elementFromPoint = () => null;
});

beforeEach(() => {
  resetSignaturesMocks();
  // The accounts of this section win over any other section's own mock of the same routes.
  server.use(...signatureAccountHandlers);
});

async function open() {
  const user = userEvent.setup();
  await renderApp('/settings/signatures');
  const library = await screen.findByRole('region', { name: 'Signatures' });
  await within(library).findByText('Travail');
  return { user, library };
}

async function rowMenu(user: ReturnType<typeof userEvent.setup>, name: string, item: string) {
  await user.click(screen.getByRole('button', { name: `Plus d'actions : ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

describe('Réglages > Signatures: bibliothèque', () => {
  it('lists each signature with a plain text preview, never its HTML', async () => {
    const { library } = await open();
    const list = within(library).getByRole('list', { name: 'Signatures' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain('Perso');
    expect(rows[0]?.textContent).toContain('Noé À bientôt');
    expect(rows[1]?.textContent).toContain('Noé Martin selfhostr');
    expect(list.querySelector('p, strong')).toBeNull();
    expect(rows[0]?.textContent).toContain('Utilisée par 1');
    expect(rows[1]?.textContent).toContain('Inutilisée');
  });

  it('shows an error when the library cannot be loaded', async () => {
    server.use(http.get('*/api/signatures', () => HttpResponse.json({ error: 'x' }, { status: 500 })));
    await renderApp('/settings/signatures');
    const library = await screen.findByRole('region', { name: 'Signatures' });
    expect((await within(library).findByRole('alert')).textContent).toContain('Impossible de charger');
  });

  it('creates a signature with the editor and sends its HTML', async () => {
    const { user, library } = await open();
    await user.click(within(library).getByRole('button', { name: 'Nouvelle signature' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle signature' });
    expect(within(dialog).getByRole('button', { name: 'Créer' })).toHaveProperty('disabled', true);
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom' }), 'Vacances');
    const editor = within(dialog).getByRole('textbox', { name: 'Contenu de la signature' });
    await user.click(editor);
    await user.keyboard('Au soleil');
    await waitFor(() => expect(editor.textContent).toBe('Au soleil'));
    await user.click(within(dialog).getByRole('button', { name: 'Gras' }));
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    const row = (await within(library).findByText('Vacances')).closest('li');
    expect(row?.textContent).toContain('Au soleil');
  });

  it('edits the content of a signature', async () => {
    const { user, library } = await open();
    await rowMenu(user, 'Perso', 'Modifier');
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la signature' });
    const editor = within(dialog).getByRole('textbox', { name: 'Contenu de la signature' });
    expect(editor.textContent).toContain('À bientôt');
    await user.click(editor);
    await user.keyboard('merci ');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    await waitFor(() => expect(within(library).getByText(/merci.*À bientôt/)).toBeTruthy());
  });

  it('warns before an edit would drop what the editor cannot keep', async () => {
    server.use(
      http.get('*/api/signatures', () =>
        HttpResponse.json([
          {
            id: signatureWorkId,
            name: 'Logo',
            html: '<table><tr><td>Logo</td></tr></table>',
            created_at: '2026-11-01T09:00:00.000Z',
            updated_at: '2026-11-01T09:00:00.000Z',
          },
        ]),
      ),
    );
    const user = userEvent.setup();
    await renderApp('/settings/signatures');
    await screen.findAllByText('Logo');
    await rowMenu(user, 'Logo', 'Modifier');
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la signature' });
    expect(dialog.textContent).toContain('ne sait pas garder');
  });

  it('inserts an uploaded image, saves it by its server path and shows it in the library', async () => {
    const { user, library } = await open();
    await rowMenu(user, 'Travail', 'Modifier');
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la signature' });
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.accept).toBe('image/png,image/jpeg,image/gif,image/webp');
    const logo = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' });
    await user.upload(input, logo);
    const editor = within(dialog).getByRole('textbox', { name: 'Contenu de la signature' });
    await waitFor(() => expect(editor.querySelector('img[src]')).not.toBeNull());
    const img = editor.querySelector('img[src]') as HTMLImageElement;
    expect(img.getAttribute('src')).toMatch(/^\/api\/signature-images\/[0-9a-f-]{36}$/);
    // 640 px wide: it goes in at 300.
    expect(img.getAttribute('width')).toBe('300');
    expect(dialog.textContent).not.toContain('ne sait pas garder');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    const row = (await within(library).findByText('Travail')).closest('li') as HTMLElement;
    await waitFor(() => expect(row.querySelector('img')?.getAttribute('src')).toBe(img.getAttribute('src')));
  });

  it('says in French why an image was refused, and inserts nothing', async () => {
    server.use(
      http.post('*/api/signature-images', () =>
        HttpResponse.json({ error: 'The image may be at most 5 MB' }, { status: 413 }),
      ),
    );
    const { user } = await open();
    await rowMenu(user, 'Perso', 'Modifier');
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la signature' });
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File([new Uint8Array(8)], 'big.jpg', { type: 'image/jpeg' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain("L'image est trop lourde");
    const editor = within(dialog).getByRole('textbox', { name: 'Contenu de la signature' });
    expect(editor.querySelector('img[src]')).toBeNull();
  });

  it('keeps an uploaded image of a stored signature without the lossy warning', async () => {
    const src = '/api/signature-images/0f8fad5b-d9cb-469f-a165-70867728950e';
    server.use(
      http.get('*/api/signatures', () =>
        HttpResponse.json([
          {
            id: signatureWorkId,
            name: 'Logo',
            html: `<p>Noé <img src="${src}" alt="logo" width="120"></p>`,
            created_at: '2026-11-01T09:00:00.000Z',
            updated_at: '2026-11-01T09:00:00.000Z',
          },
        ]),
      ),
    );
    const user = userEvent.setup();
    await renderApp('/settings/signatures');
    await screen.findAllByText('Logo');
    const row = screen.getAllByText('Logo')[0]?.closest('li') as HTMLElement;
    expect(row.querySelector('img')?.getAttribute('src')).toBe(src);
    await rowMenu(user, 'Logo', 'Modifier');
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la signature' });
    expect(dialog.textContent).not.toContain('ne sait pas garder');
    const editor = within(dialog).getByRole('textbox', { name: 'Contenu de la signature' });
    expect(editor.querySelector('img[src]')?.getAttribute('src')).toBe(src);
  });

  it('shows the data: and https images of a stored signature in the editor and saves them back', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    const https = 'https://cdn.example.test/logo.png';
    server.use(
      http.get('*/api/signatures', () =>
        HttpResponse.json([
          {
            id: signatureWorkId,
            name: 'Importée',
            html: `<p>Noé <img src="${png}" alt="a"><img src="${https}" alt="b"></p>`,
            created_at: '2026-11-01T09:00:00.000Z',
            updated_at: '2026-11-01T09:00:00.000Z',
          },
        ]),
      ),
    );
    const user = userEvent.setup();
    await renderApp('/settings/signatures');
    await screen.findAllByText('Importée');
    await rowMenu(user, 'Importée', 'Modifier');
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la signature' });
    expect(dialog.textContent).not.toContain('ne sait pas garder');
    const editor = within(dialog).getByRole('textbox', { name: 'Contenu de la signature' });
    expect(
      [...editor.querySelectorAll('img:not(.ProseMirror-separator)')].map((i) => i.getAttribute('src')),
    ).toEqual([png, https]);
  });

  it('does not load an SVG data: image into the editor', async () => {
    const svg = 'data:image/svg+xml;base64,PHN2Zy8+';
    server.use(
      http.get('*/api/signatures', () =>
        HttpResponse.json([
          {
            id: signatureWorkId,
            name: 'Vectorielle',
            html: `<p>Noé <img src="${svg}" alt="a"></p>`,
            created_at: '2026-11-01T09:00:00.000Z',
            updated_at: '2026-11-01T09:00:00.000Z',
          },
        ]),
      ),
    );
    const user = userEvent.setup();
    await renderApp('/settings/signatures');
    await screen.findAllByText('Vectorielle');
    await rowMenu(user, 'Vectorielle', 'Modifier');
    const dialog = await screen.findByRole('dialog', { name: 'Modifier la signature' });
    const editor = within(dialog).getByRole('textbox', { name: 'Contenu de la signature' });
    expect(editor.querySelector('img:not(.ProseMirror-separator)')).toBeNull();
    expect(dialog.textContent).toContain('ne sait pas garder');
  });

  it('renames a signature without touching its content', async () => {
    const { user, library } = await open();
    await rowMenu(user, 'Travail', 'Renommer');
    const dialog = await screen.findByRole('dialog', { name: 'Renommer la signature' });
    expect(within(dialog).queryByRole('textbox', { name: 'Contenu de la signature' })).toBeNull();
    const name = within(dialog).getByRole('textbox', { name: 'Nom' });
    await user.clear(name);
    await user.type(name, 'Bureau');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(nestedDialog()).toBeNull());
    const row = (await within(library).findByText('Bureau')).closest('li');
    expect(row?.textContent).toContain('Noé Martin selfhostr');
  });

  it('asks before deleting, names who uses the signature, and unassigns them', async () => {
    const { user, library } = await open();
    await rowMenu(user, 'Perso', 'Supprimer');
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Perso');
    expect(dialog.textContent).toContain('utilisée par Perso');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(within(library).getByText('Perso')).toBeTruthy();
    expect(signatureAccounts()[0]?.signature_id).not.toBeNull();

    await rowMenu(user, 'Perso', 'Supprimer');
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Supprimer' }),
    );
    await waitFor(() => expect(within(library).queryByText('Perso')).toBeNull());
    const select = await screen.findByRole('combobox', { name: 'Signature de Perso' });
    await waitFor(() => expect((select as HTMLSelectElement).value).toBe(''));
  });

  it('says so when the 100 signature limit is reached', async () => {
    server.use(
      http.post('*/api/signatures', () =>
        HttpResponse.json({ error: 'You can keep at most 100 signatures' }, { status: 409 }),
      ),
    );
    const { user, library } = await open();
    await user.click(within(library).getByRole('button', { name: 'Nouvelle signature' }));
    const dialog = await findNestedDialog();
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom' }), 'Une de trop');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('100 signatures');
  });
});

describe('Réglages > Signatures: par compte et par identité', () => {
  it('shows each account and identity with its signature', async () => {
    await open();
    const perso = await screen.findByRole('group', { name: 'Perso' });
    expect(within(perso).getByRole('combobox', { name: 'Signature de Perso' })).toHaveProperty(
      'value',
      signatureAccounts()[0]?.signature_id,
    );
    expect(within(perso).getByRole('combobox', { name: 'Signature de noe@asso.test' })).toHaveProperty(
      'value',
      '',
    );
    expect(screen.getByRole('combobox', { name: 'Signature de Gmail' })).toHaveProperty('value', '');
  });

  it('assigns a signature to an account', async () => {
    const { user } = await open();
    const select = await screen.findByRole('combobox', { name: 'Signature de selfhostr' });
    await user.selectOptions(select, 'Travail');
    await waitFor(() => expect(signatureAccounts()[1]?.signature_id).toBe(signatureWorkId));
    await waitFor(() => expect(select).toHaveProperty('value', signatureWorkId));
  });

  it('assigns a signature to an identity, and none to take the account one', async () => {
    const { user } = await open();
    const select = await screen.findByRole('combobox', { name: 'Signature de noe@asso.test' });
    expect(within(select).getByRole('option', { name: 'Celle du compte' })).toBeTruthy();
    await user.selectOptions(select, 'Travail');
    await waitFor(() => expect(signatureAccounts()[0]?.aliases[0]?.signature_id).toBe(signatureWorkId));
    await user.selectOptions(select, 'Celle du compte');
    await waitFor(() => expect(signatureAccounts()[0]?.aliases[0]?.signature_id).toBeNull());
  });

  it('removes the signature of an account with « Aucune »', async () => {
    const { user } = await open();
    const select = await screen.findByRole('combobox', { name: 'Signature de Perso' });
    await user.selectOptions(select, 'Aucune');
    await waitFor(() => expect(signatureAccounts()[0]?.signature_id).toBeNull());
  });

  it('turns the signature on or off per account', async () => {
    const { user } = await open();
    const on = await screen.findByRole('switch', { name: 'Ajouter la signature, Perso' });
    expect(on).toHaveProperty('checked', true);
    await user.click(on);
    await waitFor(() => expect(signatureAccounts()[0]?.signature_enabled).toBe(false));
  });

  it('turns the signature on with the first one chosen for an account, and lets it be turned off', async () => {
    const { user } = await open();
    const select = await screen.findByRole('combobox', { name: 'Signature de selfhostr' });
    const name = 'Ajouter la signature, selfhostr';
    expect(signatureAccounts()[1]?.signature_enabled).toBe(false);
    expect(screen.queryByRole('switch', { name })).toBeNull();
    await user.selectOptions(select, 'Travail');
    const on = await screen.findByRole('switch', { name });
    await waitFor(() => expect(on).toHaveProperty('checked', true));
    expect(signatureAccounts()[1]?.signature_enabled).toBe(true);
    await user.click(on);
    await waitFor(() => expect(signatureAccounts()[1]?.signature_enabled).toBe(false));
    // It has a signature now: another choice leaves the switch as it is.
    await user.selectOptions(select, 'Perso');
    await waitFor(() => expect(signatureAccounts()[1]?.signature_id).not.toBe(signatureWorkId));
    expect(signatureAccounts()[1]?.signature_enabled).toBe(false);
    expect(on).toHaveProperty('checked', false);
  });

  it('shows an error when the assignment fails', async () => {
    server.use(
      http.put('*/api/signatures/assignment', () => HttpResponse.json({ error: 'x' }, { status: 500 })),
    );
    const { user } = await open();
    await user.selectOptions(
      await screen.findByRole('combobox', { name: 'Signature de selfhostr' }),
      'Travail',
    );
    expect((await screen.findByRole('alert')).textContent).toContain('Impossible de changer la signature');
  });
});
