// What shows beside a channel in the column when someone posts in it, and what is marked read: nothing nobody saw.
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { tc } from './strings.ts';

type Mock = { incoming(conversationId: string, text: string, username?: string): void };
const incoming = (id: string, text: string, username?: string) =>
  act(async () => (window as unknown as { __mockChat: Mock }).__mockChat.incoming(id, text, username));

const json = (path: string, body: object) =>
  fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).then((r) => r.json());
const makePosts = async (name: string): Promise<string> =>
  (await json('/api/chat/teams', { name, memberIds: [fx.me.id], posts: true })).team.id;
const send = (id: string, body: object) => json(`/api/chat/conversations/${id}/messages`, body);
const unreadOf = async (id: string): Promise<number> => {
  const { conversations } = await fetch('/api/chat/conversations').then((r) => r.json());
  return conversations.find((c: { id: string }) => c.id === id).unread;
};
const row = (name: string) => {
  const link = within(screen.getByRole('navigation', { name: tc.nav }))
    .getByText(name)
    .closest('a');
  return link as HTMLElement;
};

function show(visible: boolean) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (visible ? 'visible' : 'hidden'),
  });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}
function focusWindow(focused: boolean) {
  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => focused });
  act(() => void window.dispatchEvent(new Event(focused ? 'focus' : 'blur')));
}
afterEach(() => {
  const own = document as unknown as Record<string, unknown>;
  delete own.visibilityState;
  delete own.hasFocus;
});

describe('a new post in a posts channel', () => {
  it('shows beside the channel at once, from a person and from a webhook, and still after a reload', async () => {
    const wiki = await makePosts('wiki');
    const infos = await makePosts('infos');
    await renderApp(`/chat?c=${infos}`);
    await waitFor(() => expect(row('wiki')).toBeTruthy());
    await incoming(wiki, 'De Théo');
    await waitFor(() => expect(row('wiki').textContent).toContain('1'));
    // No author: as a webhook's.
    await incoming(wiki, 'D’un webhook', 'nobody');
    await waitFor(() => expect(row('wiki').textContent).toContain('2'));
    expect(await unreadOf(wiki)).toBe(2);
  });

  it('is not marked read in a window that lost the focus; it is once the window is looked at', async () => {
    const wiki = await makePosts('wiki');
    await send(wiki, { title: 'Premier', text: 'a' });
    await renderApp(`/chat?c=${wiki}`);
    await screen.findByRole('button', { name: /^Premier/ });
    focusWindow(false);
    await incoming(wiki, 'Pendant ce temps');
    await screen.findByRole('button', { name: /^Pendant ce temps/ });
    await waitFor(() => expect(row('wiki').textContent).toContain('1'));
    expect(await unreadOf(wiki)).toBe(1);
    focusWindow(true);
    await waitFor(async () => expect(await unreadOf(wiki)).toBe(0));
  });

  it('is not marked read in a hidden tab; it is once the tab is shown', async () => {
    const wiki = await makePosts('wiki');
    await send(wiki, { title: 'Premier', text: 'a' });
    await renderApp(`/chat?c=${wiki}`);
    await screen.findByRole('button', { name: /^Premier/ });
    show(false);
    await incoming(wiki, 'Pendant ce temps');
    // The event is written in the history at once, hidden or not; the lists are read again when the tab shows.
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(await unreadOf(wiki)).toBe(1);
    show(true);
    await screen.findByRole('button', { name: /^Pendant ce temps/ });
    await waitFor(async () => expect(await unreadOf(wiki)).toBe(0));
  });

  it('stays unread behind another open post, until the list is back', async () => {
    const wiki = await makePosts('wiki');
    await send(wiki, { title: 'Premier', text: 'a' });
    await renderApp(`/chat?c=${wiki}`);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Premier/ }));
    await screen.findByRole('heading', { name: 'Premier' });
    await incoming(wiki, 'Un autre post');
    await waitFor(() => expect(row('wiki').textContent).toContain('1'));
    expect(await unreadOf(wiki)).toBe(1);
    await user.click(screen.getByRole('button', { name: tc.posts.back }));
    await waitFor(async () => expect(await unreadOf(wiki)).toBe(0));
  });
});

describe('a computer that wakes up without a network', () => {
  it('marks the conversation read once the network is back, without asking in a loop meanwhile', async () => {
    const wiki = await makePosts('wiki');
    await send(wiki, { title: 'Premier', text: 'a' });
    await renderApp(`/chat?c=${wiki}`);
    await screen.findByRole('button', { name: /^Premier/ });
    focusWindow(false);
    await incoming(wiki, 'Pendant la veille');
    await waitFor(() => expect(row('wiki').textContent).toContain('1'));
    let asked = 0;
    let down = true;
    server.use(
      http.post('*/api/chat/conversations/:id/read', () => {
        if (!down) return undefined;
        asked += 1;
        return HttpResponse.error();
      }),
    );
    focusWindow(true);
    await waitFor(() => expect(asked).toBe(1));
    await act(() => new Promise((r) => setTimeout(r, 500)));
    expect(asked).toBe(1);
    expect(await unreadOf(wiki)).toBe(1);
    down = false;
    focusWindow(false);
    focusWindow(true);
    await waitFor(async () => expect(await unreadOf(wiki)).toBe(0));
  });
});
