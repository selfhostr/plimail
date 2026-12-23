// The view of the Messagerie lists: the posts read like the messages (newest at the bottom), the arrow back to the
// latest, and the place kept when going elsewhere and back. jsdom does not lay out: the sizes are given to the scroller.
import { fireEvent, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { forgetScrollMemory } from './scrollView.ts';

async function makeChannel(name: string, posts: boolean): Promise<string> {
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

/** Sizes for an element jsdom cannot measure; `top` can be changed, as a scroll does. */
function measure(el: HTMLElement, o: { height: number; client: number; top: number }) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => o.height });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => o.client });
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => o.top,
    set: (v: number) => {
      o.top = v;
    },
  });
  el.scrollTo = ((arg: ScrollToOptions) => {
    o.top = arg.top ?? 0;
  }) as typeof el.scrollTo;
}

beforeEach(() => forgetScrollMemory());

describe('posts list', () => {
  it('shows the oldest post first and the newest last, the days in the same order', async () => {
    const id = await makeChannel('wiki', true);
    await send(id, { title: 'Premier', text: 'a' });
    await send(id, { title: 'Deuxième', text: 'b' });
    await send(id, { title: 'Troisième', text: 'c' });
    await renderApp(`/chat?c=${id}`);
    const list = await screen.findByRole('list', { name: 'Posts' });
    await within(list).findByRole('button', { name: /^Troisième/ });
    const names = within(list)
      .getAllByRole('button', { name: /^(Premier|Deuxième|Troisième)/ })
      .map((b) => b.getAttribute('aria-label')?.split(',')[0]);
    expect(names).toEqual(['Premier', 'Deuxième', 'Troisième']);
  });

  it('opens at the end of the list: the arrow is not shown until the reader goes up by more than a screen', async () => {
    const id = await makeChannel('wiki', true);
    await send(id, { title: 'Premier', text: 'a' });
    await renderApp(`/chat?c=${id}`);
    const list = await screen.findByRole('list', { name: 'Posts' });
    await within(list).findByRole('button', { name: /^Premier/ });
    const scroller = list.closest('[class*="postsScroll"]') as HTMLElement;
    const o = { height: 3000, client: 600, top: 2400 };
    measure(scroller, o);
    fireEvent.scroll(scroller);
    expect(screen.queryByRole('button', { name: 'Revenir au dernier post' })).toBeNull();
    o.top = 1000;
    fireEvent.scroll(scroller);
    const arrow = await screen.findByRole('button', { name: 'Revenir au dernier post' });
    await userEvent.setup().click(arrow);
    expect(o.top).toBe(3000);
    o.top = 2400;
    fireEvent.scroll(scroller);
    await screen.findByRole('list', { name: 'Posts' });
    expect(screen.queryByRole('button', { name: 'Revenir au dernier post' })).toBeNull();
  });
});

describe('messages', () => {
  it('the arrow brings back to the latest message, with the number that came meanwhile', async () => {
    const id = await makeChannel('general2', false);
    await send(id, { text: 'un' });
    await renderApp(`/chat?c=${id}`);
    await screen.findByText('un');
    const scroller = screen.getByRole('list', { name: /general2/ }).parentElement as HTMLElement;
    const o = { height: 3000, client: 600, top: 400 };
    measure(scroller, o);
    fireEvent.scroll(scroller);
    const arrow = await screen.findByRole('button', { name: 'Revenir au dernier message' });
    expect(arrow).toBeTruthy();
    await send(id, { text: 'deux' });
    await send(id, { text: 'trois' });
    await screen.findByText('trois');
    expect(await screen.findByRole('button', { name: 'Revenir au dernier message (2)' })).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: /^Revenir au dernier message/ }));
    expect(o.top).toBe(3000);
  });

  it('the arrow is a single one in a view of older messages', async () => {
    const id = await makeChannel('general3', false);
    await send(id, { text: 'un' });
    await renderApp(`/chat?c=${id}`);
    await screen.findByText('un');
    expect(screen.queryAllByRole('button', { name: /Revenir au dernier message/ }).length).toBe(0);
  });
});

describe('a view at the end', () => {
  it('stays there when the field below grows (the bar of a reply) or a picture loads', async () => {
    const Real = globalThis.ResizeObserver;
    const seen: { run: () => void; on: Element[] }[] = [];
    globalThis.ResizeObserver = class {
      private readonly me: { run: () => void; on: Element[] };
      constructor(run: () => void) {
        this.me = { run, on: [] };
        seen.push(this.me);
      }
      observe(el: Element) {
        this.me.on.push(el);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      await renderApp('/chat?c=00000000-0000-4000-8000-000000007102');
      const list = await screen.findByRole('list', { name: '#général' });
      const view = list.parentElement as HTMLElement;
      const sizes = { height: 2000, client: 400, top: 1560 };
      measure(view, sizes);
      const watching = seen.filter((o) => o.on.includes(view) && o.on.includes(list));
      expect(watching).toHaveLength(1);
      watching[0]?.run();
      expect(sizes.top).toBe(2000);
    } finally {
      globalThis.ResizeObserver = Real;
    }
  });
});
