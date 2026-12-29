// A creation whose answer is lost: the event is made once, its guests invited once, and the end of a save only touches
// the form that started it.
import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPauses } from '../../app/createOnce.ts';
import { createOnceFor, forgetCreated } from '../../mocks/createKeys.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

const pauses = createPauses.ms;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
  createPauses.ms = [1, 1];
});
afterEach(() => {
  vi.useRealTimers();
  createPauses.ms = pauses;
});

const week = '/calendar?week=2026-11-30';
const at = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;
const UNSURE =
  "Le serveur n'a pas confirmé l'enregistrement. Réessayez : l'événement ne sera pas créé deux fois.";

type Body = Record<string, unknown> & { calendarId: string; summary: string };

/** An agenda server that keeps what it makes, and loses its first `lose` answers to a creation. */
function agendaServer({ lose = 0, extra = {} }: { lose?: number; extra?: object } = {}) {
  const events = new Map<string, Body>();
  const keys: (string | null)[] = [];
  const updates: Body[] = [];
  let made = 0;
  let left = lose;
  server.use(
    http.post(at('calendar.createEvent'), async ({ request }) => {
      const body = (await request.json()) as Body;
      keys.push(request.headers.get('X-Idempotency-Key'));
      const answer = createOnceFor(request, 'event', body, () => {
        const id = fx.id(8000 + ++made);
        events.set(id, body);
        return { id, answer: { ok: true, eventId: id, ...extra } };
      });
      return left-- > 0 ? HttpResponse.error() : answer;
    }),
    http.patch(at('calendar.updateEvent'), async ({ request, params }) => {
      const id = String(params.eventId);
      const { scope: _, lang: _l, ...body } = (await request.json()) as Body;
      const before = events.get(id);
      if (!before) return HttpResponse.json({ error: 'Event not found' }, { status: 404 });
      if (body.calendarId === FAMILY && before.calendarId !== FAMILY)
        return HttpResponse.json(
          { error: 'An event cannot move to a calendar on another account' },
          { status: 400 },
        );
      updates.push(body);
      events.set(id, { ...before, ...body });
      return HttpResponse.json({ ok: true });
    }),
    http.delete(at('calendar.deleteEvent'), ({ params }) => {
      events.delete(String(params.eventId));
      forgetCreated(String(params.eventId));
      return HttpResponse.json({ ok: true });
    }),
  );
  return { events, keys, updates };
}

/** « Famille », which the server below keeps on another account. */
const FAMILY = fx.calendars[2]?.id ?? '';
const twoAccounts = () =>
  server.use(
    http.get(at('calendar.listCalendars'), () =>
      HttpResponse.json(fx.calendars.map((c) => (c.id === FAMILY ? { ...c, accountId: fx.id(4001) } : c))),
    ),
  );

async function newForm(user: ReturnType<typeof userEvent.setup>, title: string) {
  await user.click(screen.getByRole('button', { name: 'Nouvel événement' }));
  const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
  await user.type(within(form).getByLabelText('Titre'), title);
  return form;
}
const save = (user: ReturnType<typeof userEvent.setup>, form: HTMLElement) =>
  user.click(within(form).getByRole('button', { name: 'Créer' }));
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

