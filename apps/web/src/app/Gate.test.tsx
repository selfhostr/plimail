// The Gate binds the page to the signed-in user before the app mounts: a call a screen fires on mount already
// says which user it is for. With several users signed in on the browser, the server refuses a call without
// `X-Plimail-User` (428), so a screen that posts on mount would fail on its first try otherwise.
import { route } from '@plimail/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { useEffect, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { setExpectedUser, USER_HEADER, withActiveUser } from './activeUser.ts';
import { Gate } from './Gate.tsx';

afterEach(() => setExpectedUser(null));

/** Posts once on mount, as a screen that marks something read or registers a push subscription. */
function PostsOnMount() {
  const [status, setStatus] = useState<number | null>(null);
  useEffect(() => {
    void withActiveUser(fetch, () => {})('/api/test/on-mount', { method: 'POST' }).then((r) =>
      setStatus(r.status),
    );
  }, []);
  return <p>{status === null ? 'pending' : `status ${status}`}</p>;
}

describe('Gate', () => {
  it('sets the expected user before the app mounts, so a POST on mount carries it', async () => {
    const sent: Array<string | null> = [];
    server.use(
      http.get(`*${route('auth.me').path}`, () => HttpResponse.json({ user: fx.me })),
      // Several users signed in on this browser: a call that does not say for whom is refused.
      http.post('*/api/test/on-mount', ({ request }) => {
        const user = request.headers.get(USER_HEADER);
        sent.push(user);
        return user === fx.me.id
          ? HttpResponse.json({ ok: true })
          : HttpResponse.json({ error: 'Which user?', code: 'user_required' }, { status: 428 });
      }),
    );
    const rootRoute = createRootRoute({
      component: () => (
        <Gate>
          <PostsOnMount />
        </Gate>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ['/'] }),
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('status 200')).toBeTruthy();
    expect(sent).toEqual([fx.me.id]);
  });
});
