import { act, fireEvent, render, screen } from '@testing-library/react';
import { type ComponentType, Suspense } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ErrorBoundary } from '../pages/ErrorBoundary.tsx';
import { t } from '../strings.ts';
import { filesLost, lazy, lazyPart, lazyScreen } from './lazyFile.tsx';
import { RETRY_MS } from './unfinished.ts';
import { registerUnsaved } from './unsaved.ts';
import { whenOpened } from './whenOpened.tsx';

const file = { Page: ({ to }: { to: string }) => <p>page {to}</p> };
const lostModule = () =>
  new TypeError('Failed to fetch dynamically imported module: http://x/assets/Page.js');
const lostStyles = () => new Error('Unable to preload CSS for http://x/assets/Page.css');

let online = true;
/** What the server answers when it is asked whether it is there; null: nothing. */
let answer: number | null = 200;
beforeEach(() => {
  online = true;
  answer = 200;
  vi.useFakeTimers();
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', async () => {
    if (answer === null) throw new TypeError('Failed to fetch');
    return new Response(null, { status: answer });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const network = async (on: boolean) => {
  online = on;
  await act(async () => window.dispatchEvent(new Event(on ? 'online' : 'offline')));
  await wait();
};
const reloads = () => Object.keys(sessionStorage).filter((k) => k.startsWith('tanstack_router_reload:'));

async function show(Page: ComponentType<{ to: string }>) {
  await act(async () =>
    render(
      <ErrorBoundary>
        <p>the list</p>
        <Suspense fallback={<p>the fallback</p>}>
          <Page to="you" />
        </Suspense>
      </ErrorBoundary>,
    ),
  );
  await wait();
}

it.each([
  ['module', lostModule],
  ['stylesheet', lostStyles],
])('a part whose %s is lost with the network keeps its fallback, and comes back with it', async (_, lost) => {
  const load = vi.fn(async () => file);
  load.mockRejectedValueOnce(lost());
  online = false;
  await show(lazyPart(load, 'Page'));
  await wait(3 * RETRY_MS);
  expect(screen.getByText('the list')).toBeTruthy();
  expect(screen.getByText('the fallback')).toBeTruthy();
  expect(load).toHaveBeenCalledTimes(1);
  expect(reloads()).toEqual([]);

  await network(true);
  expect(screen.getByText('page you')).toBeTruthy();
  expect(filesLost()).toBe(false);
});

it('a part of React’s own `lazy` is waited for too', async () => {
  const load = vi.fn(async () => ({ default: file.Page }));
  load.mockRejectedValueOnce(lostModule());
  online = false;
  await show(lazy(load));
  expect(screen.getByText('the fallback')).toBeTruthy();
  await network(true);
  expect(screen.getByText('page you')).toBeTruthy();
});

it('a screen says so in its own place, and « Réessayer » asks for it again', async () => {
  const load = vi.fn(async () => file);
  load.mockRejectedValueOnce(lostModule());
  // The browser believes in its network; nothing answers.
  answer = null;
  const Page = lazyScreen(load, 'Page');
  // As the loader of a route does: it must end, or the page would never change.
  await Page.preload?.();
  await show(Page);
  expect(screen.getByText('the list')).toBeTruthy();
  expect(screen.getByText(t.state.loadFailed)).toBeTruthy();
  expect(reloads()).toEqual([]);

  answer = 200;
  fireEvent.click(screen.getByRole('button', { name: t.state.retry }));
  await wait();
  expect(screen.getByText('page you')).toBeTruthy();
});

it.each([
  ['module', lostModule],
  ['stylesheet', lostStyles],
])('a %s the server no longer has loads the page again, once', async (_, lost) => {
  await show(lazyPart(async (): Promise<typeof file> => Promise.reject(lost()), 'Page'));
  expect(reloads()).toHaveLength(1);
  expect(screen.queryByText(t.state.loadFailed)).toBeNull();
});

it('a file gone while the network was away does not load the page under a text the server does not have', async () => {
  let risk = true;
  const stop = registerUnsaved({ atRisk: () => risk, keep: () => true });
  online = false;
  await show(lazyPart(async (): Promise<typeof file> => Promise.reject(lostModule()), 'Page'));
  await network(true);
  await wait(3 * RETRY_MS);
  expect(reloads()).toEqual([]);
  expect(screen.getByText('the list')).toBeTruthy();
  risk = false;
  await wait(RETRY_MS);
  expect(reloads()).toHaveLength(1);
  stop();
});

it('a window whose file is lost does not keep the keys from the rest of the page', async () => {
  const load = vi.fn(async () => file);
  load.mockRejectedValueOnce(lostModule());
  online = false;
  await show(whenOpened(lazyPart(load, 'Page'), () => true));
  const heard = vi.fn();
  document.addEventListener('keydown', heard);
  fireEvent.keyDown(document.body, { key: 'a' });
  document.removeEventListener('keydown', heard);
  expect(heard).toHaveBeenCalledTimes(1);
  await network(true);
  expect(screen.getByText('page you')).toBeTruthy();
});
