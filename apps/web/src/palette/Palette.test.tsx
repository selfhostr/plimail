import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../mocks/server.ts';
import { resetFaviconCache } from '../screens/mail/Favicon.tsx';
import { renderApp } from '../test/renderApp.tsx';
import { stubLayout } from '../test/virtualList.ts';
import { useCommand } from './bus.ts';
import { buildCommands, fold, matches } from './commands.ts';
import { closeLayer } from './openState.ts';

stubLayout();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
});
afterEach(() => {
  closeLayer();
  resetFaviconCache();
  vi.useRealTimers();
});

const palette = () => screen.findByRole('dialog', { name: 'Palette de commandes' });
const input = async () => within(await palette()).getByRole('searchbox', { name: /Chercher une commande/ });

/** A screen that does what the palette asks: here it only records it. */
function Listener({ seen }: { seen: string[] }) {
  useCommand('newEvent', () => seen.push('newEvent'));
  return null;
}

describe('the command palette', () => {
  it('opens on Ctrl+K from anywhere, even in a text field, and Échap closes it', async () => {
    const user = userEvent.setup();
    await renderApp('/tasks');
    await user.keyboard('{Control>}k{/Control}');
    expect(await input()).toBe(document.activeElement);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Meta+K too, with the focus in a field.
    const field = document.createElement('input');
    document.body.append(field);
    field.focus();
    await user.keyboard('{Meta>}k{/Meta}');
    expect(await palette()).toBeTruthy();
    field.remove();
  });

  it('goes to a folder of an account by name, with the keyboard only', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/calendar');
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('envoyes selfhostr');
    const menu = within(await palette()).getByRole('menu', { name: 'Commandes' });
    await waitFor(() => expect(within(menu).getAllByRole('menuitem').length).toBeGreaterThan(0));
    // The matching command comes first, the mail search after it.
    const items = within(menu).getAllByRole('menuitem');
    expect(items[0]?.textContent).toContain('Envoyés');
    expect(items.at(-1)?.textContent).toContain('dans les mails');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/mail\/.+\/Sent$/));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('goes to a screen and to a setting', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await input(), 'contacts');
    await user.click(within(await palette()).getByRole('menuitem', { name: /^Contacts$/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'));

    await user.keyboard('{Control>}k{/Control}');
    await user.type(await input(), 'sécurité');
    await user.click(within(await palette()).getByRole('menuitem', { name: /Sécurité/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/security'));
  });

  it('starts an action: goes to its screen and tells the screen', async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    const { router } = await renderApp('/mail');
    render(<Listener seen={seen} />);
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await input(), 'nouvel evenement');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/calendar'));
    await waitFor(() => expect(seen).toEqual(['newEvent']));
  });

  it('Écrire goes to the mail and opens the composer', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/calendar');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await input(), 'ecrire');
    const item = within(await palette())
      .getAllByRole('menuitem', { name: /Écrire/ })
      .find((el) => el.getAttribute('data-key') === 'compose');
    if (!item) throw new Error('no Écrire command');
    expect(item.getAttribute('aria-disabled')).toBeNull();
    expect(item.textContent).not.toContain('Bientôt');
    await user.click(item);
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    expect(await screen.findByRole('region', { name: 'Nouveau message' }, { timeout: 3000 })).toBeTruthy();
  });

  it('searches the mail: a choice to search for it, then the best results', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/tasks');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await input(), 'raiffeisen');
    const menu = within(await palette()).getByRole('menu', { name: 'Commandes' });
    expect(await within(menu).findByRole('menuitem', { name: /Calendrier de l'Avent/ })).toBeTruthy();
    const search = within(menu).getByRole('menuitem', { name: /Chercher « raiffeisen » dans les mails/ });
    await user.click(search);
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    expect(router.state.location.search).toEqual({ q: 'raiffeisen' });
  });

  it('opens a mail found from the palette', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/tasks');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await input(), 'raiffeisen');
    await user.click(await within(await palette()).findByRole('menuitem', { name: /Calendrier de l'Avent/ }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/mail\/.+\/INBOX$/));
    expect(router.state.location.search).toHaveProperty('m');
  });

  it('says why the mail search failed, without losing the commands', async () => {
    server.use(http.get('*/api/search', () => HttpResponse.json({ error: 'timeout' }, { status: 503 })));
    const user = userEvent.setup();
    await renderApp('/tasks');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await input(), 'agenda');
    expect((await within(await palette()).findByRole('alert')).textContent).toMatch(/trop de temps/);
    expect(within(await palette()).getByRole('menuitem', { name: 'Agenda' })).toBeTruthy();
  });
});

describe('commands', () => {
  it('folds accents and case', () => {
    expect(fold('Écrire')).toBe('ecrire');
    expect(matches({ label: 'Écrire' }, 'ECRI')).toBe(true);
    expect(matches({ label: 'Écrire', hint: 'Perso' }, 'ecrire perso')).toBe(true);
    expect(matches({ label: 'Écrire' }, 'agenda')).toBe(false);
    expect(matches({ label: 'Écrire' }, '   ')).toBe(true);
  });

  it('lists the actions, the screens and every settings section', () => {
    const ids = buildCommands([], () => undefined).map((c) => c.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'compose',
        'newTask',
        'newList',
        'newEvent',
        'go:unified',
        'go:calendar',
        'settings:general',
        'settings:advanced',
      ]),
    );
  });
});
