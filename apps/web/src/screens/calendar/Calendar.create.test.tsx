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
import { resetToasts } from '../../toast/store.ts';

const pauses = createPauses.ms;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
  createPauses.ms = [1, 1];
});
afterEach(() => {
  vi.useRealTimers();
  createPauses.ms = pauses;
  resetToasts();
});

const week = '/calendar?week=2026-11-30';
const at = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;
const failed = (title: string) =>
  `L'enregistrement de « ${title} » a échoué après la fermeture du formulaire. Rien n'a été modifié dans l'agenda.`;
const unsure = (title: string) =>
  `L'enregistrement de « ${title} » n'a pas abouti après la fermeture du formulaire. Il a peut-être été fait, en tout ou en partie : vérifiez dans l'agenda avant de recommencer.`;
const UNSURE =
  "Le serveur n'a pas confirmé l'enregistrement. Réessayez : l'événement ne sera pas créé deux fois.";

type Body = Record<string, unknown> & { calendarId: string; summary: string };

/** An agenda server that keeps what it makes, and loses its first `lose` answers to a creation. */
function agendaServer({
  lose = 0,
  loseUpdates = 0,
  extra = {},
  first = [],
}: {
  lose?: number;
  loseUpdates?: number;
  extra?: object;
  /** What the first updates get, which change nothing. */
  first?: (() => Response)[];
} = {}) {
  let updatesLeft = loseUpdates;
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
      const instead = first.shift();
      if (instead) return instead();
      const { scope: _, lang: _l, ...body } = (await request.json()) as Body;
      const before = events.get(id);
      if (!before) return HttpResponse.json({ error: 'Event not found' }, { status: 404 });
      if (body.calendarId === FAMILY && before.calendarId !== FAMILY)
        return HttpResponse.json(
          { error: 'An event cannot move to a calendar on another account', code: 'other_account' },
          { status: 400 },
        );
      updates.push(body);
      events.set(id, { ...before, ...body });
      return updatesLeft-- > 0 ? HttpResponse.error() : HttpResponse.json({ ok: true });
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

  it('is what the form says when it comes back to its first words, after an update without an answer', async () => {
    const user = userEvent.setup();
    const { events } = agendaServer({ lose: 3, loseUpdates: 3 });
    await renderApp(week);
    const form = await newForm(user, 'Café');
    await save(user, form);
    await within(form).findByRole('alert');
    const title = within(form).getByLabelText('Titre');
    await user.type(title, ' noir');
    await save(user, form);
    await waitFor(() => expect([...events.values()][0]?.summary).toBe('Café noir'));
    await within(form).findByRole('alert');
    await user.type(title, '{Backspace>5/}');
    await save(user, form);
    await closed();
    expect([...events.values()]).toMatchObject([{ summary: 'Café' }]);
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

  it('is not deleted when it comes back from another account and the server refuses it for another reason', async () => {
    const user = userEvent.setup();
    twoAccounts();
    const lost = () => HttpResponse.error();
    const refused = () => HttpResponse.json({ error: 'Invalid title' }, { status: 400 });
    const { events, keys } = agendaServer({ lose: 3, first: [lost, lost, lost, refused] });
    await renderApp(week);
    const form = await newForm(user, 'Café');
    await save(user, form);
    await within(form).findByRole('alert');
    const calendar = within(form).getByLabelText('Agenda') as HTMLSelectElement;
    const home = calendar.value;
    await user.selectOptions(calendar, 'Famille');
    await save(user, form);
    await waitFor(() => expect(within(form).getByRole('alert').textContent).toBe(UNSURE));
    await user.selectOptions(calendar, home);
    await save(user, form);
    await waitFor(() => expect(within(form).getByRole('alert').textContent).not.toBe(UNSURE));
    expect([...events.values()]).toMatchObject([{ summary: 'Café', calendarId: home }]);
    expect(keys).toHaveLength(4);
  });

  it('is not deleted on the word of an older server, whose refusal has no code', async () => {
    const user = userEvent.setup();
    twoAccounts();
    const refused = () =>
      HttpResponse.json({ error: 'An event cannot move to a calendar on another account' }, { status: 400 });
    const { events } = agendaServer({ lose: 3, first: [refused] });
    await renderApp(week);
    const form = await newForm(user, 'Café');
    await save(user, form);
    await within(form).findByRole('alert');
    await user.selectOptions(within(form).getByLabelText('Agenda'), 'Famille');
    await save(user, form);
    await waitFor(() => expect(within(form).getByRole('alert').textContent).not.toBe(UNSURE));
    expect(events.size).toBe(1);
    expect([...events.values()][0]?.calendarId).not.toBe(FAMILY);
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

describe('an event deleted from its account, and not created on the other one', () => {
  const REMOVED =
    "L'événement a été retiré de son premier agenda et n'est pas encore dans l'agenda choisi. Enregistrez-le de nouveau.";
  const UNSURE_THERE =
    "L'événement a été retiré de son premier agenda, et le serveur n'a pas confirmé son ajout à l'agenda choisi. Vérifiez cet agenda avant de l'enregistrer de nouveau.";
  const COLOUR = "Cette couleur est déjà celle d'un autre agenda : choisissez-en une autre.";
  const refused = () => HttpResponse.json({ error: 'x', code: 'color_unavailable' }, { status: 400 });

  /** « Café » was made without an answer, and is now wanted in « Famille », on another account. */
  async function toFamily(user: ReturnType<typeof userEvent.setup>) {
    twoAccounts();
    const { events, keys } = agendaServer({ lose: 3 });
    const { router } = await renderApp(week);
    const form = await newForm(user, 'Café');
    await save(user, form);
    await within(form).findByRole('alert');
    await user.selectOptions(within(form).getByLabelText('Agenda'), 'Famille');
    /** The creation on the other account goes with another key. */
    const isNew = (request: Request) => request.headers.get('X-Idempotency-Key') !== keys[0];
    return { events, form, router, isNew };
  }

  it.each([
    ['refused', refused, 1, `${COLOUR} ${REMOVED}`],
    ['without an answer', () => HttpResponse.error(), 3, UNSURE_THERE],
  ])(
    'is said in the form when the creation is %s, and the next save creates it',
    async (_n, no, times, text) => {
      const user = userEvent.setup();
      const { events, form, isNew } = await toFamily(user);
      let asked = 0;
      server.use(
        http.post(
          at('calendar.createEvent'),
          ({ request }) => (isNew(request) && asked++ < times ? no() : undefined) as never,
        ),
      );
      await save(user, form);
      await waitFor(() => expect(within(form).getByRole('alert').textContent).toBe(text));
      expect(asked).toBe(times);
      expect(events.size).toBe(0);
      await save(user, form);
      await closed();
      expect([...events.values()]).toMatchObject([{ summary: 'Café', calendarId: FAMILY }]);
    },
  );

  it.each([
    [
      'refused',
      refused,
      "L'événement « Café » a été retiré de son premier agenda et n'est pas encore dans l'agenda choisi. Créez-le de nouveau.",
    ],
    [
      'without an answer',
      () => HttpResponse.error(),
      "L'événement « Café » a été retiré de son premier agenda, et le serveur n'a pas confirmé son ajout à l'agenda choisi. Vérifiez cet agenda avant de le créer de nouveau.",
    ],
  ])('is said on the page the person went to when the creation is %s', async (_n, no, text) => {
    const user = userEvent.setup();
    const { events, form, router, isNew } = await toFamily(user);
    let end = () => {};
    let asked = 0;
    server.use(
      http.post(at('calendar.createEvent'), ({ request }) => {
        if (!isNew(request)) return;
        asked++;
        return new Promise<Response>((resolve) => {
          end = () => resolve(no());
        }) as never;
      }),
    );
    await save(user, form);
    await waitFor(() => expect(asked).toBe(1));
    router.history.push('/contacts');
    await screen.findByRole('heading', { name: 'Contacts', level: 1 });
    end();
    await screen.findByText(text);
    expect(events.size).toBe(0);
  });
});

it('is not made twice on a server that takes no key any more without the person asking', async () => {
  const user = userEvent.setup();
  const { events, keys } = agendaServer({ lose: 3 });
  await renderApp(week);
  const form = await newForm(user, 'Café');
  await save(user, form);
  await within(form).findByRole('alert');
  const { createKeys: _, ...old } = fx.me;
  server.use(http.get(at('auth.me'), () => HttpResponse.json({ user: old })));
  await save(user, form);
  await waitFor(() =>
    expect(within(form).getByRole('alert').textContent).toBe(
      "Le premier envoi est resté sans réponse et Plimail ne peut pas vérifier si l'événement est déjà dans cet agenda. Enregistrez de nouveau pour l'ajouter quand même.",
    ),
  );
  expect(events.size).toBe(1);
  await save(user, form);
  await closed();
  expect(keys.at(-1)).toBeNull();
});

describe('« Dupliquer » refused after a try without an answer', () => {
  it('goes on with the same copy when it is asked again', async () => {
    const user = userEvent.setup();
    const keys: (string | null)[] = [];
    server.use(
      http.post(at('calendar.createEvent'), ({ request }) => {
        keys.push(request.headers.get('X-Idempotency-Key'));
        if (keys.length === 1) return HttpResponse.error();
        if (keys.length === 2) return HttpResponse.json({ error: 'x', code: 'read_only' }, { status: 403 });
        return HttpResponse.json({ ok: true, eventId: fx.id(8001) });
      }),
    );
    await renderApp(week);
    for (const sent of [2, 3]) {
      await user.pointer({
        keys: '[MouseRight]',
        target: await screen.findByRole('button', { name: /Dentiste/ }),
      });
      await user.click(await screen.findByRole('menuitem', { name: 'Dupliquer' }));
      await waitFor(() => expect(keys).toHaveLength(sent));
      if (sent === 2) await screen.findByRole('alert');
    }
    expect(new Set(keys).size).toBe(1);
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
    // Said outside, with its name: it was sent and had no answer.
    await screen.findByText(unsure('Un'));
    expect(within(second).queryByRole('alert')).toBeNull();
    expect(slow.sent()).toBe(1);
  });

  it('says outside of it that a refused creation changed nothing, until dismissed', async () => {
    const user = userEvent.setup();
    const slow = slowFirst();
    await renderApp(week);
    const form = await newForm(user, 'Un');
    await save(user, form);
    await waitFor(() => expect(slow.sent()).toBe(1));
    await user.click(within(form).getByRole('button', { name: 'Annuler' }));
    await closed();
    slow.end(HttpResponse.json({ error: 'x', code: 'read_only' }, { status: 403 }));
    const notice = (await screen.findByText(failed('Un'))).closest('[role="alert"]') as HTMLElement;
    await user.click(within(notice).getByRole('button', { name: 'Fermer ce message' }));
    expect(screen.queryByText(failed('Un'))).toBeNull();
  });

  it('says it on the page the person went to', async () => {
    const user = userEvent.setup();
    const slow = slowFirst();
    const { router } = await renderApp(week);
    await save(user, await newForm(user, 'Un'));
    await waitFor(() => expect(slow.sent()).toBe(1));
    router.history.push('/contacts');
    await screen.findByRole('heading', { name: 'Contacts', level: 1 });
    slow.end(HttpResponse.error());
    await screen.findByText(unsure('Un'));
    expect(slow.sent()).toBe(1);
  });

  it.each([
    [
      'was not told',
      { inviteError: 'SMTP down' },
      "« Un » : l'agenda est à jour, mais l'e-mail aux participants n'est pas parti : SMTP down",
    ],
    [
      'may not have been told',
      { inviteError: 'x', inviteErrorCode: 'check_sent' },
      "« Un » : l'agenda est à jour, mais l'e-mail aux participants n'est peut-être pas parti. Vérifiez le dossier Envoyés ou demandez aux participants.",
    ],
  ])('says on the page the person went to that a guest %s, until dismissed', async (_name, extra, text) => {
    const user = userEvent.setup();
    const slow = slowFirst();
    const { router } = await renderApp(week);
    await save(user, await newForm(user, 'Un'));
    await waitFor(() => expect(slow.sent()).toBe(1));
    router.history.push('/contacts');
    await screen.findByRole('heading', { name: 'Contacts', level: 1 });
    slow.end(HttpResponse.json({ ok: true, eventId: fx.id(8001), ...extra }));
    const notice = (await screen.findByText(text)).closest('[role="alert"]') as HTMLElement;
    await user.click(within(notice).getByRole('button', { name: 'Fermer ce message' }));
    expect(screen.queryByText(text)).toBeNull();
  });

  it('says it once while the page is there', async () => {
    const user = userEvent.setup();
    agendaServer({ extra: { inviteError: 'SMTP down' } });
    await renderApp(week);
    await save(user, await newForm(user, 'Un'));
    await screen.findByText(/SMTP down/);
    expect(screen.getAllByText(/SMTP down/)).toHaveLength(1);
  });

  it('says that nothing was changed when the server could not be asked before the first try', async () => {
    const user = userEvent.setup();
    let end = () => {};
    const { keys } = agendaServer();
    const { router } = await renderApp(week);
    const form = await newForm(user, 'Un');
    let asked = 0;
    server.use(
      http.get(at('auth.me'), () => {
        asked++;
        return new Promise<Response>((resolve) => {
          end = () => resolve(HttpResponse.error());
        }) as never;
      }),
    );
    await save(user, form);
    await waitFor(() => expect(asked).toBe(1));
    router.history.push('/contacts');
    await screen.findByRole('heading', { name: 'Contacts', level: 1 });
    end();
    await screen.findByText(failed('Un'));
    expect(keys).toHaveLength(0);
  });

  /** Opens the menu of « Dentiste » and picks `item`. */
  async function menu(user: ReturnType<typeof userEvent.setup>, item: string) {
    await user.pointer({
      keys: '[MouseRight]',
      target: await screen.findByRole('button', { name: /Dentiste/ }),
    });
    await user.click(await screen.findByRole('menuitem', { name: item }));
  }
  const UNTOLD =
    "« Dentiste » : l'agenda est à jour, mais l'e-mail aux participants n'est pas parti : SMTP down";
  const lateWords = {
    copy: "La copie de « Dentiste » n'a pas abouti. Elle a peut-être été faite : vérifiez dans l'agenda avant de recommencer.",
    delete:
      "La suppression de « Dentiste » n'a pas abouti. Elle a peut-être été faite, en tout ou en partie : vérifiez dans l'agenda avant de recommencer.",
  };

  it.each([
    ['copy', 'post', 'calendar.createEvent', 'untold', UNTOLD],
    ['copy', 'post', 'calendar.createEvent', 'lost', lateWords.copy],
    ['delete', 'delete', 'calendar.deleteEvent', 'untold', UNTOLD],
    ['delete', 'delete', 'calendar.deleteEvent', 'lost', lateWords.delete],
  ] as const)('says it of a %s asked without a form (%s %s, %s)', async (what, method, id, how, text) => {
    const user = userEvent.setup();
    let end: (r: Response) => void = () => {};
    let count = 0;
    server.use(
      http[method](at(id), () => {
        if (count++) return HttpResponse.error();
        return new Promise<Response>((resolve) => {
          end = resolve;
        }) as never;
      }),
    );
    const { router } = await renderApp(week);
    await menu(user, what === 'copy' ? 'Dupliquer' : 'Supprimer');
    if (what === 'delete') {
      const ask = await screen.findByRole('alertdialog');
      await user.click(within(ask).getByRole('button', { name: 'Supprimer' }));
    }
    await waitFor(() => expect(count).toBe(1));
    router.history.push('/contacts');
    await screen.findByRole('heading', { name: 'Contacts', level: 1 });
    end(
      how === 'lost'
        ? HttpResponse.error()
        : HttpResponse.json({ ok: true, eventId: fx.id(8001), inviteError: 'SMTP down' }),
    );
    await screen.findByText(text);
  });

  /** Opens the form of « Dentiste »; `end` answers the request it then makes. */
  async function editing(user: ReturnType<typeof userEvent.setup>, method: 'patch' | 'delete') {
    let end: (r: Response) => void = () => {};
    let count = 0;
    const id = method === 'patch' ? 'calendar.updateEvent' : 'calendar.deleteEvent';
    server.use(
      http[method](at(id), () => {
        count++;
        return new Promise<Response>((resolve) => {
          end = resolve;
        }) as never;
      }),
    );
    await renderApp(week);
    await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
    const popover = await screen.findByRole('dialog', { name: 'Dentiste' });
    await user.click(within(popover).getByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    const leave = async () => {
      await waitFor(() => expect(count).toBe(1));
      await user.click(within(form).getByRole('button', { name: 'Annuler' }));
      await closed();
    };
    return { form, leave, end: (r: Response) => end(r) };
  }

  it.each([
    ['without an answer', () => HttpResponse.error(), () => unsure('Dentiste bis')],
    ['refused', () => HttpResponse.json({ error: 'x' }, { status: 409 }), () => failed('Dentiste bis')],
  ])('says it of an edit %s', async (_name, answer, text) => {
    const user = userEvent.setup();
    const { form, leave, end } = await editing(user, 'patch');
    await user.type(within(form).getByLabelText('Titre'), ' bis');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await leave();
    end(answer());
    await screen.findByText(text());
  });

  it.each([
    [
      'without an answer',
      () => HttpResponse.error(),
      "La suppression de « Dentiste » n'a pas abouti. Elle a peut-être été faite, en tout ou en partie : vérifiez dans l'agenda avant de recommencer.",
    ],
    [
      'refused',
      () => HttpResponse.json({ error: 'x' }, { status: 409 }),
      "La suppression de « Dentiste » a échoué. Rien n'a été modifié dans l'agenda.",
    ],
  ])('says it of a delete %s', async (_name, answer, text) => {
    const user = userEvent.setup();
    const { form, leave, end } = await editing(user, 'delete');
    await user.click(within(form).getByRole('button', { name: 'Supprimer' }));
    const ask = await screen.findByRole('alertdialog');
    await user.click(within(ask).getByRole('button', { name: 'Supprimer' }));
    await leave();
    end(answer());
    await screen.findByText(text);
  });
});
