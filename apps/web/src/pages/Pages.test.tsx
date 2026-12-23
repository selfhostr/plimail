import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeRouter } from '../app/router.tsx';
import { server } from '../mocks/server.ts';
import { noChat } from '../test/chatProfile.ts';
import { renderApp } from '../test/renderApp.tsx';
import { collectInfo as describeError, framesOf, screenOf } from './errorInfo.ts';
import { pageOf, titleOf } from './titles.ts';
import { SEEN_KEY } from './version.ts';

beforeEach(() => localStorage.clear());

describe('errorInfo', () => {
  it('keeps the screen, not ids or the query', () => {
    expect(screenOf('/mail/9f2c/INBOX')).toBe('/mail');
    expect(screenOf('/settings/ai')).toBe('/settings/ai');
    expect(screenOf('/')).toBe('/');
  });
  it('reduces stack frames to function and file, without host or query', () => {
    const stack = 'Error: secret@example.org\n    at render (https://mail.example/assets/app.js?v=3:10:5)';
    expect(framesOf(stack)).toEqual(['render app.js:10:5']);
  });
  it('never carries the error message', () => {
    const info = describeError(new Error('subject: my salary'), '/mail/abc');
    expect(JSON.stringify(info)).not.toContain('salary');
    expect(info.id).toMatch(/^E-[0-9a-f]{8}$/);
  });
});

describe('titles', () => {
  it('shows the unread count only when there is one', () => {
    expect(titleOf('Réception', 3)).toBe('Réception (3) — Plimail');
    expect(titleOf('Agenda')).toBe('Agenda — Plimail');
    expect(pageOf('/settings/ai')).toBe('Réglages › Assistant IA');
  });
});

