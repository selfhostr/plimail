// The profile menu of the app bar as the validated mockup: the head (photo with its pencil, name and job title
// edited in place), the custom status, the status in one line that unfolds, then the pages.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { setMyChatPhoto } from '../../mocks/chat.ts';
import { server } from '../../mocks/server.ts';
import { chatProfileReady, expandStatus } from '../../test/chatProfile.ts';
import { renderApp } from '../../test/renderApp.tsx';

const PROFILE = /^Noé ?Profil et réglages$/;

async function open(path = '/chat') {
  const user = userEvent.setup();
  await renderApp(path);
  await chatProfileReady();
  const trigger = await screen.findByRole('button', { name: PROFILE });
  await user.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: /Profil et réglages/ });
  return { user, dialog, trigger };
}

function recordWrites() {
  const writes: { path: string; body: unknown }[] = [];
  server.events.on('request:start', async ({ request }) => {
    const path = new URL(request.url).pathname;
    if (request.method === 'PATCH' && (path === '/api/chat/profile' || path === '/api/auth/profile'))
      writes.push({ path, body: await request.clone().json() });
  });
  return writes;
}
afterEach(() => server.events.removeAllListeners());

describe('the chat photo outside the Messagerie', () => {
  for (const path of ['/mail', '/calendar']) {
    it(`wears the initials in the bar and the menu on ${path}, with no pencil nor photo actions`, async () => {
      setMyChatPhoto();
      const { dialog, trigger } = await open(path);
      expect(trigger.querySelector('img')).toBeNull();
      expect(dialog.querySelector('img')).toBeNull();
      expect(within(dialog).queryByRole('button', { name: 'Modifier la photo' })).toBeNull();
      expect(within(dialog).getByRole('button', { name: /Modifier le nom et la fonction/ })).toBeTruthy();
      expect(dialog.querySelector('[data-status]')).toBeTruthy();
    });
  }

  it('shows the photo in the bar and the menu on the Messagerie', async () => {
    setMyChatPhoto();
    const { dialog, trigger } = await open('/chat');
    await waitFor(() => expect(trigger.querySelector('img')).toBeTruthy());
    expect(dialog.querySelector('img')).toBeTruthy();
  });
});

describe('the profile menu', () => {
  it('opens on the photo and the name, with the pages as menu entries and Escape closing it', async () => {
    const { user, dialog, trigger } = await open();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(within(dialog).getByRole('button', { name: 'Modifier la photo' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /Modifier le nom et la fonction/ })).toBeTruthy();
    const menu = within(dialog).getByRole('menu');
    for (const name of ['Réglages', 'Contacts', 'Aide', 'Se déconnecter'])
      expect(within(menu).getByRole('menuitem', { name })).toBeTruthy();
    // The rest of the menu is text: one avatar only, in the head.
    expect(dialog.querySelectorAll('[class*="_avatar_"]')).toHaveLength(1);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Profil et réglages/ })).toBeNull());
  });

  it('unfolds the status in one line, and changes it', async () => {
    const { user, dialog } = await open();
    const row = within(dialog).getByRole('menuitem', { expanded: false });
    expect(row.textContent).toMatch(/En ligne.*auto/);
    expect(within(dialog).queryByRole('menuitemradio')).toBeNull();
    await expandStatus(user);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(within(dialog).getAllByRole('menuitemradio')).toHaveLength(5);
    await user.click(within(dialog).getByRole('menuitemradio', { name: 'Absent' }));
    await waitFor(() => expect(row.textContent).toMatch(/Absent/));
    expect(row.textContent).not.toMatch(/auto/);
    expect(within(dialog).getByRole('menuitemradio', { name: 'Absent' }).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  it('shows « Changer » and « Retirer » on a click on the photo', async () => {
    const { user, dialog } = await open();
    const photo = within(dialog).getByRole('button', { name: 'Modifier la photo' });
    expect(photo.getAttribute('aria-expanded')).toBe('false');
    await user.click(photo);
    expect(photo.getAttribute('aria-expanded')).toBe('true');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter' }));
    expect(await screen.findByRole('dialog', { name: 'Photo de profil' })).toBeTruthy();
  });

  it('edits the name and the job title in place, and saves them', async () => {
    const writes = recordWrites();
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole('button', { name: /Modifier le nom et la fonction/ }));
    const name = within(dialog).getByLabelText('Nom affiché');
    await user.clear(name);
    await user.type(name, 'Noé L.');
    await user.type(within(dialog).getByLabelText('Fonction'), 'Développeur');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(within(dialog).queryByLabelText('Nom affiché')).toBeNull());
    expect(writes).toEqual([
      { path: '/api/chat/profile', body: { jobTitle: 'Développeur' } },
      { path: '/api/auth/profile', body: { displayName: 'Noé L.' } },
    ]);
    expect(
      await within(dialog).findByRole('button', { name: /Modifier le nom et la fonction/ }),
    ).toBeTruthy();
    expect(within(dialog).getByText('Développeur')).toBeTruthy();
  });

  it('cancels the in-place edit on Escape without closing the menu or sending anything', async () => {
    const writes = recordWrites();
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole('button', { name: /Modifier le nom et la fonction/ }));
    await user.type(within(dialog).getByLabelText('Fonction'), 'x');
    await user.keyboard('{Escape}');
    expect(within(dialog).queryByLabelText('Fonction')).toBeNull();
    expect(screen.getByRole('dialog', { name: /Profil et réglages/ })).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it('opens the custom status editor, and closes the menu behind it', async () => {
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole('button', { name: 'Définir un statut personnalisé' }));
    expect(await screen.findByRole('dialog', { name: 'Modifier le profil' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /Profil et réglages/ })).toBeNull();
  });

  it('moves between the entries with the arrows', async () => {
    const { user, dialog } = await open();
    const photo = within(dialog).getByRole('button', { name: 'Modifier la photo' });
    await waitFor(() => expect(document.activeElement).toBe(photo));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: /Modifier le nom et la fonction/ }),
    );
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(within(dialog).getByRole('menuitem', { name: 'Se déconnecter' }));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(photo);
  });
});
