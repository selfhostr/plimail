// What the Messagerie column shows first (preference `chatFirst`): the people, or the text teams and voice rooms; and
// its setting in Réglages › Général. The order is the DOM's, so the keyboard follows it.
import { configure, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetPreferences } from '../../mocks/handlers.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

configure({ asyncUtilTimeout: 10_000 });
beforeEach(() => resetPreferences());
afterEach(() => server.events.removeAllListeners());

const names = ['Personnes', 'Salons', 'Salons vocaux'];
/** The lists of the column, in the order of the document. */
async function order() {
  for (const name of names) await within(await screen.findByRole('list', { name })).findAllByRole('listitem');
  return names
    .map((name) => ({ name, list: screen.getByRole('list', { name }) }))
    .sort((a, b) => (a.list.compareDocumentPosition(b.list) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
    .map((x) => x.name);
}

const prefer = (chatFirst: string) =>
  fetch('/api/auth/preferences', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chatFirst }),
  });

describe('the order of the Messagerie column', () => {
  it('shows the people first', async () => {
    await renderApp('/chat');
    expect(await order()).toEqual(['Personnes', 'Salons', 'Salons vocaux']);
  });

  it('shows the teams and rooms first for who chose them', async () => {
    await prefer('channels');
    await renderApp('/chat');
    await waitFor(async () => expect(await order()).toEqual(['Salons', 'Salons vocaux', 'Personnes']));
  });

  it('is chosen in Réglages', async () => {
    const user = userEvent.setup();
    const bodies: unknown[] = [];
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'PATCH' && request.url.endsWith('/api/auth/preferences'))
        bodies.push(await request.clone().json());
    });
    await renderApp('/settings/general');
    const setting = await screen.findByRole('group', { name: 'Afficher en premier' });
    const radio = (name: string) => within(setting).getByRole('radio', { name }) as HTMLInputElement;
    expect(radio('Les personnes').checked).toBe(true);
    await user.click(radio('Les salons'));
    await waitFor(() => expect(bodies).toContainEqual({ chatFirst: 'channels' }));
    expect(radio('Les salons').checked).toBe(true);
  });
});
