// The Assistant beside the agenda: the event whose details are open goes with the question, as its card says, and
// what the assistant looks up in the calendar shows, as links that open the events.
import { route } from '@plimail/client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatRequests, setChatPace } from '../../mocks/aiChat.ts';
import { resetAiMock, savedConversations } from '../../mocks/aiFixtures.ts';
import { calendars, id, mockupWeekEvents } from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { currentSession, useCompose } from '../compose/store.ts';
import { resetDock } from './conversation.ts';
import { useAssistantDock } from './dock.ts';

const LUNCH = id(6013);
const DENTIST = id(6016);
const week = '/calendar?week=2026-11-30';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
  Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  resetAiMock({}, 0);
  resetDock();
  chatRequests.length = 0;
  setChatPace(0);
  useCompose.setState({ sessions: [] });
});
afterEach(() => {
  setChatPace(10);
  vi.useRealTimers();
});

const dock = () => screen.findByRole('region', { name: 'Assistant' });
const field = (panel: HTMLElement) =>
  within(panel).getByRole('textbox', { name: 'Votre demande à l’assistant' });
const card = (panel: HTMLElement) =>
  within(panel).queryByRole('group', { name: 'Envoyé avec votre demande' });
const starters = (panel: HTMLElement) =>
  within(within(panel).getByRole('list'))
    .getAllByRole('button')
    .map((b) => b.textContent);

async function openEvent(name: RegExp) {
  await userEvent.click(await screen.findByRole('button', { name }));
  return screen.findByRole('dialog');
}

describe('an event in context', () => {
  it('names the event open, with its day and times, and sends it, and nothing else', async () => {
    await renderApp(week);
    await openEvent(/^Déjeuner Sophie/);
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    const panel = await dock();
    await within(panel).findByRole('textbox');
    // The details stay open beside the panel, and the panel stays within reach of a screen reader.
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(card(panel)?.textContent).toBe('Déjeuner SophieMardi 1 décembre 2026, 12:00 – 13:30');
    expect(within(panel).getByRole('list', { name: 'Que faire de cet événement ?' })).toBeTruthy();
    expect(starters(panel)).toEqual([
      'Préparer ce rendez-vous',
      'Trouver les mails liés',
      'Écrire aux invités',
    ]);
    await userEvent.click(within(panel).getByRole('button', { name: 'Préparer ce rendez-vous' }));
    await within(panel).findByText(/Je lis l’événement ouvert/);
    expect(chatRequests).toEqual([
      {
        messages: [{ role: 'user', content: 'Aide-moi à préparer ce rendez-vous' }],
        context: {
          draft: null,
          replyTo: null,
          message: null,
          event: { eventId: LUNCH, recurrenceId: null },
          // What this button is for: the mails about the event.
          otherMails: true,
          calendar: true,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      },
    ]);
    // The question says what it was about, and leads back to it.
    const about = within(panel).getByRole('link', { name: 'Déjeuner Sophie' });
    expect(about.getAttribute('href')).toBe(`/calendar?week=2026-12-01&open=${LUNCH}%3A`);
    // Saved as the server knows it: none of the guests' addresses, nothing of the browser's own.
    await waitFor(() => expect(savedConversations.size).toBe(1));
    expect(Object.keys([...savedConversations.values()][0]?.messages[0]?.event ?? {}).sort()).toEqual(
      ['allDay', 'end', 'eventId', 'recurrenceId', 'start', 'summary'].sort(),
    );
  });

  it('follows the event open, goes with its details, and stays out once removed', async () => {
    await renderApp(week);
    await openEvent(/^Dentiste/);
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    const panel = await dock();
    await waitFor(() => expect(card(panel)?.textContent).toMatch(/^Dentiste/));
    // No guest: nobody to write to.
    expect(starters(panel)).toEqual(['Préparer ce rendez-vous', 'Trouver les mails liés']);
    await userEvent.click(within(panel).getByRole('button', { name: 'Retirer « Dentiste »' }));
    expect(card(panel)).toBeNull();
    await userEvent.type(field(panel), 'Bonjour{Enter}');
    await waitFor(() => expect(chatRequests).toHaveLength(1));
    expect(chatRequests[0]?.context.event).toBeUndefined();
    act(() => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(useAssistantDock.getState().event).toBeNull();
    await openEvent(/^Déjeuner Sophie/);
    await waitFor(() => expect(card(panel)?.textContent).toMatch(/^Déjeuner Sophie/));
    act(() => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }));
    await waitFor(() => expect(card(panel)).toBeNull());
  });

  it('sends one real event of a card that stands for several calendars: the one asked for', async () => {
    const [lunch] = mockupWeekEvents().filter((e) => e.summary === 'Déjeuner Sophie');
    const twin = (n: number, calendar: number) => ({
      ...(lunch as NonNullable<typeof lunch>),
      id: `${id(7000 + n)}:`,
      eventId: id(7000 + n),
      calendarId: calendars[calendar]?.id ?? '',
      summary: 'Camping',
    });
    server.use(
      http.get(`*${route('calendar.listEvents').path}`, () =>
        HttpResponse.json({ events: [twin(1, 0), twin(2, 1)] }),
      ),
    );
    await renderApp(`${week}&open=${encodeURIComponent(`${id(7002)}:`)}`);
    await screen.findByRole('dialog');
    expect(useAssistantDock.getState().event?.eventId).toBe(id(7002));
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    const panel = await dock();
    await userEvent.click(await within(panel).findByRole('button', { name: 'Préparer ce rendez-vous' }));
    await waitFor(() => expect(chatRequests).toHaveLength(1));
    expect(chatRequests[0]?.context.event).toEqual({ eventId: id(7002), recurrenceId: null });
  });

  it('writes to the guests from an answer, on its button only', async () => {
    await renderApp(week);
    await openEvent(/^Déjeuner Sophie/);
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    const panel = await dock();
    await userEvent.click(await within(panel).findByRole('button', { name: 'Écrire aux invités' }));
    const write = await within(panel).findByRole('button', { name: 'Nouveau mail avec ce texte' });
    expect(currentSession()).toBeNull();
    await userEvent.click(write);
    expect(currentSession()).toMatchObject({
      mode: 'new',
      prefill: { to: [{ name: 'Sophie Rey', email: 'sophie@example.org' }], subject: 'Déjeuner Sophie' },
    });
  });
});

