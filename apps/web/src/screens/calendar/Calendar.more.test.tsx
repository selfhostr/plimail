import { route } from '@plimail/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { agendaChanges, InvitationCard } from './InvitationCard.tsx';
import { calRoutes, type MessageInvitationT } from './localRoutes.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => vi.useRealTimers());

const at = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;
const week = '/calendar?week=2026-11-30';

const invitation: MessageInvitationT = {
  key: 'k',
  uid: 'uid-1',
  recurrenceId: null,
  sequence: 0,
  source: 'mail',
  status: 'NEEDS-ACTION',
  answeredAt: null,
  summary: 'Revue de sprint',
  location: 'Salle Léman',
  description: null,
  allDay: false,
  start: '2026-12-03T09:00:00.000Z',
  end: '2026-12-03T10:00:00.000Z',
  timezone: 'Europe/Zurich',
  isRecurring: false,
  organizer: { name: 'Sophie Martin', email: 'sophie@example.org' },
  invitedAs: 'moi@example.org',
  messageId: 'm1',
  messageIds: ['m1'],
  accountId: null,
  accountEmail: null,
  accountName: null,
  eventId: null,
  calendarId: null,
  readOnly: false,
  verified: true,
  conflicts: [],
  method: 'REQUEST',
  updated: false,
  previousStart: null,
  replier: null,
};

function card(over: Partial<MessageInvitationT> = {}) {
  server.use(
    http.get(`*${calRoutes.messageInvitation.path}`, () =>
      HttpResponse.json({ invitation: { ...invitation, ...over } }),
    ),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <InvitationCard messageId="m1" zone="Europe/Zurich" />
    </QueryClientProvider>,
  );
}

