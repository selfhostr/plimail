// The avatars of the chat carry the colour the server gave the user (`avatarColor` in chat.members), and the
// ones that are not a user of the server keep the neutral ground.
import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const GENERAL = '00000000-0000-4000-8000-000000007102';
/** The inline ground of every avatar of the page's content, the rail's profile button left aside. */
const grounds = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      'main [class*="avatar"]:not(img), nav[aria-label*="Discussions"] [class*="avatar"]:not(img)',
    ),
  ]
    .map((el) => el.getAttribute('style') ?? '')
    .filter(Boolean);

describe('avatar colour', () => {
  it('shows the colour of each member behind their initials in the chat', async () => {
    await renderApp(`/chat?c=${GENERAL}`);
    await screen.findByRole('heading', { level: 1, name: 'général' });
    await waitFor(() => expect(grounds().length).toBeGreaterThan(0));
    expect(
      grounds().every(
        (s) => /var\(--a\d+/.test(s) && /color: ?(#fff|white|rgb\(255, 255, 255\))/.test(s),
      ),
    ).toBe(true);
    expect(new Set(grounds()).size).toBeGreaterThan(1);
  });

  it('keeps the neutral ground for a server that sends no colour', async () => {
    server.use(
      http.get(`*${route('chat.members').path}`, () =>
        HttpResponse.json({
          members: [
            {
              id: '00000000-0000-4000-8000-000000000001',
              username: 'noe',
              displayName: 'Noé',
              role: 'admin',
              online: true,
            },
          ],
        }),
      ),
    );
    await renderApp(`/chat?c=${GENERAL}`);
    await screen.findByRole('heading', { level: 1, name: 'général' });
    await waitFor(() => expect(within(document.body).getAllByText('N').length).toBeGreaterThan(0));
    expect(grounds()).toEqual([]);
  });
});