describe('a new event whose answer is lost', () => {
  it('is sent again by itself with the same key, and made once', async () => {
    const user = userEvent.setup();
    const { events, keys } = agendaServer({ lose: 2 });
    await renderApp(week);
    await save(user, await newForm(user, 'Café'));
    await closed();
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(events.size).toBe(1);
  });

  it('keeps what was typed, says it, and saves the same event as it reads now', async () => {
    const user = userEvent.setup();
    const { events, keys, updates } = agendaServer({ lose: 3 });
    await renderApp(week);
    const form = await newForm(user, 'Café');
    await save(user, form);
    expect((await within(form).findByRole('alert')).textContent).toBe(UNSURE);
    const title = within(form).getByLabelText('Titre') as HTMLInputElement;
    expect(title.value).toBe('Café');
    await user.type(title, ' noir');
    await user.type(within(form).getByRole('combobox', { name: 'Participants' }), 'lea@example.com{Enter}');
    await save(user, form);
    await closed();
    expect(new Set(keys).size).toBe(1);
    expect(events.size).toBe(1);
    expect([...events.values()][0]).toMatchObject({
      summary: 'Café noir',
      attendees: [{ email: 'lea@example.com' }],
    });
    expect(updates).toHaveLength(1);
    // Every field goes: what was taken out of the form is taken out of the event.
    expect(updates[0]).toMatchObject({ location: null, description: null, recurrence: null, color: null });
  });

  it('leaves the guests out of the update of an event that never had any', async () => {
    const user = userEvent.setup();
    const { updates } = agendaServer({ lose: 3 });
    await renderApp(week);
    const form = await newForm(user, 'Café');
    await save(user, form);
    await within(form).findByRole('alert');
    await user.type(within(form).getByLabelText('Titre'), ' noir');
    await save(user, form);
    await closed();
    expect(updates[0]).not.toHaveProperty('attendees');
  });

  it('is deleted and made anew when it goes to another account', async () => {
    const user = userEvent.setup();
    twoAccounts();
    const { events, keys } = agendaServer({ lose: 3 });
    await renderApp(week);
    const form = await newForm(user, 'Café');
    await save(user, form);
    await within(form).findByRole('alert');
    await user.selectOptions(within(form).getByLabelText('Agenda'), 'Famille');
    await save(user, form);
    await closed();
    expect([...events.values()]).toMatchObject([{ summary: 'Café', calendarId: FAMILY }]);
    expect(new Set(keys).size).toBe(2);
  });

  it('says that it was deleted meanwhile, then makes a new one', async () => {
    const user = userEvent.setup();
    const { events } = agendaServer({ lose: 3 });
    await renderApp(week);
    const form = await newForm(user, 'Café');
    await save(user, form);
    await within(form).findByRole('alert');
    for (const id of events.keys()) forgetCreated(id);
    events.clear();
    await save(user, form);
    await waitFor(() =>
      expect(within(form).getByRole('alert').textContent).toBe(
        'Cet événement a été créé, puis supprimé. Réessayez pour le créer à nouveau.',
      ),
    );
    await save(user, form);
    await closed();
    expect(events.size).toBe(1);
  });

  it('is not sent again by itself to an older server, which gets no key', async () => {
    const user = userEvent.setup();
    const { createKeys: _, ...old } = fx.me;
    server.use(http.get(at('auth.me'), () => HttpResponse.json({ user: old })));
    const { keys } = agendaServer({ lose: 1 });
    await renderApp(week);
    const form = await newForm(user, 'Café');
    await save(user, form);
    expect((await within(form).findByRole('alert')).textContent).toBe('Le serveur est injoignable.');
    expect(keys).toEqual([null]);
  });

  it('says that the guests may not have been told', async () => {
    const user = userEvent.setup();
    agendaServer({ extra: { inviteError: 'The invitation may not…', inviteErrorCode: 'check_sent' } });
    await renderApp(week);
    await save(user, await newForm(user, 'Café'));
    expect((await screen.findByRole('alert')).textContent).toContain("n'est peut-être pas partie");
  });

  it('makes one copy when « Dupliquer » is asked again after a lost answer', async () => {
    const user = userEvent.setup();
    const { events, keys } = agendaServer({ lose: 3 });
    await renderApp(week);
    const duplicate = async () => {
      await user.pointer({
        keys: '[MouseRight]',
        target: await screen.findByRole('button', { name: /Dentiste/ }),
      });
      await user.click(await screen.findByRole('menuitem', { name: 'Dupliquer' }));
    };
    await duplicate();
    expect((await screen.findByRole('alert')).textContent).toContain(UNSURE);
    await duplicate();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await waitFor(() => expect(keys).toHaveLength(4));
    expect(new Set(keys).size).toBe(1);
    expect(events.size).toBe(1);
    // Once it is made, another copy is another event.
    await duplicate();
    await waitFor(() => expect(events.size).toBe(2));
  });
});

describe('a form closed while it saves', () => {
  /** The first creation waits for `end`; the next ones are answered at once. */
  function slowFirst() {
    let end: (r: Response) => void = () => {};
    let count = 0;
    server.use(
      http.post(at('calendar.createEvent'), () => {
        if (count++) return HttpResponse.json({ ok: true, eventId: fx.id(8002) });
        return new Promise<Response>((resolve) => {
          end = resolve;
        }) as never;
      }),
    );
    return { end: (r: Response) => end(r), sent: () => count };
  }

  it('does not close the form opened since', async () => {
    const user = userEvent.setup();
    const slow = slowFirst();
    await renderApp(week);
    const first = await newForm(user, 'Un');
    await save(user, first);
    await waitFor(() => expect(slow.sent()).toBe(1));
    await user.click(within(first).getByRole('button', { name: 'Annuler' }));
    await closed();
    const second = await newForm(user, 'Deux');
    // The save of the other form does not hold this one.
    expect(within(second).getByRole('button', { name: 'Créer' })).toHaveProperty('disabled', false);
    slow.end(HttpResponse.json({ ok: true, eventId: fx.id(8001), inviteError: 'SMTP down' }));
    // The notice is out of the dialog, hidden from the accessibility tree.
    await screen.findByText(/SMTP down/);
    expect((within(second).getByLabelText('Titre') as HTMLInputElement).value).toBe('Deux');
    await save(user, second);
    await closed();
  });

  it('puts no error in the form opened since, and sends nothing more', async () => {
    const user = userEvent.setup();
    const slow = slowFirst();
    await renderApp(week);
    const first = await newForm(user, 'Un');
    await save(user, first);
    await waitFor(() => expect(slow.sent()).toBe(1));
    await user.click(within(first).getByRole('button', { name: 'Annuler' }));
    await closed();
    const second = await newForm(user, 'Deux');
    slow.end(HttpResponse.error());
    await new Promise((done) => setTimeout(done, 200));
    expect(within(second).queryByRole('alert')).toBeNull();
    expect(slow.sent()).toBe(1);
  });
});
