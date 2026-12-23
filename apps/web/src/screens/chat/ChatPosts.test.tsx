// Posts channels on the screen, against the mock server (mocks/chat.ts): creating one from the team dialog, the
// list of posts, a post with its Markdown and its replies, and the preview of a new post.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';

const GENERAL = '00000000-0000-4000-8000-000000007102';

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

describe('posts channels', () => {
  it('the team dialog creates a posts channel', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Nouvelle équipe' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Nom de l’équipe'), 'annonces');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Salon de posts' }));
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const res = await fetch('/api/chat/conversations');
    const { conversations } = (await res.json()) as { conversations: { name: string; posts?: boolean }[] };
    expect(conversations.find((c) => c.name === 'annonces')?.posts).toBe(true);
    expect(conversations.find((c) => c.name === 'général')?.posts).toBe(false);
  });

  it('lists posts with their reply counts, the newest activity first', async () => {
    const id = await makeChannel('forum');
    const old = await send(id, { title: 'Premier', text: 'a' });
    await send(id, { title: 'Second', text: 'b' });
    await send(id, { parentId: old.message.id, text: 'une réponse' });
    await renderApp(`/chat?c=${id}`);
    const list = await screen.findByRole('list', { name: 'Posts' });
    const rows = within(list).getAllByRole('button');
    expect(rows.map((r) => r.querySelector('span')?.textContent)).toEqual(['Premier', 'Second']);
    expect(rows[0]?.textContent).toContain('1 réponse');
    expect(rows[1]?.textContent).toContain('Aucune réponse');
  });

  it('writes a post in Markdown with a preview, then replies to it', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    await renderApp(`/chat?c=${id}`);
    await user.click(await screen.findByRole('button', { name: 'Nouveau post' }));
    await user.click(screen.getByRole('button', { name: 'Publier' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Donnez un titre au post.');
    await user.type(screen.getByLabelText('Titre'), 'Bienvenue');
    await user.type(
      screen.getByRole('textbox', { name: 'Texte (Markdown)' }),
      'Un **gras** et <script>alert(1)</script> [x](javascript:alert(1))',
    );
    await user.click(screen.getByRole('button', { name: 'Aperçu' }));
    const preview = screen.getByLabelText('Aperçu');
    expect(preview.querySelector('strong')?.textContent).toBe('gras');
    expect(preview.querySelector('script, a')).toBeNull();
    expect(preview.textContent).toContain('<script>alert(1)</script>');
    await user.click(screen.getByRole('button', { name: 'Publier' }));
    expect(await screen.findByRole('heading', { name: 'Bienvenue' })).toBeTruthy();
    await user.type(await screen.findByRole('textbox', { name: /Écrire à/ }), 'Merci !{Enter}');
    const replies = await screen.findByRole('list', { name: '1 réponse' });
    expect(within(replies).getByText('Merci !')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Posts/ }));
    expect((await screen.findByRole('list', { name: 'Posts' })).textContent).toContain('1 réponse');
  });

  it('a channel that is not a posts channel keeps the message list', async () => {
    await renderApp(`/chat?c=${GENERAL}`);
    await screen.findByRole('heading', { level: 1, name: 'général' });
    expect(screen.queryByRole('button', { name: 'Nouveau post' })).toBeNull();
  });
});