describe('the calendar looked up by the assistant', () => {
  it('says so while it looks, then shows what it read and links to the events cited', async () => {
    setChatPace(15);
    const { router } = await renderApp('/calendar?week=2026-12-14');
    fireEvent.keyDown(window, { key: 'j', ctrlKey: true });
    const panel = await dock();
    await userEvent.click(await within(panel).findByRole('button', { name: 'Que contient ma semaine ?' }));
    await within(panel).findByText('Recherche dans l’agenda…');
    const read = within(panel).getByRole('list', { name: 'Consulté par l’assistant' });
    expect(within(read).getByRole('link').textContent).toBe('Agenda, 30 nov. – 6 déc.');
    const cited = await within(panel).findByRole('link', { name: /^Dentiste/ }, { timeout: 8000 });
    expect(cited.getAttribute('href')).toBe(`/calendar?week=2026-12-03&open=${DENTIST}%3A`);
    expect(panel.textContent).not.toMatch(/\[e\d/);
    // The link opens the event, whatever week was shown; the next one takes its place.
    await waitFor(() => expect(panel.getAttribute('aria-busy')).toBe('false'));
    await userEvent.click(cited);
    await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain('Dentiste'));
    await waitFor(() => expect(card(panel)?.textContent).toMatch(/^Dentiste/));
    await userEvent.click(within(panel).getByRole('link', { name: /^Déjeuner Sophie/ }));
    await waitFor(() => expect(card(panel)?.textContent).toMatch(/^Déjeuner Sophie/));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(router.state.location.pathname).toBe('/calendar');
  });
});