describe('invitation card in the mail', () => {
  it('shows nothing for a mail without invitation', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <InvitationCard messageId="plain" />
      </QueryClientProvider>,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(container.textContent).toBe('');
  });

  it('shows title, when, place, organizer and the conflicts with the agenda', async () => {
    card({
      conflicts: [
        { summary: 'Dentiste', start: '2026-12-03T09:30:00.000Z', end: '2026-12-03T10:30:00.000Z' },
      ],
    });
    const region = await screen.findByRole('region', { name: 'Invitation' });
    expect(within(region).getByRole('heading', { name: 'Revue de sprint' })).toBeTruthy();
    expect(region.textContent).toContain('jeudi 3 décembre 2026, 10:00 – 11:00');
    expect(region.textContent).toContain('Salle Léman');
    expect(region.textContent).toContain('Sophie Martin');
    expect(region.textContent).toContain('1 conflit avec votre agenda');
    expect(region.textContent).toContain('Dentiste, 10:30 – 11:30');
  });

  it('sends the answer, to the calendar chosen', async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.post(at('calendar.replyInvitation'), async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ok: true, eventId: 'e' });
      }),
    );
    card();
    const user = userEvent.setup({ advanceTimers: () => {} });
    await user.selectOptions(
      await screen.findByLabelText('Agenda de destination'),
      fx.calendars[1]?.id ?? '',
    );
    await user.click(screen.getByRole('button', { name: 'Peut-être' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      uid: 'uid-1',
      messageId: 'm1',
      status: 'TENTATIVE',
      calendarId: fx.calendars[1]?.id,
      timezone: 'Europe/Zurich',
    });
  });

  it.each([
    ['calendar.replyInvitation', 'Accepter'],
    ['calendar.addInvitation', "Ajouter à l'agenda"],
  ] as const)('says that an earlier answer is still being sent (%s)', async (id, name) => {
    server.use(http.post(at(id), () => HttpResponse.json({ error: 'x', code: 'busy' }, { status: 409 })));
    card();
    const user = userEvent.setup({ advanceTimers: () => {} });
    await user.click(await screen.findByRole('button', { name }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      "Votre réponse est déjà en cours d'envoi. Vérifiez dans un instant.",
    );
  });

  it.each([
    [
      { inviteError: 'x', inviteErrorCode: 'smtp_disabled' },
      "L'envoi de courrier est désactivé sur ce serveur",
    ],
    [{ inviteError: 'The organizer address was refused' }, "l'e-mail à l'organisateur n'est pas parti"],
  ])('says why the organizer was not told (%o)', async (extra, words) => {
    server.use(
      http.post(at('calendar.replyInvitation'), () =>
        HttpResponse.json({ ok: true, eventId: 'e', ...extra }),
      ),
    );
    card();
    const user = userEvent.setup({ advanceTimers: () => {} });
    await user.click(await screen.findByRole('button', { name: 'Accepter' }));
    expect((await screen.findByRole('alert')).textContent).toContain(words);
  });

  it('adds to the agenda without answering', async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.post(`*${calRoutes.addInvitation.path}`, async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ok: true, eventId: fx.id(90), calendarId: fx.calendars[0]?.id });
      }),
    );
    card();
    const user = userEvent.setup({ advanceTimers: () => {} });
    await user.click(await screen.findByRole('button', { name: "Ajouter à l'agenda" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ uid: 'uid-1' });
  });

  it('reflects an update with the time it replaces', async () => {
    card({ updated: true, previousStart: '2026-12-03T08:00:00.000Z', end: '2026-12-03T10:00:00.000Z' });
    const region = await screen.findByRole('region', { name: 'Invitation' });
    expect(region.textContent).toContain('Événement modifié');
    expect(region.textContent).toContain('Avant : jeudi 3 décembre 2026, 09:00');
    expect(region.textContent).not.toContain('09:00 – 09:00');
  });

  it('says what changed, and that the agenda follows when accepted, instead of only « Ajouté »', async () => {
    card({
      updated: true,
      eventId: 'e1',
      calendarId: 'c1',
      location: 'Salle Rhône',
      agendaHas: { start: invitation.start, end: invitation.end, location: 'Salle Léman' },
    });
    const region = await screen.findByRole('region', { name: 'Invitation' });
    expect(region.textContent).toContain(
      'Ce qui a changé : le lieu (avant : Salle Léman). Votre agenda garde l’ancienne version et suivra quand vous accepterez.',
    );
    expect(within(region).getByRole('button', { name: 'Dans l’agenda (ancienne version)' })).toBeTruthy();
    expect(within(region).queryByRole('button', { name: "Ajouté à l'agenda" })).toBeNull();
  });

  it('names the time and the place when both moved, and the place that was added or removed', () => {
    const held = { start: '2026-12-03T08:00:00.000Z', end: '2026-12-03T09:00:00.000Z' };
    const at = { ...invitation, location: 'Salle Rhône' };
    expect(agendaChanges(at, { ...held, location: 'Salle Léman' }, 'Europe/Zurich')).toBe(
      'l’horaire (avant : jeudi 3 décembre 2026, 09:00), le lieu (avant : Salle Léman)',
    );
    expect(agendaChanges(at, { ...invitation, location: null }, 'Europe/Zurich')).toBe(
      'un lieu a été ajouté',
    );
    expect(
      agendaChanges({ ...at, location: null }, { ...invitation, location: 'Salle Léman' }, 'Europe/Zurich'),
    ).toBe('le lieu a été retiré (avant : Salle Léman)');
    expect(agendaChanges(at, { ...invitation, location: 'Salle Rhône' }, 'Europe/Zurich')).toBe('le contenu');
  });

  it('keeps « Ajouté à l’agenda » when the agenda holds the current version', async () => {
    card({ updated: true, eventId: 'e1', calendarId: 'c1', agendaHas: null });
    const region = await screen.findByRole('region', { name: 'Invitation' });
    expect(within(region).getByRole('button', { name: "Ajouté à l'agenda" })).toBeTruthy();
    expect(region.textContent).not.toContain('Ce qui a changé');
  });

  it('reflects a cancellation: struck through, no answer to give', async () => {
    card({ method: 'CANCEL' });
    const region = await screen.findByRole('region', { name: 'Invitation' });
    expect(region.textContent).toContain('Événement annulé');
    expect(within(region).queryByRole('button', { name: 'Accepter' })).toBeNull();
  });

  it('says in words that nothing vouches for the sender, whatever the mail asks', async () => {
    for (const method of ['REQUEST', 'CANCEL', 'REPLY'] as const) {
      card({ method, verified: false });
      const region = await screen.findByRole('region', { name: 'Invitation' });
      expect(region.textContent, method).toContain('Expéditeur non vérifié.');
      expect(region.textContent, method).toContain('Rien ne confirme');
      expect(region.textContent, method).toContain('Sophie Martin (sophie@example.org)');
      cleanup();
    }
    card();
    const region = await screen.findByRole('region', { name: 'Invitation' });
    expect(region.textContent).not.toContain('non vérifié');
  });

  it('shows who answered a reply', async () => {
    card({
      method: 'REPLY',
      replier: { name: 'Marc Dubois', email: 'marc@example.org', status: 'DECLINED' },
    });
    const region = await screen.findByRole('region', { name: 'Invitation' });
    expect(region.textContent).toContain('Marc Dubois a refusé');
    expect(within(region).queryByRole('button', { name: 'Accepter' })).toBeNull();
  });
});

