import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { preferences } from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { closeLayer } from '../palette/openState.ts';
import { resetFaviconCache } from '../screens/mail/Favicon.tsx';
import { renderApp } from '../test/renderApp.tsx';
import { stubLayout } from '../test/virtualList.ts';
import { setShortcutsEnabled, shortcutsEnabled } from './enabled.ts';

stubLayout();

afterEach(() => {
  closeLayer();
  resetFaviconCache();
  setShortcutsEnabled(true);
});

describe('g then a letter', () => {
  it('goes to each app, from any screen', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    for (const [keys, path] of [
      ['ga', '/calendar'],
      ['gc', '/contacts'],
      ['gt', '/tasks'],
      ['gm', '/mail'],
    ] as const) {
      await user.keyboard(keys);
      await waitFor(() => expect(router.state.location.pathname).toBe(path));
    }
    await user.keyboard('gs');
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/settings/));
  });

  it('forgets a lone g, and a g followed by a key that goes nowhere', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/tasks');
    await user.keyboard('gz');
    await user.keyboard('t');
    expect(router.state.location.pathname).toBe('/tasks');
  });
});

describe('the same keys on every screen', () => {
  it('/ focuses the search of the mail list, of the contacts and of the agenda', async () => {
    const user = userEvent.setup();
    await renderApp('/mail');
    await user.keyboard('/');
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Rechercher' }));
    await user.keyboard('{Escape}');
    expect(document.activeElement).not.toBe(screen.queryByRole('searchbox', { name: 'Rechercher' }));
    await user.keyboard('gc');
    await user.keyboard('/');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByPlaceholderText('Rechercher un contact')),
    );
    await user.keyboard('{Escape}');
    await user.keyboard('ga');
    await user.keyboard('/');
    expect(await screen.findByRole('searchbox', { name: "Rechercher dans l'agenda" })).toBeTruthy();
  });

  it('c creates: an event in the agenda, a task on the tasks screen', async () => {
    const user = userEvent.setup();
    await renderApp('/calendar');
    await user.keyboard('c');
    await screen.findByRole('dialog', { name: 'Nouvel événement' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nouvel événement' })).toBeNull());
    await user.keyboard('gt');
    await waitFor(() => expect(document.querySelector('#task-quick-add')).not.toBeNull());
    await user.keyboard('c');
    await waitFor(() => expect(document.activeElement?.id).toBe('task-quick-add'));
  });

  it('j and k move through the contacts and the tasks', async () => {
    const user = userEvent.setup();
    await renderApp('/contacts');
    const rows = await screen.findAllByRole('link', { name: /@/ });
    await user.keyboard('j');
    expect(document.activeElement).toBe(rows[0]);
    await user.keyboard('j');
    expect(document.activeElement).toBe(rows[1]);
    await user.keyboard('k');
    expect(document.activeElement).toBe(rows[0]);
    await user.keyboard('gt');
    const boxes = await screen.findAllByRole('button', { name: /^Terminer : / });
    await user.keyboard('jj');
    expect(document.activeElement).toBe(boxes[1]);
  });

  it('does nothing while typing in a field', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await user.click(screen.getByRole('searchbox', { name: 'Rechercher' }));
    await user.keyboard('gc/?');
    expect(router.state.location.pathname).toBe('/mail');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the Raccourcis clavier setting', () => {
  it('turns every single-key shortcut off, and leaves the palette', async () => {
    server.use(
      http.get('*/api/auth/preferences', () =>
        HttpResponse.json({ ...preferences, shortcutsEnabled: false }),
      ),
    );
    const user = userEvent.setup();
    const { router } = await renderApp('/calendar');
    await waitFor(() => expect(shortcutsEnabled()).toBe(false));
    await user.keyboard('gt');
    await user.keyboard('c/?');
    await user.keyboard('d');
    expect(router.state.location.pathname).toBe('/calendar');
    expect(router.state.location.search).not.toHaveProperty('new');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.keyboard('{Control>}k{/Control}');
    expect(await screen.findByRole('dialog', { name: 'Palette de commandes' })).toBeTruthy();
  });
});

describe('the help window follows the screen', () => {
  it('lists the agenda keys on the agenda and the mail keys on the mail, with the shared ones', async () => {
    const user = userEvent.setup();
    await renderApp('/calendar');
    await user.keyboard('?');
    let dialog = await screen.findByRole('dialog', { name: 'Raccourcis clavier' });
    expect(within(dialog).getByRole('region', { name: 'Agenda' }).textContent).toContain('Vue semaine');
    expect(within(dialog).getByRole('region', { name: 'Partout' }).textContent).toContain(
      'Aller aux Contacts',
    );
    expect(dialog.textContent).not.toContain('Archiver');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.keyboard('gm');
    await user.keyboard('?');
    dialog = await screen.findByRole('dialog', { name: 'Raccourcis clavier' });
    expect(within(dialog).getByRole('region', { name: 'Courrier' }).textContent).toContain('Archiver');
    expect(dialog.textContent).not.toContain('Vue semaine');
  });
});

describe('g then a digit', () => {
  it('still reaches the account jump: g is not swallowed', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/tasks');
    await user.keyboard('g1');
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/mail\/.+\/INBOX$/));
  });
});
