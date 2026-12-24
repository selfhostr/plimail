// A post edited where it stands (title and content), and the replies of a post: the pencil in the header, « Modifier »
// in the menus, the keys, what is kept (emoji, first line, files), who may, against the mock server (mocks/chat.ts).
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { addPersonPost, addWebhookPost, setMyChatRole } from '../../mocks/chat.ts';
import * as fx from '../../mocks/fixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';

async function makeChannel(name: string, posts = true): Promise<string> {
  const res = await fetch('/api/chat/teams', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, memberIds: [fx.me.id], posts }),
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

  it('a member edits the post of someone else and of a webhook, from the list and the post; a reply is not theirs', async () => {
    setMyChatRole('member');
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const other = addPersonPost(id, 'x', { title: 'Autre' });
    addPersonPost(id, 'leur réponse', { parentId: other });
    addWebhookPost(id, 'ci', { title: 'Hook' });
    await renderApp(`/chat?c=${id}`);
    await user.click(await screen.findByRole('button', { name: /Plus : Autre/ }));
    expect(screen.getByRole('menuitem', { name: 'Modifier' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: /Plus : Hook/ }));
    expect(screen.getByRole('menuitem', { name: 'Modifier' })).toBeTruthy();
    await user.keyboard('{Escape}');
    const list = await screen.findByRole('list', { name: 'Posts' });
    await user.click(within(list).getByRole('button', { name: /^Autre/ }));
    await screen.findByRole('heading', { level: 2, name: 'Autre' });
    expect(screen.getByRole('button', { name: 'Modifier le post' })).toBeTruthy();
    // The reply is its author's, or an administrator's: a plain member has no menu on it.
    const replies = await screen.findByRole('list', { name: '1 réponse' });
    await user.click(within(replies).getByRole('button', { name: 'Plus' }));
    expect(screen.queryByRole('menuitem', { name: 'Modifier' })).toBeNull();
  });

  it('what was written before the channel had posts is its author’s: no pencil nor delete, even for its creator', async () => {
    setMyChatRole('member');
    const user = userEvent.setup();
    const id = await makeChannel('ancien', false);
    addPersonPost(id, 'Refusé');
    await send(id, { text: 'Mon ancien' });
    await new Promise((r) => setTimeout(r, 5));
    await fetch(`/api/chat/teams/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ posts: true }),
    });
    addPersonPost(id, 'x', { title: 'Nouveau' });
    await renderApp(`/chat?c=${id}`);
    await user.click(await screen.findByRole('button', { name: /Plus : Nouveau/ }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
      'Modifier',
      'Supprimer le post',
    ]);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: /Plus : Mon ancien/ }));
    expect(screen.getByRole('menuitem', { name: 'Modifier' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: /Plus : Refusé/ })).toBeNull();
    const list = await screen.findByRole('list', { name: 'Posts' });
    await user.click(within(list).getByRole('button', { name: /^Refusé/ }));
    await screen.findByRole('heading', { level: 2, name: 'Refusé' });
    expect(screen.queryByRole('button', { name: 'Modifier le post' })).toBeNull();
  });

  it('an administrator edits the replies of others; the editor named in « modifié par »', async () => {
    setMyChatRole('admin');
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const other = addPersonPost(id, 'x', { title: 'Autre' });
    addPersonPost(id, 'leur réponse', { parentId: other });
    await open(user, id, /^Autre/);
    const replies = await screen.findByRole('list', { name: '1 réponse' });
    await user.click(within(replies).getByRole('button', { name: 'Plus' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Modifier' }));
    await user.type(await screen.findByRole('textbox', { name: 'Modifier la réponse' }), ' !{Enter}');
    expect(
      await within(await screen.findByRole('list', { name: '1 réponse' })).findByText('leur réponse !'),
    ).toBeTruthy();
    expect(screen.getByText(/^\(modifié par /)).toBeTruthy();
    expect(screen.queryByText('(modifié)')).toBeNull();
  });

  it('an external person edits only their own post', async () => {
    setMyChatRole('external');
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    addPersonPost(id, 'x', { title: 'Autre' });
    await send(id, { title: 'Mien', text: 'a' });
    await renderApp(`/chat?c=${id}`);
    await user.click(await screen.findByRole('button', { name: /Plus : Mien/ }));
    expect(screen.getByRole('menuitem', { name: 'Modifier' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: /Plus : Autre/ }));
    expect(screen.queryByRole('menuitem', { name: 'Modifier' })).toBeNull();
    await user.keyboard('{Escape}');
    const list = await screen.findByRole('list', { name: 'Posts' });
    await user.click(within(list).getByRole('button', { name: /^Autre/ }));
    await screen.findByRole('heading', { level: 2, name: 'Autre' });
    expect(screen.queryByRole('button', { name: 'Modifier le post' })).toBeNull();
  });

  it('a webhook post: title and text change, the card stays', async () => {
    setMyChatRole('admin');
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const card = { title: 'Disk', status: 'warn' as const, fields: [{ label: 'Host', value: 'dev' }] };
    const hook = addWebhookPost(id, 'Disque à 91 %', { card, title: 'Disque' });
    await open(user, id, /^Disque/);
    await user.click(await pencil());
    const title = await screen.findByRole('textbox', { name: 'Titre' });
    await user.clear(title);
    await user.type(title, 'Disque plein');
    await user.type(screen.getByRole('textbox', { name: 'Contenu' }), ' (corrigé)');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await screen.findByRole('heading', { level: 2, name: 'Disque plein' });
    const stored = (await (await fetch(`/api/chat/conversations/${id}/posts/${hook}`)).json()) as {
      post: { card: unknown; text: string; title: string | null; webhook: boolean };
    };
    expect(stored.post).toMatchObject({
      card,
      text: 'Disque à 91 % (corrigé)',
      title: 'Disque plein',
      webhook: true,
    });
    expect(screen.getByText(/^\(modifié par /)).toBeTruthy();
  });

  it('a post changed meanwhile by someone else: the typed text stays, a notice says why, a second save replaces', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const p = await send(id, { title: 'Plan', text: 'a' });
    await open(user, id, /^Plan/);
    await user.click(await pencil());
    const body = await screen.findByRole('textbox', { name: 'Contenu' });
    await user.type(body, ' + moi');
    // Somebody else saves first.
    await fetch(`/api/chat/conversations/${id}/messages/${p.message.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'a + eux' }),
    });
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect((await screen.findByRole('alert')).textContent).toContain('modifié ce post entre-temps');
    expect((screen.getByRole('textbox', { name: 'Contenu' }) as HTMLTextAreaElement).value).toBe('a + moi');
    expect(await stored(id, p.message.id)).toMatchObject({ text: 'a + eux' });
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Contenu' })).toBeNull());
    expect(await stored(id, p.message.id)).toMatchObject({ text: 'a + moi' });
  });

  it('no photo nor initials anywhere in a posts channel: list, post, replies', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    const p = await send(id, { title: 'Plan', text: 'a' });
    await send(id, { parentId: p.message.id, text: 'une réponse' });
    await renderApp(`/chat?c=${id}`);
    const list = await screen.findByRole('list', { name: 'Posts' });
    expect(list.querySelector('img, [class*="avatar"]')).toBeNull();
    await user.click(within(list).getByRole('button', { name: /^Plan/ }));
    const pane = (await screen.findByRole('heading', { level: 2, name: 'Plan' })).closest(
      '[class*="postsPane"]',
    ) as HTMLElement;
    await screen.findByRole('list', { name: '1 réponse' });
    expect(pane.querySelector('img, [class*="avatar"]')).toBeNull();
  });

  it('a webhook post opened without a way to edit it does not exist: the pencil is there', async () => {
    const user = userEvent.setup();
    const id = await makeChannel('wiki');
    addWebhookPost(id, 'ci', { title: 'Hook' });
    await open(user, id, /^Hook/);
    await screen.findByRole('heading', { level: 2, name: 'Hook' });
    expect(screen.getByRole('button', { name: 'Modifier le post' })).toBeTruthy();
  });
});
