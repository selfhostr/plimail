import { route } from '@plimail/client';
import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { expectedUser, setExpectedUser, USER_HEADER, withActiveUser } from '../app/activeUser.ts';
import { resetMockSession } from '../mocks/authHandlers.ts';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { renderApp } from '../test/renderApp.tsx';

afterEach(() => {
  server.events.removeAllListeners();
  setExpectedUser(null);
  resetMockSession();
});

const PUBLIC_ID = '00000000-0000-4000-8000-0000000000ff';
const { hasPassword: _p, hasLockPin: _l, lockPinLength: _n, locked: _k, ...noe } = fx.me;
const pub = { ...noe, id: PUBLIC_ID, username: 'public', displayName: 'Public', isAdmin: false };
const NOE_HANDLE = 'a'.repeat(32);
const PUB_HANDLE = 'b'.repeat(32);

/** Two users signed in on the browser, Noé active; a switch makes Public the one `auth.me` answers. */
function twoUsers() {
  let active: 'noe' | 'public' = 'noe';
  const seen: Array<{ path: string; user: string | null }> = [];
  server.events.on('request:start', ({ request }) => {
    seen.push({ path: new URL(request.url).pathname, user: request.headers.get(USER_HEADER) });
  });
  server.use(
    http.get(`*${route('auth.me').path}`, () =>
      HttpResponse.json({
        user: {
          ...(active === 'noe'
            ? fx.me
            : { ...pub, hasPassword: true, hasLockPin: false, lockPinLength: null, locked: false }),
        },
      }),
    ),
    http.get(`*${route('auth.browserSessions').path}`, () =>
      HttpResponse.json({
        sessions: [
          { id: NOE_HANDLE, active: active === 'noe', locked: false, user: noe },
          { id: PUB_HANDLE, active: active === 'public', locked: false, user: pub },
        ].sort((a, b) => Number(b.active) - Number(a.active)),
        max: 5,
      }),
    ),
    http.post(`*/api/auth/browser-sessions/:id/switch`, ({ params }) => {
      if (params.id !== PUB_HANDLE) return HttpResponse.json({ error: 'Session not found' }, { status: 404 });
      active = 'public';
      return HttpResponse.json({ user: pub, locked: false });
    }),
  );
  return { seen, active: () => active };
}

async function openProfile(name: RegExp) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name }));
  return user;
}

describe('account switcher in the profile menu', () => {
  it('lists the other signed-in user and switches to it: new user, cache dropped, calls bound to it', async () => {
    const { seen } = twoUsers();
    const { router } = await renderApp('/mail');
    const user = await openProfile(/^Noé ?Profil et réglages$/);
    const item = await screen.findByRole('menuitem', { name: 'Passer à Public' });
    expect(screen.getByRole('menuitem', { name: 'Ajouter un utilisateur' })).toBeTruthy();
    // Once Noé is known, the calls say they are for Noé.
    expect(seen.some((r) => r.user === fx.me.id)).toBe(true);

    seen.length = 0;
    await user.click(item);
    await waitFor(() => expect(seen.some((r) => r.path.endsWith('/switch'))).toBe(true));
    await screen.findByRole('button', { name: /^Public ?Profil et réglages$/ });
    expect(router.state.location.pathname).toBe('/mail');
    expect(expectedUser()).toBe(PUBLIC_ID);
    // After the switch, nothing goes out in Noé's name: the cache was dropped and refetched for Public.
    expect(seen.filter((r) => r.user === fx.me.id).map((r) => r.path)).toEqual([
      `/api/auth/browser-sessions/${PUB_HANDLE}/switch`,
    ]);
    // Every call after the switch is bound to Public.
    expect(seen.slice(1).every((r) => r.user === PUBLIC_ID)).toBe(true);
    expect(seen.some((r) => r.path === '/api/accounts')).toBe(true);
  });

  it('adds a user: the sign-in page, which offers to go back to the users still signed in', async () => {
    const { router } = await renderApp('/mail');
    let added = false;
    server.use(
      http.post(`*${route('auth.addBrowserSession').path}`, () => {
        added = true;
        resetMockSession('signedOut');
        return HttpResponse.json({ ok: true });
      }),
      http.get(`*${route('auth.browserSessions').path}`, () =>
        HttpResponse.json({
          sessions: added
            ? [{ id: NOE_HANDLE, active: false, locked: false, user: noe }]
            : [{ id: NOE_HANDLE, active: true, locked: false, user: noe }],
          max: 5,
        }),
      ),
    );
    const user = await openProfile(/^Noé ?Profil et réglages$/);
    await user.click(await screen.findByRole('menuitem', { name: 'Ajouter un utilisateur' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(added).toBe(true);
    expect(await screen.findByRole('button', { name: 'Continuer en tant que Noé' })).toBeTruthy();
    expect(expectedUser()).toBeNull();
  });

  it('cannot add a sixth user', async () => {
    server.use(
      http.get(`*${route('auth.browserSessions').path}`, () =>
        HttpResponse.json({
          sessions: [1, 2, 3, 4, 5].map((n) => ({
            id: String(n).repeat(32),
            active: n === 1,
            locked: n === 3,
            user: { ...noe, id: `00000000-0000-4000-8000-00000000000${n}`, displayName: `U${n}` },
          })),
          max: 5,
        }),
      ),
    );
    await renderApp('/mail');
    await openProfile(/^Noé ?Profil et réglages$/);
    const add = await screen.findByRole('menuitem', { name: /Ajouter un utilisateur/ });
    expect(add.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByRole('menuitem', { name: /Passer à U3/ }).textContent).toContain('verrouillé');
  });
});

describe('withActiveUser', () => {
  const answer = (status: number, body: unknown) =>
    vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));

  it('names the user the page shows, and none before it is known', async () => {
    const doFetch = answer(200, {});
    await withActiveUser(doFetch)('/api/x');
    expect(new Headers(doFetch.mock.calls[0]?.[1]?.headers).get(USER_HEADER)).toBeNull();
    setExpectedUser('u-1');
    await withActiveUser(doFetch)('/api/x', { headers: { Accept: 'application/json' } });
    const h = new Headers(doFetch.mock.calls[1]?.[1]?.headers);
    expect(h.get(USER_HEADER)).toBe('u-1');
    expect(h.get('Accept')).toBe('application/json');
  });

  it('reloads on user_switched, unless this page started a switch meanwhile', async () => {
    const reload = vi.fn();
    setExpectedUser('u-1');
    await withActiveUser(answer(409, { error: 'x', code: 'user_switched' }), reload)('/api/x');
    expect(reload).toHaveBeenCalledTimes(1);

    const slow = vi.fn<typeof fetch>(async () => {
      setExpectedUser(null);
      return new Response(JSON.stringify({ error: 'x', code: 'user_switched' }), { status: 409 });
    });
    setExpectedUser('u-1');
    await withActiveUser(slow, reload)('/api/x');
    expect(reload).toHaveBeenCalledTimes(1);

    setExpectedUser('u-1');
    await withActiveUser(answer(409, { error: 'Conflict' }), reload)('/api/x');
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
