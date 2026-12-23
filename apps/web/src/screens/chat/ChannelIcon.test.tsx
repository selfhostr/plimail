// The icon of a posts channel wherever a channel shows its own, and its texts without Markdown marks in the search.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';

async function makeChannel(name: string): Promise<string> {
  const res = await fetch('/api/chat/teams', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, memberIds: [fx.me.id], posts: true }),
  });
  return ((await res.json()) as { team: { id: string } }).team.id;
}
const send = (id: string, body: object) =>
  fetch(`/api/chat/conversations/${id}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json() as Promise<{ message: { id: string } }>);

describe('a posts channel outside its own view', () => {
  it('has its own icon, said in words, in the list, the header and the settings, and follows the mode', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('veille');
    await renderApp(`/chat?c=${id}`);
    const rows = await screen.findByRole('list', { name: 'Salons' });
    const icons = (el: HTMLElement) => within(el).queryAllByRole('img', { name: 'Salon de posts' });
    const row = await within(rows).findByRole('link', { name: /veille/ });
    expect(icons(row)).toHaveLength(1);
    expect(icons(within(rows).getByRole('link', { name: /général/ }))).toHaveLength(0);
    const centre = await screen.findByRole('region', { name: 'veille' });
    expect(icons(centre)).toHaveLength(1);
    await user.click(within(centre).getByRole('button', { name: 'Réglages de l’équipe' }));
    const settings = await screen.findByRole('dialog');
    expect(icons(settings)).toHaveLength(1);
    await user.click(within(settings).getByRole('button', { name: 'Modifier l’équipe' }));
    const form = (await screen.findByLabelText('Nom de l’équipe')).closest('[role=dialog]') as HTMLElement;
    expect(icons(form)).toHaveLength(1);
    await user.click(within(form).getByRole('checkbox', { name: 'Salon de posts' }));
    expect(icons(form)).toHaveLength(0);
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(icons(within(rows).getByRole('link', { name: /veille/ }))).toHaveLength(0));
  });

  it('shows a post in the search results without its Markdown marks', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('veille');
    await send(id, {
      text: '## Le `noyau`\n\n- vulnérable **partout**, voir [exemple.com](https://exemple.com/a)',
    });
    await renderApp(`/chat?c=${id}`);
    await user.type(
      await screen.findByRole('searchbox', { name: 'Rechercher dans les messages' }),
      'vulnérable',
    );
    const result = await screen.findByRole('button', {
      name: /Le noyau vulnérable partout, voir exemple.com/,
    });
    expect(within(result).getByRole('img', { name: 'Salon de posts' })).toBeTruthy();
  });
});