describe('calendar management', () => {
  async function menuOf(user: ReturnType<typeof userEvent.setup>, name: string) {
    await renderApp(week);
    await user.click(await screen.findByRole('button', { name: `Options de l'agenda ${name}` }));
  }

  it('renames a calendar', async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.patch(at('calendar.updateCalendar'), async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(fx.calendars[0]);
      }),
    );
    const user = userEvent.setup({ advanceTimers: () => {} });
    await menuOf(user, 'Perso');
    await user.click(await screen.findByRole('menuitem', { name: 'Renommer' }));
    const field = await screen.findByLabelText("Nom de l'agenda");
    await user.clear(field);
    await user.type(field, 'Privé{Enter}');
    await waitFor(() => expect(sent).toEqual([{ displayName: 'Privé' }]));
  });

  it('changes the color', async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.patch(at('calendar.updateCalendar'), async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(fx.calendars[0]);
      }),
    );
    const user = userEvent.setup({ advanceTimers: () => {} });
    await menuOf(user, 'Perso');
    await user.click(await screen.findByRole('menuitem', { name: 'Couleur' }));
    fireEvent.click(await screen.findByRole('radio', { name: '#ef5b5b' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(sent).toEqual([{ color: '#ef5b5b' }]));
  });

  it('takes a color of its own from the picker, beside the presets', async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.patch(at('calendar.updateCalendar'), async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(fx.calendars[0]);
      }),
    );
    const user = userEvent.setup({ advanceTimers: () => {} });
    await menuOf(user, 'Perso');
    await user.click(await screen.findByRole('menuitem', { name: 'Couleur' }));
    fireEvent.change(await screen.findByLabelText('Autre couleur'), { target: { value: '#123456' } });
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(sent).toEqual([{ color: '#123456' }]));
  });

  it('hides a calendar and offers to show it again', async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.patch(at('calendar.updateCalendar'), async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(fx.calendars[0]);
      }),
    );
    const user = userEvent.setup({ advanceTimers: () => {} });
    await menuOf(user, 'Famille');
    await user.click(await screen.findByRole('menuitem', { name: 'Masquer' }));
    await waitFor(() => expect(sent).toEqual([{ ignored: true }]));
  });

  it('asks before deleting, and deletes', async () => {
    const deleted: string[] = [];
    server.use(
      http.delete(`*${calRoutes.deleteCalendar.path}`, ({ params }) => {
        deleted.push(String(params.id));
        return HttpResponse.json({ ok: true });
      }),
    );
    const user = userEvent.setup({ advanceTimers: () => {} });
    await menuOf(user, 'Famille');
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Supprimer cet agenda ?' });
    expect(deleted).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    await waitFor(() => expect(deleted).toEqual([fx.calendars[2]?.id]));
  });

  it('subscribes to an ICS address, and says when the server refuses it', async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.post(`*${route('calendar.subscribeIcs').path}`, async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return sent.length === 1
          ? HttpResponse.json({ error: 'unreachable' }, { status: 502 })
          : HttpResponse.json({ ...fx.calendars[0], readOnly: true });
      }),
    );
    const user = userEvent.setup({ advanceTimers: () => {} });
    await renderApp('/settings/calendar');
    await user.click(await screen.findByRole('button', { name: 'Ajouter un agenda' }));
    await user.click(await screen.findByRole('menuitem', { name: "S'abonner à une URL" }));
    const submit = await screen.findByRole('button', { name: "S'abonner" });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText('Adresse du calendrier (.ics)'), 'webcal://example.org/feed.ics');
    await user.click(submit);
    expect((await screen.findByRole('alert')).textContent).toContain('Impossible de lire ce calendrier');
    await user.click(screen.getByRole('button', { name: "S'abonner" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ url: 'https://example.org/feed.ics' });
  });

  it('creates a calendar', async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.post(`*${calRoutes.createCalendar.path}`, async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json(fx.calendars[0]);
      }),
    );
    const user = userEvent.setup({ advanceTimers: () => {} });
    await renderApp('/settings/calendar');
    await user.click(await screen.findByRole('button', { name: 'Ajouter un agenda' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Nouvel agenda' }));
    await user.type(await screen.findByLabelText("Nom de l'agenda"), 'Projets');
    await user.click(screen.getByRole('button', { name: 'Créer' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ name: 'Projets', accountId: fx.calendars[0]?.accountId });
  });

  it('says why a calendar cannot be created without a calendar account, and leads to the accounts', async () => {
    server.use(http.get(at('calendar.listCalendars'), () => HttpResponse.json([])));
    const user = userEvent.setup({ advanceTimers: () => {} });
    const { router } = await renderApp('/settings/calendar');
    await user.click(await screen.findByRole('button', { name: 'Ajouter un agenda' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Nouvel agenda' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvel agenda' });
    expect(within(dialog).getByRole('status').textContent).toContain('Aucun compte d’agenda');
    expect((within(dialog).getByRole('button', { name: 'Créer' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter un compte d’agenda' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/settings/accounts'));
  });
});

describe('list view, shortcuts, time zones', () => {
  it('lists the next events grouped by day', async () => {
    const { router } = await renderApp(`${week}&view=list`);
    const list = await screen.findByRole('region', { name: 'Prochains événements' });
    expect(await within(list).findByRole('button', { name: /Déjeuner Sophie/ })).toBeTruthy();
    expect(within(list).getAllByRole('heading', { level: 2 }).length).toBeGreaterThan(1);
    expect(router.state.location.search).toMatchObject({ view: 'list' });
  });

  it('says so when nothing is coming', async () => {
    server.use(http.get(at('calendar.listEvents'), () => HttpResponse.json({ events: [] })));
    await renderApp(`${week}&view=list`);
    expect(await screen.findByText('Aucun événement à venir.')).toBeTruthy();
  });

  it('answers t, j, k and d, w, m, l', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} });
    const { router } = await renderApp(week);
    await user.keyboard('j');
    expect(router.state.location.search).toEqual({ week: '2026-12-07' });
    await user.keyboard('k');
    await user.keyboard('k');
    expect(router.state.location.search).toEqual({ week: '2026-11-23' });
    await user.keyboard('t');
    expect(router.state.location.search).toEqual({});
    await user.keyboard('m');
    expect(router.state.location.search).toMatchObject({ view: 'month' });
    await user.keyboard('d');
    expect(router.state.location.search.view).toBeUndefined();
    await user.keyboard('l');
    expect(router.state.location.search).toMatchObject({ view: 'list' });
    await user.keyboard('w');
    expect(router.state.location.search.view).toBeUndefined();
  });

  it('leaves the keys to a field being typed in', async () => {
    const user = userEvent.setup({ advanceTimers: () => {} });
    const { router } = await renderApp(week);
    await user.click(screen.getByRole('searchbox', { name: "Rechercher dans l'agenda" }));
    await user.keyboard('jm');
    expect(router.state.location.search).toEqual({ week: '2026-11-30' });
  });

  it('shows the original time of an event in another zone in a tooltip', async () => {
    server.use(
      http.get(at('calendar.listEvents'), () =>
        HttpResponse.json({
          events: fx
            .mockupWeekEvents()
            .slice(0, 2)
            .map((e, i) => ({ ...e, timezone: i === 0 ? 'America/New_York' : 'Europe/Zurich' })),
        }),
      ),
    );
    await renderApp(week);
    const first = fx.mockupWeekEvents()[0];
    const el = await screen.findByRole('button', { name: new RegExp(first?.summary ?? '') });
    expect(el.getAttribute('title')).toMatch(/^Heure d'origine : .* \(America\/New_York\)$/);
    const second = fx.mockupWeekEvents()[1];
    const other = await screen.findByRole('button', { name: new RegExp(second?.summary ?? '') });
    expect(other.getAttribute('title')).toBeNull();
  });
});

