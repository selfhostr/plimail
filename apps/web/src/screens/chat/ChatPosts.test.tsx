// Posts channels on the screen, against the mock server (mocks/chat.ts): creating one from the team dialog, the
// list of posts, a post with its Markdown and its replies, and the preview of a new post.
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { addWebhookPost, setConversationCreator, setHookMine, setMyChatRole } from '../../mocks/chat.ts';
import * as fx from '../../mocks/fixtures.ts';
import { pdfBytes } from '../../mocks/previewFiles.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const SUPPORT = '00000000-0000-4000-8000-000000007101';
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

const upload = async (id: string, name: string, type: string, bytes: BodyInit) =>
  (
    (await (
      await fetch(`/api/chat/conversations/${id}/attachments`, {
        method: 'POST',
        headers: { 'x-filename': encodeURIComponent(name), 'content-type': type },
        body: bytes,
      })
    ).json()) as { attachment: { id: string } }
  ).attachment.id;
const filesOf = async (id: string, name: string) => {
  const pdf = await upload(id, name, 'application/pdf', pdfBytes(['Plan']) as BodyInit);
  const img = await upload(id, 'facade.png', 'image/png', new Uint8Array([1, 2, 3]) as BodyInit);
  return [pdf, img];
};

describe('posts channels', () => {
  it('the team dialog creates a posts channel', async () => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${GENERAL}`);
    await user.click(await screen.findByRole('button', { name: 'Nouveau message' }));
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

  it('lists posts with their reply counts, the newest activity last, like the messages', async () => {
    const id = await makeChannel('forum');
    const old = await send(id, { title: 'Premier', text: 'a' });
    await send(id, { title: 'Second', text: 'b' });
    await send(id, { parentId: old.message.id, text: 'une réponse' });
    await renderApp(`/chat?c=${id}`);
    const list = await screen.findByRole('list', { name: 'Posts' });
    // The list is on the screen before its rows.
    const rows = (await within(list).findAllByRole('button')).filter(
      (b) => !b.getAttribute('aria-label')?.startsWith('Plus'),
    );
    expect(rows.map((r) => r.getAttribute('aria-label')?.split(', ')[0])).toEqual(['Second', 'Premier']);
    expect(rows[1]?.getAttribute('aria-label')).toContain('1 réponse');
    expect(rows[0]?.getAttribute('aria-label')).not.toContain('réponse');
  });

  describe('writing a post', () => {
    const field = () => screen.findByRole('textbox', { name: 'Écrire un post dans wiki' });

    it('is the field of a message: no title line until the user is in it, then one with « Publier »', async () => {
      const id = await makeChannel('wiki');
      await renderApp(`/chat?c=${id}`);
      await field();
      expect(screen.queryByRole('textbox', { name: 'Titre' })).toBeNull();
      await userEvent.setup().click(await field());
      expect(screen.getByRole('textbox', { name: 'Titre' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Publier' }).textContent).toBe('Publier');
    });

    it('asks for the title when publishing, keeps the text, publishes with Ctrl+Enter and opens the post', async () => {
      const user = userEvent.setup();
      const id = await makeChannel('wiki');
      await renderApp(`/chat?c=${id}`);
      await user.click(await field());
      expect(screen.getByRole('textbox', { name: 'Titre' })).toBeTruthy();
      await user.type(await field(), 'Un **gras**{Enter}deux');
      // Enter goes to a new line in a post.
      expect(((await field()) as HTMLTextAreaElement).value).toBe('Un **gras**\ndeux');
      await user.click(screen.getByRole('button', { name: 'Publier' }));
      expect((await screen.findByRole('alert')).textContent).toBe('Donnez un titre au post.');
      expect(((await field()) as HTMLTextAreaElement).value).toBe('Un **gras**\ndeux');
      await user.type(screen.getByRole('textbox', { name: 'Titre' }), 'Bienvenue');
      await user.keyboard('{Control>}{Enter}{/Control}');
      expect(await screen.findByRole('heading', { level: 2, name: 'Bienvenue' })).toBeTruthy();
      // The room's header carries the way back, and the post has its replies field.
      await user.type(await screen.findByRole('textbox', { name: 'Répondre' }), 'Merci !{Enter}');
      const replies = await screen.findByRole('list', { name: '1 réponse' });
      expect(within(replies).getByText('Merci !')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Posts' }));
      const list = await screen.findByRole('list', { name: 'Posts' });
      expect(list.textContent).toContain('1');
      // Back on the list, the focus is on the row that was open.
      await waitFor(() => expect(document.activeElement?.getAttribute('data-post')).toBeTruthy());
    });

    it('the text stays when the post cannot be published', async () => {
      const user = userEvent.setup();
      const id = await makeChannel('wiki');
      await renderApp(`/chat?c=${id}`);
      await user.click(await field());
      await user.type(screen.getByRole('textbox', { name: 'Titre' }), 'T');
      await user.type(await field(), 'Mon texte');
      server.use(http.post('/api/chat/conversations/:id/messages', () => HttpResponse.error()));
      await user.click(screen.getByRole('button', { name: 'Publier' }));
      expect((await screen.findByRole('alert')).textContent).toBe('Le post n’a pas pu être publié.');
      expect(((await field()) as HTMLTextAreaElement).value).toBe('Mon texte');
    });
  });

  it('a channel that is not a posts channel keeps the message list', async () => {
    await renderApp(`/chat?c=${GENERAL}`);
    await screen.findByRole('heading', { level: 1, name: 'général' });
    expect(screen.queryByRole('textbox', { name: /Écrire un post/ })).toBeNull();
  });

  describe('deleting', () => {
    const row = async (name: RegExp) => {
      const list = await screen.findByRole('list', { name: 'Posts' });
      return within(list).findByRole('button', { name });
    };

    it('a manager deletes a webhook post from the list, with its replies, staying in the list', async () => {
      const user = userEvent.setup();
      const id = await makeChannel('hooks');
      const card = { title: 'Disk', status: 'warn' as const, fields: [{ label: 'Host', value: 'dev' }] };
      const hookPost = addWebhookPost(id, 'Disk at 91 %', { card });
      addWebhookPost(id, 'ack', { parentId: hookPost });
      await send(id, { title: 'Keep', text: 'k' });
      await renderApp(`/chat?c=${id}`);
      await row(/^Disk/);
      await user.click(screen.getByRole('button', { name: /Plus : Disk/ }));
      await user.click(await screen.findByRole('menuitem', { name: 'Supprimer le post' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toContain('Le post et sa réponse seront supprimés pour tout le monde');
      await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      await waitFor(() => expect(screen.queryByText(/Disk/)).toBeNull());
      const list = await screen.findByRole('list', { name: 'Posts' });
      expect(within(list).getAllByRole('button', { name: /^Keep/ })).toHaveLength(1);
      const res = await fetch(`/api/chat/conversations/${id}/posts/${hookPost}`);
      const { post, replies } = (await res.json()) as {
        post: { deletedAt: string | null; card: unknown };
        replies: { deletedAt: string | null }[];
      };
      expect(post.deletedAt).toBeTruthy();
      expect(post.card).toBeNull();
      expect(replies.every((r) => r.deletedAt)).toBe(true);
    });

    it('the open post has a clear button, and after deleting it the list is back', async () => {
      const user = userEvent.setup();
      const id = await makeChannel('open');
      await send(id, { title: 'Mine', text: 'x' });
      await renderApp(`/chat?c=${id}`);
      await user.click(await row(/^Mine/));
      await user.click(await screen.findByRole('button', { name: 'Plus' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Supprimer le post' }));
      const dialog = await screen.findByRole('alertdialog');
      expect(dialog.textContent).toContain('Le post sera supprimé pour tout le monde');
      await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
      expect(await screen.findByText('Aucun post pour le moment.')).toBeTruthy();
    });

    it('a member who is not a manager has no delete button on the post of a webhook', async () => {
      setMyChatRole('member');
      const user = userEvent.setup();
      const id = await makeChannel('plain');
      setConversationCreator(id, '00000000-0000-4000-8000-0000000000aa');
      addWebhookPost(id, 'From CI');
      await renderApp(`/chat?c=${id}`);
      await user.click(await row(/^From CI/));
      await screen.findByRole('heading', { name: 'From CI' });
      expect(screen.queryByRole('button', { name: 'Plus' })).toBeNull();
    });
  });

  describe('a webhook message in an ordinary channel', () => {
    const menuOf = async (text: string) => {
      const msg = (await screen.findByText(text)).closest('[data-seq]') as HTMLElement;
      return within(msg);
    };

    it('a manager has « Supprimer le message » on a card, and confirms it', async () => {
      const user = userEvent.setup();
      await renderApp(`/chat?c=${SUPPORT}`);
      const m = await menuOf('Le service IMAP ne répond plus.');
      await user.click(m.getByRole('button', { name: 'Plus' }));
      await user.click(await screen.findByRole('menuitem', { name: 'Supprimer le message' }));
      const dialog = await screen.findByRole('alertdialog');
      await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
      await waitFor(() => expect(screen.queryByText('Le service IMAP ne répond plus.')).toBeNull());
    });

    it('the creator of the webhook, a plain member, has it; another member does not', async () => {
      setMyChatRole('member');
      setConversationCreator(SUPPORT, '00000000-0000-4000-8000-0000000000aa');
      setHookMine(true);
      const user = userEvent.setup();
      await renderApp(`/chat?c=${SUPPORT}`);
      const m = await menuOf('Le disque se remplit.');
      await waitFor(async () => {
        await user.click(m.getByRole('button', { name: 'Plus' }));
        expect(await screen.findByRole('menuitem', { name: 'Supprimer le message' })).toBeTruthy();
      });
    });

    it('a member who did not make the webhook has no delete', async () => {
      setMyChatRole('member');
      setConversationCreator(SUPPORT, '00000000-0000-4000-8000-0000000000aa');
      setHookMine(false);
      const user = userEvent.setup();
      await renderApp(`/chat?c=${SUPPORT}`);
      const m = await menuOf('Le disque se remplit.');
      await user.click(m.getByRole('button', { name: 'Plus' }));
      await screen.findByRole('menuitem', { name: 'Copier le texte' });
      expect(screen.queryByRole('menuitem', { name: 'Supprimer le message' })).toBeNull();
    });
  });

  it('the creator of a webhook, a plain member, deletes its post from the list; not another one', async () => {
    setMyChatRole('member');
    const user = userEvent.setup();
    const id = await makeChannel('mine');
    setConversationCreator(id, '00000000-0000-4000-8000-0000000000aa');
    addWebhookPost(id, 'Deploy done', { mine: true });
    addWebhookPost(id, 'Not mine', { mine: false });
    await renderApp(`/chat?c=${id}`);
    await user.click(await screen.findByRole('button', { name: /Plus : Deploy done/ }));
    expect(screen.queryByRole('button', { name: /Plus : Not mine/ })).toBeNull();
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer le post' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Les réponses des autres restent');
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    const list = await screen.findByRole('list', { name: 'Posts' });
    await waitFor(() => expect(within(list).queryByText(/Deploy done/)).toBeNull());
    expect(within(list).getByText(/Not mine/)).toBeTruthy();
  });

  describe('the files of a post', () => {
    it('shows them in the open post and in its replies, and counts them in the list', async () => {
      const user = userEvent.setup();
      const id = await makeChannel('fichiers');
      const post = await send(id, {
        title: 'Chantier',
        text: 'Voir les pièces',
        attachmentIds: await filesOf(id, 'plan.pdf'),
      });
      const reply = await upload(id, 'devis.pdf', 'application/pdf', pdfBytes(['Devis']) as BodyInit);
      await send(id, { parentId: post.message.id, text: 'Mon devis', attachmentIds: [reply] });
      await renderApp(`/chat?c=${id}`);
      const list = await screen.findByRole('list', { name: 'Posts' });
      const row = await within(list).findByRole('button', { name: /^Chantier/ });
      expect(row.getAttribute('aria-label')).toContain('3 fichiers');
      expect(row.textContent).toContain('3');
      await user.click(row);
      await screen.findByRole('heading', { level: 2, name: 'Chantier' });
      expect(await screen.findByText('plan.pdf')).toBeTruthy();
      expect(screen.getByText('devis.pdf')).toBeTruthy();
      expect(screen.getByRole('img', { name: /facade\.png/ })).toBeTruthy();
    });

    it('a post made only of a file shows it, with no empty text', async () => {
      const user = userEvent.setup();
      const id = await makeChannel('seul');
      const [pdf] = await filesOf(id, 'rapport.pdf');
      await send(id, { text: '', attachmentIds: [pdf] });
      await renderApp(`/chat?c=${id}`);
      const list = await screen.findByRole('list', { name: 'Posts' });
      const row = await within(list).findByRole('button', { name: /^rapport\.pdf/ });
      expect(row.getAttribute('aria-label')).toContain('1 fichier');
      await user.click(row);
      // It names the post, and its file under it.
      await waitFor(() => expect(screen.getAllByText('rapport.pdf').length).toBeGreaterThan(1));
    });

    it('editing the text of a post keeps its files', async () => {
      const user = userEvent.setup();
      const id = await makeChannel('edition');
      await send(id, { title: 'Plan', text: 'a', attachmentIds: await filesOf(id, 'plan.pdf') });
      await renderApp(`/chat?c=${id}`);
      const list = await screen.findByRole('list', { name: 'Posts' });
      await user.click(await within(list).findByRole('button', { name: /^Plan/ }));
      await user.click(await screen.findByRole('button', { name: 'Modifier le post' }));
      const body = await screen.findByRole('textbox', { name: 'Contenu' });
      expect(screen.getByText('plan.pdf')).toBeTruthy();
      await user.click(body);
      await user.keyboard('{Control>}{End}{/Control}b{Control>}{Enter}{/Control}');
      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Contenu' })).toBeNull());
      expect(screen.getByText('ab')).toBeTruthy();
      expect(screen.getByText('plan.pdf')).toBeTruthy();
    });
  });

  describe('the look of the list', () => {
    it('groups posts by day, names them by their heading, says the status in words', async () => {
      const user = userEvent.setup();
      const id = await makeChannel('veille');
      const card = { title: null, status: 'warn' as const, fields: [] };
      addWebhookPost(id, '**Rapport hebdo** : semaine calme\nSeul à-faire : Plesk.', { card });
      await send(id, { title: 'Titre de la personne', text: 'Le texte du post' });
      await renderApp(`/chat?c=${id}`);
      const list = await screen.findByRole('list', { name: 'Posts' });
      expect(await within(list).findByRole('heading', { name: 'Aujourd’hui' })).toBeTruthy();
      const hook = await within(list).findByRole('button', {
        name: /^Rapport hebdo : semaine calme, Monitoring, Attention/,
      });
      expect(hook.textContent).not.toContain('**');
      // The preview carries what follows the heading; no reply count when there is none.
      expect(hook.textContent).toContain('Seul à-faire : Plesk.');
      expect(hook.textContent).not.toContain('réponse');
      // A person's post: the preview is the start of the text, the author only when there is nothing else.
      const mine = within(list).getByRole('button', { name: /^Titre de la personne/ });
      expect(mine.textContent).toContain('Le texte du post');
      await user.click(hook);
      expect(
        await screen.findByRole('heading', { level: 2, name: 'Rapport hebdo : semaine calme' }),
      ).toBeTruthy();
    });

    it('does not show a webhook title twice in the open post', async () => {
      const user = userEvent.setup();
      const id = await makeChannel('titres');
      addWebhookPost(id, 'Détails', {
        title: 'Rapport',
        card: { title: 'Rapport', status: 'ok', fields: [{ label: 'Hôte', value: 'dev' }] },
      });
      await renderApp(`/chat?c=${id}`);
      await user.click(await screen.findByRole('button', { name: /^Rapport/ }));
      await screen.findByRole('heading', { level: 2, name: 'Rapport' });
      expect(screen.getAllByText('Rapport')).toHaveLength(1);
      expect(screen.getByText('dev')).toBeTruthy();
    });
  });

  describe('the mark before a name', () => {
    it('shows a leading emoji as the mark and not in the title; no mark and no room without one', async () => {
      const user = userEvent.setup();
      const id = await makeChannel('marques');
      await send(id, { title: '🔴 Disque plein', text: 'a' });
      await send(id, { title: '🎉 Version 2', text: 'b' });
      await send(id, { title: 'Sans rien', text: 'c' });
      await renderApp(`/chat?c=${id}`);
      const list = await screen.findByRole('list', { name: 'Posts' });
      const rowOf = (re: RegExp) => within(list).getByRole('button', { name: re });
      const disk = await within(list).findByRole('button', { name: /^🔴 Disque plein/ });
      expect(disk.querySelector('[class*="_postTitle_"]')?.textContent).toBe('Disque plein');
      expect(disk.querySelector('[class*="dot"]')).toBeTruthy();
      const party = rowOf(/^🎉 Version 2/);
      expect(party.querySelector('[class*="_postTitle_"]')?.textContent).toBe('Version 2');
      expect(party.querySelector('[class*="postMark"]')?.textContent).toBe('🎉');
      const plain = rowOf(/^Sans rien/);
      expect(plain.querySelector('[class*="postMark"], [class*="dot"]')).toBeNull();
      expect(plain.querySelector('[class*="postTitleLine"]')?.children).toHaveLength(1);
      await user.click(party);
      expect(await screen.findByRole('heading', { level: 2, name: 'Version 2' })).toBeTruthy();
    });
  });
});
