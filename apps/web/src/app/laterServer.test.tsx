// The shipped client in front of a later server: a tab left open during an update. Each list holds one item with a
// value this version does not know; the others must stay on the screen, and the unknown one be said plainly. The rest of
// the tests run the strict client, where such an answer is an error (packages/client/src/call.ts).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addWebhookPost } from '../mocks/chat.ts';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { security } from '../mocks/settings/security.ts';
import { PERSO, setSyncScenario } from '../mocks/syncStatusFixtures.ts';
import { InvitationCard } from '../screens/calendar/InvitationCard.tsx';
import { ScanBadge, scanLabel } from '../screens/mail/safety/ScanBadge.tsx';
import { renderApp } from '../test/renderApp.tsx';

/** The mock server's own answer, changed the way a later server would. */
async function later<T>(path: string, change: (body: T) => void) {
  const body = (await (await fetch(path)).json()) as T;
  change(body);
  server.use(http.get(`*${path}`, () => HttpResponse.json(body as object)));
}

beforeAll(() => {
  // What the build sets, and what api.ts and live.ts look at.
  vi.stubEnv('PROD', true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
beforeEach(() => {
  setSyncScenario('trouble');
  localStorage.clear();
});

describe('a value a later server added', () => {
  it('a notification: listed plainly, without a link, among the others', async () => {
    type Body = { notifications: Record<string, unknown>[]; unread: number };
    await later<Body>('/api/notifications', (b) => {
      b.notifications.push({
        id: 'later',
        kind: 'later_kind',
        at: new Date().toISOString(),
        title: 'Server words',
        detail: 'more',
        accountId: null,
        ref: null,
        read: false,
      });
    });
    await renderApp('/mail');
    await userEvent.click(await screen.findByRole('button', { name: /^Notifications ?, 5 non lues$/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Notifications' });
    expect(within(dialog).getByText('Règle en échec : Factures vers Comptabilité')).toBeTruthy();
    expect(within(dialog).getByText("Quota de l'assistant IA atteint")).toBeTruthy();
    const item = within(dialog).getByText('Nouvelle notification').closest('li') as HTMLElement;
    expect(item.textContent).toContain('Server words · more');
    expect(within(item).queryByRole('link')).toBeNull();
  });

  it('an account problem: the page stays, the error keeps the server words', async () => {
    type Body = { accounts: { accountId: string; state: string; recentErrors: object[] }[] };
    await later<Body>('/api/sync-status', (b) => {
      const perso = b.accounts.find((a) => a.accountId === PERSO);
      if (!perso) throw new Error('no account');
      perso.state = 'later_state';
      perso.recentErrors = [
        { at: new Date().toISOString(), code: 'later_code', error: 'later words' },
        { at: new Date(0).toISOString(), code: 'auth_failed', error: 'known words' },
      ];
    });
    await renderApp(`/status?account=${PERSO}`);
    const perso = await screen.findByRole('region', { name: 'Perso' });
    expect(await within(perso).findByText('(later words)')).toBeTruthy();
    expect(within(perso).getByText('Mot de passe refusé', { exact: false })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Gmail' })).toBeTruthy();
  });

  it('something still acting for the user: listed, with no page to open', async () => {
    security.stillActing = [
      { kind: 'forward', name: 'Copie', target: 'eve@else.example' },
      { kind: 'later_kind' as 'forward', name: 'Autre', target: 'x' },
    ];
    await renderApp('/settings/security');
    const list = await screen.findByRole('list', { name: 'Ce qui agit encore pour vous' });
    expect(within(list).getByRole('button', { name: 'Voir : Transfert, Copie' })).toBeTruthy();
    expect(within(list).getByText('Autre accès')).toBeTruthy();
    expect(list.textContent).toContain('Autre · x');
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    security.stillActing = [];
  });

  it.each([{ status: 'LATER' }, { method: 'LATER', verified: false }])('an invitation: %j', async (over) => {
    const invitation = {
      uid: 'uid-1',
      recurrenceId: null,
      status: 'NEEDS-ACTION',
      method: 'REQUEST',
      summary: 'Revue de sprint',
      location: null,
      allDay: false,
      start: '2026-12-03T09:00:00.000Z',
      end: '2026-12-03T10:00:00.000Z',
      organizer: { name: 'Sophie Martin', email: 'sophie@example.org' },
      eventId: null,
      calendarId: null,
      verified: true,
      conflicts: [],
      updated: false,
      previousStart: null,
      replier: null,
      ...over,
    };
    server.use(
      http.get('*/api/calendar/invitations/by-message/:id', () => HttpResponse.json({ invitation })),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <InvitationCard messageId="m1" zone="Europe/Zurich" />
      </QueryClientProvider>,
    );
    const card = await screen.findByRole('heading', { name: 'Revue de sprint' });
    expect(card.closest('section')?.textContent).not.toContain('undefined');
  });

  it('a decoration, a presence and the status of a card: the posts and the people stay', async () => {
    const res = await fetch('/api/chat/teams', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'veille', memberIds: [fx.me.id], posts: true }),
    });
    const { team } = (await res.json()) as { team: { id: string } };
    const card = (status: string) => ({ title: null, status: status as 'ok', fields: [] });
    addWebhookPost(team.id, 'Premier rapport', { card: card('warn') });
    addWebhookPost(team.id, 'Second rapport', { card: card('later_status') });
    await later<{ members: Record<string, unknown>[] }>('/api/chat/members', (b) => {
      for (const m of b.members) Object.assign(m, { decoration: 'later_ring', status: 'later_status' });
    });
    await later<{ entries: Record<string, unknown>[]; taken: string[] }>(
      '/api/chat/decorations/directory',
      (b) => {
        b.taken.push('later_ring');
        b.entries.push({ userId: fx.me.id, address: null, decoration: 'later_ring' });
      },
    );
    await renderApp(`/chat?c=${team.id}`);
    const list = await screen.findByRole('list', { name: 'Posts' });
    expect(await within(list).findByRole('button', { name: /^Premier rapport, .*Attention/ })).toBeTruthy();
    const second = within(list).getByRole('button', { name: /^Second rapport/ });
    expect(second.getAttribute('aria-label')).not.toContain('undefined');
    await userEvent.click(second);
    expect(await screen.findByRole('heading', { level: 2, name: 'Second rapport' })).toBeTruthy();
    expect(document.querySelector('[data-status="later_status"]')).toBeNull();
  });

  it('the scan of an attachment: to check, never fine, with the reasons that have words', () => {
    const scan = {
      part: '2',
      verdict: 'later_verdict' as 'ok',
      reasons: ['later_reason' as 'macros', 'macros' as const],
      scanned: true,
    };
    expect(scanLabel(scan)).toBe('À vérifier : Document avec macros');
    render(<ScanBadge scan={scan} />);
    expect(screen.getByRole('button', { name: 'À vérifier : Document avec macros' })).toBeTruthy();
  });
});