describe('pages', () => {
  it('shows the 404 page for an unknown route, with a way back, and sets the tab title', async () => {
    await renderApp('/nope/at/all');
    expect(await screen.findByRole('heading', { level: 1, name: 'Page introuvable' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Retour au courrier' }).getAttribute('href')).toBe('/mail');
    await waitFor(() => expect(document.title).toBe('Page introuvable — Plimail'));
  });

  it('titles the chat, with or without a conversation or a room, never as a missing page', async () => {
    const GENERAL = '00000000-0000-4000-8000-000000007102';
    await renderApp('/chat');
    await waitFor(() => expect(document.title).toMatch(/^Discussions( \(\d+\))? — Plimail$/));
    cleanup();
    await renderApp(`/chat?c=${GENERAL}`);
    await waitFor(() => expect(document.title).toMatch(/^Discussions( \(\d+\))? — Plimail$/));
    cleanup();
    await renderApp('/chat?room=atelier');
    await waitFor(() => expect(document.title).toMatch(/^Discussions( \(\d+\))? — Plimail$/));
    expect(document.title).not.toContain('introuvable');
  });

  it('titles the mail with the unread count', async () => {
    await renderApp('/mail');
    await waitFor(() => expect(document.title).toBe('Réception (12) — Plimail'));
  });

  it('shows help: shortcuts, operators and a FAQ that opens', async () => {
    await renderApp('/help');
    expect(await screen.findByRole('heading', { level: 1, name: 'Aide' })).toBeTruthy();
    expect(screen.getByText('has:attachment')).toBeTruthy();
    const q = screen.getByRole('button', { name: "Que fait l'IA de mes données ?" });
    expect(q.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(q);
    expect(q.getAttribute('aria-expanded')).toBe('true');
    expect(document.title).toBe('Aide — Plimail');
  });

  it('shows both versions on the About page, and survives a server without a version', async () => {
    server.use(
      http.get('*/api/version', () => HttpResponse.json({ version: '0.4.2', sha: 'abcdef0123456789' })),
    );
    const { unmount } = await renderApp('/settings/about');
    expect((await screen.findByTestId('server-version')).textContent).toBe('0.4.2');
    expect(screen.getByTestId('web-version').textContent).toBe('dev');
    unmount();
    server.use(http.get('*/api/version', () => HttpResponse.json({ error: 'x' }, { status: 500 })));
    await renderApp('/settings/about');
    expect((await screen.findByTestId('server-version')).textContent).toBe('Indisponible');
  });

  it('has the same back button as Réglages, to the mail', async () => {
    const { router } = await renderApp('/help');
    await userEvent.click(await screen.findByRole('link', { name: 'Retour : Aide' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
  });

  it('opens Aide from Réglages > Aide et à propos', async () => {
    const { router } = await renderApp('/settings/about');
    await userEvent.click(await screen.findByRole('button', { name: 'Ouvrir : Aide' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/help'));
  });
});

describe('profile menu', () => {
  it('lists Contacts, Réglages and Se déconnecter, no account switching, with an icon each, and nothing that lives in Réglages', async () => {
    noChat();
    await renderApp('/mail');
    await userEvent.click(await screen.findByRole('button', { name: /Profil et réglages/ }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Contacts', 'Réglages', 'Se déconnecter']);
    for (const i of items) expect(i.querySelector('svg')).toBeTruthy();
  });
  it('marks « Se déconnecter » as the one destructive entry, with the shared menu item', async () => {
    noChat();
    await renderApp('/mail');
    await userEvent.click(await screen.findByRole('button', { name: /Profil et réglages/ }));
    const items = await screen.findAllByRole('menuitem');
    const danger = items.filter((i) => /itemDanger/.test(i.className));
    expect(danger.map((i) => i.textContent)).toEqual(['Se déconnecter']);
    for (const i of items) expect(i.className).toMatch(/item/);
  });
  it('signs out with the logout route and goes to the sign-in page', async () => {
    let called = 0;
    server.use(
      http.post('*/api/auth/logout', () => {
        called += 1;
        return HttpResponse.json({ ok: true, endSessionUrl: null });
      }),
    );
    noChat();
    const { router } = await renderApp('/mail');
    await userEvent.click(await screen.findByRole('button', { name: /Profil et réglages/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Se déconnecter' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(called).toBe(1);
  });
});

describe('what is new', () => {
  it('records the version silently on a first visit', async () => {
    await renderApp('/mail');
    await waitFor(() => expect(localStorage.getItem(SEEN_KEY)).toBe('dev'));
    expect(screen.queryByRole('dialog', { name: 'Quoi de neuf' })).toBeNull();
  });
  it('stays quiet when the version is the one already seen', async () => {
    localStorage.setItem(SEEN_KEY, 'dev');
    await renderApp('/mail');
    expect(screen.queryByRole('dialog', { name: 'Quoi de neuf' })).toBeNull();
  });
  it('shows after an update and records the version, so that the next start is quiet', async () => {
    localStorage.setItem(SEEN_KEY, '0.0.1');
    // The open dialog hides `main` from the accessibility tree, which renderApp waits for: render by hand.
    const router = makeRouter(createMemoryHistory({ initialEntries: ['/mail'] }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('dialog', { name: 'Quoi de neuf' })).toBeTruthy();
    expect(localStorage.getItem(SEEN_KEY)).toBe('dev');
  });
});

function Boom(): never {
  throw new Error('boom');
}

describe('error boundary', () => {
  it('shows the error page when a screen throws', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ErrorBoundary } = await import('./ErrorBoundary.tsx');
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: "Quelque chose s'est mal passé" }),
    ).toBeTruthy();
    spy.mockRestore();
  });
});

describe('error page', () => {
  it('replaces a crashing screen with a message, folded details and no sending', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetched: string[] = [];
    server.events.on('request:start', ({ request }) => fetched.push(request.url));
    const { ErrorView } = await import('./ErrorView.tsx');
    render(<ErrorView error={new Error('boom')} />);
    expect(screen.getByRole('heading', { level: 1, name: "Quelque chose s'est mal passé" })).toBeTruthy();
    const details = document.querySelector('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(screen.getByRole('button', { name: 'Recharger' })).toBeTruthy();
    expect(fetched).toEqual([]);
    spy.mockRestore();
  });
});
