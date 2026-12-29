// The cards of the links in a message (specs/api/chat.md#link-previews), against the mock server (mocks/chat.ts).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { addPersonPost } from '../../mocks/chat.ts';
import * as fx from '../../mocks/fixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { LinkPreviews } from './LinkPreviews.tsx';

const GENERAL = '00000000-0000-4000-8000-000000007102';
const VIDEO = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';
const TOOL = 'https://example.com/outil';
const POST = 'https://x.com/atelier/status/123?s=46';

async function openGeneral() {
  const user = userEvent.setup();
  const view = await renderApp(`/chat?c=${GENERAL}`);
  await screen.findByRole('heading', { level: 1, name: 'général' });
  await screen.findByText('C’est noté, je confirme avant ce soir.');
  const say = async (text: string) => {
    await user.type(screen.getByRole('textbox', { name: /Écrire/ }), `${text}{Enter}`);
  };
  return { user, say, ...view };
}
const incoming = (text: string) =>
  (window as unknown as { __mockChat: { incoming: (c: string, t: string) => void } }).__mockChat.incoming(
    GENERAL,
    text,
  );
const rowOf = (el: HTMLElement) => el.closest('[data-seq]') as HTMLElement;
/** The card: the link that says the title of the page (the address in the text is another link). */
const card = (title: RegExp) => screen.findByRole('link', { name: title }, { timeout: 10_000 });

describe('link previews', () => {
  it('show under one’s message once read, open the link in a new tab, and do not mark it as edited', async () => {
    const { say } = await openGeneral();
    await say(`Regardez ${VIDEO}`);
    const link = await screen.findByRole('link', { name: VIDEO });
    expect(link.getAttribute('target')).toBe('_blank');
    const c = await card(/Big Buck Bunny/);
    expect(c.getAttribute('href')).toBe(VIDEO);
    expect(c.getAttribute('target')).toBe('_blank');
    expect(c.getAttribute('rel')).toBe('noopener noreferrer');
    expect(within(c).getByText('YouTube')).toBeTruthy();
    // The picture comes through the server, its place known before it loads.
    const img = c.querySelector('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toMatch(/^\/api\/chat\/conversations\/.+\/previews\/.+\/image$/);
    expect([img.getAttribute('width'), img.getAttribute('height')]).toEqual(['480', '360']);
    expect(within(rowOf(c)).queryByText('(modifié)')).toBeNull();
  });

  it('are taken off by the author with the keyboard', async () => {
    const { user, say } = await openGeneral();
    await say(`${TOOL} et ${POST}`);
    const c = await card(/Rabot/);
    c.focus();
    await user.tab();
    expect(document.activeElement?.getAttribute('aria-label')).toBe(
      'Retirer l’aperçu de Rabot n° 4, semelle en fonte',
    );
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('link', { name: /Rabot/ })).toBeNull());
    expect(await card(/Atelier Martin/)).toBeTruthy();
  });

  it('have no cross on someone else’s message, and lose a picture that does not load', async () => {
    await openGeneral();
    incoming(`Voilà ${TOOL}`);
    const c = await card(/Rabot/);
    expect(within(rowOf(c)).queryByRole('button', { name: /Retirer/ })).toBeNull();
    fireEvent.error(c.querySelector('img') as HTMLImageElement);
    expect(c.querySelector('img')).toBeNull();
    expect(within(c).getByText(/Livré affûté/)).toBeTruthy();
  });

  it('make one block with a message that is nothing but the link', async () => {
    await openGeneral();
    incoming(TOOL);
    const c = await card(/Rabot/);
    expect(within(c).getByText(TOOL)).toBeTruthy();
    expect(within(rowOf(c)).getAllByRole('link')).toHaveLength(1);
    expect(c.getAttribute('href')).toBe(TOOL);
  });

  it('keep the text of a message that says more than the link', async () => {
    await openGeneral();
    incoming(`Voilà ${TOOL}`);
    const c = await card(/Rabot/);
    expect(within(c).queryByText(TOOL)).toBeNull();
    expect(within(rowOf(c)).getByRole('link', { name: TOOL })).not.toBe(c);
  });

  it('show nothing for a page that gave nothing', async () => {
    await openGeneral();
    incoming('Rien ici https://example.com/inconnu');
    const link = await screen.findByRole('link', { name: 'https://example.com/inconnu' });
    await new Promise((r) => setTimeout(r, 300));
    expect(within(rowOf(link)).getAllByRole('link')).toEqual([link]);
  });
});

describe('link previews in a posts channel', () => {
  const send = async (id: string, body: object) =>
    (
      (await (
        await fetch(`/api/chat/conversations/${id}/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
      ).json()) as { message: { id: string } }
    ).message.id;
  const channel = async () => {
    const res = await fetch('/api/chat/teams', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'liens', memberIds: [fx.me.id], posts: true }),
    });
    return ((await res.json()) as { team: { id: string } }).team.id;
  };
  const openPost = async (id: string, name: RegExp) => {
    const user = userEvent.setup();
    await renderApp(`/chat?c=${id}`);
    const list = await screen.findByRole('list', { name: 'Posts' });
    await user.click(await within(list).findByRole('button', { name }));
    return user;
  };

  it('show under the post and under a reply, and their author takes them off', async () => {
    const id = await channel();
    const parentId = await send(id, { title: 'Outils', text: `Le rabot ${TOOL}` });
    await send(id, { parentId, text: `Vu sur ${POST}` });
    const user = await openPost(id, /^Outils/);
    const post = await card(/Rabot/);
    expect(post.closest('article')).toBeTruthy();
    expect(post.getAttribute('href')).toBe(TOOL);
    const reply = await card(/Atelier Martin/);
    expect(reply.closest('li')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Retirer l’aperçu de Atelier Martin/ }));
    await waitFor(() => expect(screen.queryByRole('link', { name: /Atelier Martin/ })).toBeNull());
    await user.click(screen.getByRole('button', { name: /Retirer l’aperçu de Rabot/ }));
    await waitFor(() => expect(screen.queryByRole('link', { name: /Rabot/ })).toBeNull());
    expect(screen.queryByText('(modifié)')).toBeNull();
  });

  it('have no cross on someone else’s post', async () => {
    const id = await channel();
    addPersonPost(id, `Voici ${TOOL}`, { title: 'Trouvaille' });
    await openPost(id, /^Trouvaille/);
    await card(/Rabot/);
    expect(screen.queryByRole('button', { name: /Retirer/ })).toBeNull();
  });
});

it('never makes a script of the address of a card, whatever the server kept', () => {
  const preview = { id: 'p', siteName: 'Site', title: 'Titre', description: null, video: false, image: null };
  const hrefs = ['javascript:alert(1)', 'data:text/html,x', 'https://example.com/'].map((url) => {
    const { container, unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <LinkPreviews previews={[{ ...preview, url }]} conversationId="c" messageId="m" own={false} />
      </QueryClientProvider>,
    );
    const href = container.querySelector('a')?.getAttribute('href');
    unmount();
    return href;
  });
  expect(hrefs).toEqual([null, null, 'https://example.com/']);
});
