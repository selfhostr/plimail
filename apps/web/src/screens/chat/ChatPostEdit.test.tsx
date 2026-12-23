// A post edited where it stands (title and content), and the replies of a post: the pencil in the header, « Modifier »
// in the menus, the keys, what is kept (emoji, first line, files), who may, against the mock server (mocks/chat.ts).
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { addPersonPost, addWebhookPost, setMyChatRole } from '../../mocks/chat.ts';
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
const stored = async (id: string, postId: string) =>
  (
    (await (await fetch(`/api/chat/conversations/${id}/posts/${postId}`)).json()) as {
      post: { title: string | null; text: string; editedAt: string | null };
    }
  ).post;

const open = async (user: ReturnType<typeof userEvent.setup>, id: string, name: RegExp) => {
  await renderApp(`/chat?c=${id}`);
  const list = await screen.findByRole('list', { name: 'Posts' });
  await user.click(await within(list).findByRole('button', { name }));
};
const pencil = () => screen.findByRole('button', { name: 'Modifier le post' });

describe('editing a post', () => {
  it('the title alone: Enter in the title saves, the text stays, « modifié » shows, the list has the new title', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const p = await send(id, { title: 'Plan', text: 'Le corps' });
    await open(user, id, /^Plan/);
    await user.click(await pencil());
    const title = await screen.findByRole('textbox', { name: 'Titre' });
    expect((title as HTMLInputElement).value).toBe('Plan');
    expect((screen.getByRole('textbox', { name: 'Contenu' }) as HTMLTextAreaElement).value).toBe('Le corps');
    await user.clear(title);
    await user.type(title, 'Plan B{Enter}');
    expect(await screen.findByRole('heading', { level: 2, name: 'Plan B' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Titre' })).toBeNull();
    expect(screen.getByText('Le corps')).toBeTruthy();
    expect(screen.getByText('(modifié)')).toBeTruthy();
    expect(await stored(id, p.message.id)).toMatchObject({ title: 'Plan B', text: 'Le corps' });
    await user.click(screen.getByRole('button', { name: 'Posts' }));
    const list = await screen.findByRole('list', { name: 'Posts' });
    expect(within(list).getByRole('button', { name: /^Plan B/ })).toBeTruthy();
  });

  it('the content alone: Ctrl+Enter saves, Enter is a new line, the title stays', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const p = await send(id, { title: 'Plan', text: 'a' });
    await open(user, id, /^Plan/);
    await user.click(await pencil());
    const body = await screen.findByRole('textbox', { name: 'Contenu' });
    await user.click(body);
    await user.keyboard('{Control>}{End}{/Control}{Enter}b');
    expect((body as HTMLTextAreaElement).value).toBe('a\nb');
    expect(await stored(id, p.message.id)).toMatchObject({ text: 'a' });
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Contenu' })).toBeNull());
    expect(await stored(id, p.message.id)).toMatchObject({ title: 'Plan', text: 'a\nb' });
  });

  it('keeps the emoji that opens the title', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const p = await send(id, { title: '🚀 Lancement', text: 'x' });
    await open(user, id, /^🚀 Lancement/);
    await user.click(await pencil());
    expect(((await screen.findByRole('textbox', { name: 'Titre' })) as HTMLInputElement).value).toBe(
      '🚀 Lancement',
    );
    const body = screen.getByRole('textbox', { name: 'Contenu' });
    await user.type(body, ' y');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Contenu' })).toBeNull());
    expect(await stored(id, p.message.id)).toMatchObject({ title: '🚀 Lancement', text: 'x y' });
    expect(screen.getByRole('heading', { level: 2, name: 'Lancement' })).toBeTruthy();
  });

  it('a title taken from the first line is split in two fields and put back as it was', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const p = await send(id, { text: '🎉 Bonne nouvelle\n\nLe détail' });
    await open(user, id, /^🎉 Bonne nouvelle/);
    await user.click(await pencil());
    expect(((await screen.findByRole('textbox', { name: 'Titre' })) as HTMLInputElement).value).toBe(
      '🎉 Bonne nouvelle',
    );
    const body = screen.getByRole('textbox', { name: 'Contenu' }) as HTMLTextAreaElement;
    expect(body.value).toBe('Le détail');
    await user.type(body, ' complet');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Contenu' })).toBeNull());
    expect(await stored(id, p.message.id)).toMatchObject({
      title: null,
      text: '🎉 Bonne nouvelle\n\nLe détail complet',
    });
  });

  it('renaming a post taken from its first line makes the title real and leaves the content', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const p = await send(id, { text: 'Ancien titre\n\nLe détail' });
    await open(user, id, /^Ancien titre/);
    await user.click(await pencil());
    const title = await screen.findByRole('textbox', { name: 'Titre' });
    await user.clear(title);
    await user.type(title, '🔥 Nouveau{Enter}');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Titre' })).toBeNull());
    expect(await stored(id, p.message.id)).toMatchObject({ title: '🔥 Nouveau', text: 'Le détail' });
  });

  it('Escape leaves it as it was; an empty title is refused', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const p = await send(id, { title: 'Plan', text: 'a' });
    await open(user, id, /^Plan/);
    await user.click(await pencil());
    const title = await screen.findByRole('textbox', { name: 'Titre' });
    await user.clear(title);
    await user.keyboard('{Enter}');
    expect((await screen.findByRole('alert')).textContent).toBe('Donnez un titre au post.');
    await user.type(title, 'Autre{Escape}');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Titre' })).toBeNull());
    expect(await stored(id, p.message.id)).toMatchObject({ title: 'Plan', editedAt: null });
  });

  it('the row menu has « Modifier »: it opens the post with its editor', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    await send(id, { title: 'Plan', text: 'a' });
    await renderApp(`/chat?c=${id}`);
    await user.click(await screen.findByRole('button', { name: /Plus : Plan/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Modifier' }));
    expect(await screen.findByRole('textbox', { name: 'Titre' })).toBeTruthy();
  });

  it('a reply of the author: « Modifier » in its menu, Enter saves', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const p = await send(id, { title: 'Plan', text: 'a' });
    await send(id, { parentId: p.message.id, text: 'ma réponse' });
    await open(user, id, /^Plan/);
    const replies = await screen.findByRole('list', { name: '1 réponse' });
    await user.click(within(replies).getByRole('button', { name: 'Plus' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Modifier' }));
    const field = await screen.findByRole('textbox', { name: 'Modifier la réponse' });
    expect(screen.queryByRole('textbox', { name: 'Titre' })).toBeNull();
    await user.type(field, ' corrigée{Enter}');
    expect(
      await within(await screen.findByRole('list', { name: '1 réponse' })).findByText('ma réponse corrigée'),
    ).toBeTruthy();
    expect(screen.getByText('(modifié)')).toBeTruthy();
  });

  it('the post of someone else, of a webhook, and their replies have nothing to edit, even for a manager', async () => {
    setMyChatRole('admin');
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const other = addPersonPost(id, 'x', { title: 'Autre' });
    addPersonPost(id, 'leur réponse', { parentId: other });
    addWebhookPost(id, 'ci', { title: 'Hook' });
    await renderApp(`/chat?c=${id}`);
    // The row menus: delete only.
    await user.click(await screen.findByRole('button', { name: /Plus : Autre/ }));
    expect(screen.queryByRole('menuitem', { name: 'Modifier' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Supprimer le post' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: /Plus : Hook/ }));
    expect(screen.queryByRole('menuitem', { name: 'Modifier' })).toBeNull();
    await user.keyboard('{Escape}');
    // The open post and its reply.
    const list = await screen.findByRole('list', { name: 'Posts' });
    await user.click(within(list).getByRole('button', { name: /^Autre/ }));
    await screen.findByRole('heading', { level: 2, name: 'Autre' });
    expect(screen.queryByRole('button', { name: 'Modifier le post' })).toBeNull();
    const replies = await screen.findByRole('list', { name: '1 réponse' });
    await user.click(within(replies).getByRole('button', { name: 'Plus' }));
    expect(screen.queryByRole('menuitem', { name: 'Modifier' })).toBeNull();
  });

  it('a webhook post opened has no pencil', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    addWebhookPost(id, 'ci', { title: 'Hook' });
    await open(user, id, /^Hook/);
    await screen.findByRole('heading', { level: 2, name: 'Hook' });
    expect(screen.queryByRole('button', { name: 'Modifier le post' })).toBeNull();
  });
});
