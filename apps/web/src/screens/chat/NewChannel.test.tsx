// A channel someone else put the reader in (specs/api/chat.md#new-channels): a dot until it is opened, never a number.
import type { ChatConversation } from '@plimail/contract';
import { act, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { tb } from './moreStrings.ts';
import { tc } from './strings.ts';

const GENERAL = fx.id(7102);

type Mock = {
  addedTo(name: string): string;
  incoming(conversationId: string, text: string, username?: string): void;
};
const mock = () => (window as unknown as { __mockChat: Mock }).__mockChat;

let marks: { id: string; seq: string }[];
beforeEach(() => {
  marks = [];
  // Seen only: the mock's own handler still answers.
  server.events.on('request:start', spy);
});
afterEach(() => {
  server.events.removeListener('request:start', spy);
  const own = document as unknown as Record<string, unknown>;
  delete own.hasFocus;
});
function spy({ request }: { request: Request }) {
  const at = /\/api\/chat\/conversations\/([^/]+)\/read$/.exec(new URL(request.url).pathname);
  if (at?.[1]) {
    const id = at[1];
    void request
      .clone()
      .json()
      .then((body: { seq: string }) => marks.push({ id, seq: body.seq }));
  }
}

const list = async () => {
  const conversations = await fetch('/api/chat/conversations').then((r) => r.json());
  return (conversations as { conversations: ChatConversation[] }).conversations;
};
const row = (name: string) =>
  within(screen.getByRole('navigation', { name: tc.nav }))
    .getByText(name)
    .closest('a') as HTMLElement;
const dot = (name: string) => within(row(name)).queryByText(tb.menu.newChannel);
const settle = () => act(() => new Promise((r) => setTimeout(r, 300)));
function focusWindow(focused: boolean) {
  Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => focused });
  act(() => void window.dispatchEvent(new Event(focused ? 'focus' : 'blur')));
}

describe('a channel someone else put you in', () => {
  it('has a dot and no number; once something is unread in it, the count says it', async () => {
    const app = await renderApp(`/chat?c=${GENERAL}`);
    await waitFor(() => expect(row('général')).toBeTruthy());
    const id = mock().addedTo('projet');
    await app.queryClient.invalidateQueries({ queryKey: ['chat.conversations'] });
    await waitFor(() => expect(dot('projet')).toBeTruthy());
    expect(row('projet').textContent).toBe(`projet${tb.menu.newChannel}`);
    // Absent from an older server: no dot.
    expect(dot('général')).toBeNull();
    mock().incoming(id, 'Bonjour', 'theo');
    await app.queryClient.invalidateQueries({ queryKey: ['chat.conversations'] });
    await waitFor(() => expect(row('projet').textContent).toContain('1'));
    expect(dot('projet')).toBeNull();
    expect(marks.filter((m) => m.id === id)).toEqual([]);
  });

  it('loses the dot when opened, and an empty one is marked "0", once', async () => {
    const user = userEvent.setup();
    const app = await renderApp(`/chat?c=${GENERAL}`);
    await waitFor(() => expect(row('général')).toBeTruthy());
    const id = mock().addedTo('projet');
    await app.queryClient.invalidateQueries({ queryKey: ['chat.conversations'] });
    await waitFor(() => expect(dot('projet')).toBeTruthy());
    await user.click(row('projet'));
    await waitFor(() => expect(marks.filter((m) => m.id === id)).toEqual([{ id, seq: '0' }]));
    await waitFor(() => expect(dot('projet')).toBeNull());
    await settle();
    expect(marks.filter((m) => m.id === id)).toHaveLength(1);
    expect((await list()).find((c) => c.id === id)?.isNew).toBeUndefined();
  });

  it('is marked with its last message when nothing in it is unread', async () => {
    // As the server says it of a channel with older messages: all read, and new.
    const conversations = (await list()).map((c) =>
      c.id === GENERAL ? { ...c, unread: 0, lastReadSeq: c.lastMessage?.seq ?? '0', isNew: true } : c,
    );
    const last = conversations.find((c) => c.id === GENERAL)?.lastMessage?.seq;
    expect(last).toBeDefined();
    server.use(
      http.get('*/api/chat/conversations', () =>
        HttpResponse.json({
          conversations:
            marks.length > 0 ? conversations.map((c) => ({ ...c, isNew: false })) : conversations,
        }),
      ),
    );
    await renderApp(`/chat?c=${GENERAL}`);
    await waitFor(() => expect(marks).toEqual([{ id: GENERAL, seq: last }]));
    await waitFor(() => expect(dot('général')).toBeNull());
    await settle();
    expect(marks).toHaveLength(1);
  });

  it('keeps the dot and is not marked while nobody looks at the window', async () => {
    const user = userEvent.setup();
    const app = await renderApp(`/chat?c=${GENERAL}`);
    await waitFor(() => expect(row('général')).toBeTruthy());
    const id = mock().addedTo('projet');
    await app.queryClient.invalidateQueries({ queryKey: ['chat.conversations'] });
    await waitFor(() => expect(dot('projet')).toBeTruthy());
    await user.click(row('projet'));
    // Opened, and the window loses the focus before anyone saw it: take the mark back to that state.
    await waitFor(() => expect(marks).not.toEqual([]));
    marks = [];
    focusWindow(false);
    const other = mock().addedTo('annonces');
    await app.queryClient.invalidateQueries({ queryKey: ['chat.conversations'] });
    await waitFor(() => expect(dot('annonces')).toBeTruthy());
    await user.click(row('annonces'));
    await settle();
    expect(marks).toEqual([]);
    expect(dot('annonces')).toBeTruthy();
    focusWindow(true);
    await waitFor(() => expect(marks).toEqual([{ id: other, seq: '0' }]));
    await waitFor(() => expect(dot('annonces')).toBeNull());
  });
});