describe('moving and stretching all-day and several-days events', () => {
  const trip = () => ({
    ...(fx.mockupWeekEvents()[0] as ReturnType<typeof fx.mockupWeekEvents>[number]),
    summary: 'Séminaire',
    allDay: true,
    start: '2026-12-01',
    end: '2026-12-03',
    timezone: null,
  });

  function setup() {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.get(at('calendar.listEvents'), () => HttpResponse.json({ events: [trip()] })),
      http.patch(at('calendar.updateEvent'), async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ok: true });
      }),
    );
    // A day cell is 100 px wide.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 100,
      height: 80,
      top: 0,
      left: 0,
      right: 100,
      bottom: 80,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    return sent;
  }
  afterEach(() => vi.restoreAllMocks());

  it('moves by the days dragged', async () => {
    const sent = setup();
    const user = userEvent.setup({ advanceTimers: () => {} });
    await renderApp(week);
    const [chip] = await screen.findAllByRole('button', { name: /Séminaire/ });
    if (!chip) throw new Error('no chip');
    await user.pointer([
      { keys: '[MouseLeft>]', target: chip, coords: { clientX: 10, clientY: 10 } },
      { target: chip, coords: { clientX: 215, clientY: 10 } },
      { keys: '[/MouseLeft]', target: chip, coords: { clientX: 215, clientY: 10 } },
    ]);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ allDay: true, start: '2026-12-03', end: '2026-12-05' });
  });

  it('stretches the last day', async () => {
    const sent = setup();
    const user = userEvent.setup({ advanceTimers: () => {} });
    await renderApp(week);
    const chips = await screen.findAllByRole('button', { name: /Séminaire/ });
    const last = chips[chips.length - 1] as HTMLElement;
    const handle = last.querySelector('[data-resize]') as HTMLElement;
    await user.pointer([
      { keys: '[MouseLeft>]', target: handle, coords: { clientX: 90, clientY: 10 } },
      { target: handle, coords: { clientX: 190, clientY: 10 } },
      { keys: '[/MouseLeft]', target: handle, coords: { clientX: 190, clientY: 10 } },
    ]);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ allDay: true, start: '2026-12-01', end: '2026-12-04' });
  });
});
