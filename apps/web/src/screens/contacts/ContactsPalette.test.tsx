// The contacts in ⌘K: the two commands (which go to the screen and tell it) and the search of a contact.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import * as cx from '../../mocks/contactsFixtures.ts';
import { closeLayer } from '../../palette/openState.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { stubLayout } from '../../test/virtualList.ts';

stubLayout();
afterEach(() => closeLayer());

const sophie = cx.contacts[4]?.id as string;
const palette = () => screen.findByRole('dialog', { name: 'Palette de commandes' });
const input = async () => within(await palette()).getByRole('searchbox', { name: /Chercher une commande/ });

describe('contacts in the command palette', () => {
  it('"Nouveau contact" goes to the contacts and opens the form', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await input(), 'nouveau contact');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'));
    expect(await screen.findByRole('dialog', { name: 'Nouveau contact' })).toBeTruthy();
  });

  it('"Importer des contacts" opens the import dialog', async () => {
    const user = userEvent.setup();
    await renderApp('/tasks');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await input(), 'importer des contacts');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog', { name: 'Importer des contacts' })).toBeTruthy();
  });

  it('finds a contact by name and opens its card', async () => {
    const user = userEvent.setup();
    const { router } = await renderApp('/mail');
    await user.keyboard('{Control>}k{/Control}');
    await user.type(await input(), 'sophie');
    const hit = await within(await palette()).findByRole('menuitem', { name: /Sophie Martin/ });
    await user.click(hit);
    await waitFor(() => expect(router.state.location.pathname).toBe('/contacts'));
    expect(router.state.location.search).toEqual({ c: sophie });
    expect(await screen.findByRole('heading', { level: 2, name: 'Sophie Martin' })).toBeTruthy();
  });
});
