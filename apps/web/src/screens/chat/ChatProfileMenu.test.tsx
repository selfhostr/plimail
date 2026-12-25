// The profile menu of the app bar on the Messagerie: the photo and the name, the status in one line that unfolds, then
// the pages. Everywhere else the plain menu shows (shell/Shell.test.tsx).
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { setMyChatPhoto } from '../../mocks/chat.ts';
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

describe('the profile menu', () => {
  it('shows the photo in the bar and the menu on the Messagerie', async () => {
    setMyChatPhoto();
    const { dialog, trigger } = await open('/chat');
    await waitFor(() => expect(trigger.querySelector('img')).toBeTruthy());
    expect(dialog.querySelector('img')).toBeTruthy();
  });

  it('opens on the photo and the name, with the pages as menu entries and Escape closing it', async () => {
    const { user, dialog, trigger } = await open();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(within(dialog).getByRole('menuitem', { name: 'Modifier mon profil' })).toBeTruthy();
    // The name is changed in Réglages, and there is no job title.
    expect(dialog.textContent).not.toMatch(/fonction/i);
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    const menu = within(dialog).getByRole('menu');
    for (const name of ['Réglages', 'Se déconnecter'])
      expect(within(menu).getByRole('menuitem', { name })).toBeTruthy();
    // The contacts have their own icon on the rail; the photo and the decoration are behind one button.
    expect(within(menu).queryByRole('menuitem', { name: 'Contacts' })).toBeNull();
    expect(within(menu).queryByRole('menuitem', { name: /Décoration/ })).toBeNull();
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

  it('ends on the theme switch, wired to the theme of Réglages, with the menu left open', async () => {
    const { user, dialog } = await open();
    const theme = within(dialog).getByRole('radiogroup', { name: 'Thème' });
    expect(
      within(theme)
        .getAllByRole('radio')
        .map((r) => r.textContent),
    ).toEqual(['Système', 'Sombre', 'Clair']);
    expect(within(theme).getByRole('radio', { name: 'Sombre' }).getAttribute('aria-checked')).toBe('true');
    await user.click(within(theme).getByRole('radio', { name: 'Clair' }));
    await waitFor(() =>
      expect(within(theme).getByRole('radio', { name: 'Clair' }).getAttribute('aria-checked')).toBe('true'),
    );
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(screen.queryByRole('dialog', { name: /Profil et réglages/ })).toBeTruthy();
  });

  it('opens « Mon profil » with the photo and the decoration together', async () => {
    setMyChatPhoto();
    const { user, dialog } = await open();
    await user.click(within(dialog).getByRole('menuitem', { name: 'Modifier mon profil' }));
    const mine = await screen.findByRole('dialog', { name: 'Mon profil' });
    expect(within(mine).getByRole('img', { name: 'Aperçu' })).toBeTruthy();
    expect(await within(mine).findByRole('button', { name: 'Retirer' })).toBeTruthy();
    expect(await within(mine).findByRole('radiogroup', { name: 'Décoration' })).toBeTruthy();
    await user.click(within(mine).getByRole('button', { name: 'Changer la photo' }));
    expect(await screen.findByRole('dialog', { name: 'Photo de profil' })).toBeTruthy();
  });

  it('offers no custom status', async () => {
    const { dialog } = await open();
    expect(within(dialog).queryByRole('button', { name: /statut personnalisé/ })).toBeNull();
  });

  it('moves between the entries with the arrows', async () => {
    const { user, dialog } = await open();
    const edit = within(dialog).getByRole('menuitem', { name: 'Modifier mon profil' });
    await waitFor(() => expect(document.activeElement).toBe(edit));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(within(dialog).getByRole('menuitem', { expanded: false }));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(within(dialog).getByRole('radio', { name: 'Clair' }));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(edit);
  });
});
