// A new contact whose answer is lost is made once, in the app or in an address book, and the end of a save only touches
// the form that started it.
import { route } from '@plimail/client';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPauses } from '../../app/createOnce.ts';
import * as cx from '../../mocks/contactsFixtures.ts';
import { createOnceFor, forgetCreated } from '../../mocks/createKeys.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { resetToasts } from '../../toast/store.ts';

const pauses = createPauses.ms;
beforeEach(() => {
  createPauses.ms = [1, 1];
});
afterEach(() => {
  createPauses.ms = pauses;
  vi.restoreAllMocks();
  resetToasts();
});

const UNSURE =
  "Le serveur n'a pas confirmé l'enregistrement. Réessayez : le contact ne sera pas créé deux fois.";
const failed = (name: string) =>
  `L'enregistrement de « ${name} » a échoué après la fermeture du formulaire. Rien n'a été modifié dans vos contacts.`;
const unsure = (name: string) =>
  `L'enregistrement de « ${name} » n'a pas abouti après la fermeture du formulaire. Il a peut-être été fait, en tout ou en partie : vérifiez dans vos contacts avant de recommencer.`;
type User = ReturnType<typeof userEvent.setup>;

const cards = (name: string) => cx.contacts.filter((c) => c.formattedName === name);

/** The creation in the other book goes with another key than the first one. */
const isNew = (request: Request, keys: (string | null)[]) =>
  request.headers.get('X-Idempotency-Key') !== keys[0];

/** The address books make the card, then lose the answer, `lose` times. */
function losing(lose: number) {
  let left = lose;
  const keys: (string | null)[] = [];
  server.use(
    http.post('*/api/address-books/:id/contacts', async ({ request, params }) => {
      const body = (await request.json()) as object;
      const book = String(params.id);
      keys.push(request.headers.get('X-Idempotency-Key'));
      const answer = createOnceFor(request, 'card', { book, ...body }, () => {
        const card = cx.createContact(book, body as never);
        return { id: card.id, answer: card };
      });
      return left-- > 0 ? HttpResponse.error() : answer;
    }),
  );
  return keys;
}

/** The contacts of the app, kept; the first `lose` answers to a creation are lost. */
function appContacts(lose = 0) {
  let left = lose;
  const rows = new Map<string, Record<string, unknown>>();
  let made = 0;
  const rowOf = (id: string, body: Record<string, unknown>) => ({
    id,
    uid: `u-${id}`,
    display_name: body.displayName ?? null,
    first_name: body.firstName ?? null,
    last_name: body.lastName ?? null,
    primary_email: null,
    emails: [],
    phones: [],
    organization: body.organization ?? null,
    notes: null,
    is_auto: false,
    send_count: 0,
    last_sent: null,
    etag: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
  });
  server.use(
    http.post('*/api/contacts', async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      const answer = createOnceFor(request, 'contact', body, () => {
        const id = `00000000-0000-4000-8000-${String(9000 + ++made).padStart(12, '0')}`;
        rows.set(id, body);
        return { id, answer: rowOf(id, body) };
      });
      return left-- > 0 ? HttpResponse.error() : answer;
    }),
    http.patch('*/api/contacts/:id', async ({ request, params }) => {
      const id = String(params.id);
      const before = rows.get(id);
      if (!before) return HttpResponse.json({ error: 'Contact not found' }, { status: 404 });
      const next = { ...before, ...((await request.json()) as object) };
      rows.set(id, next);
      return HttpResponse.json(rowOf(id, next));
    }),
    http.delete('*/api/contacts/:id', ({ params }) => {
      rows.delete(String(params.id));
      forgetCreated(String(params.id));
      return HttpResponse.json({ ok: true });
    }),
  );
  return rows;
}

async function newForm(user: User, given: string) {
  const view = await renderApp('/contacts');
  await screen.findByRole('link', { name: /Léa Dubois/ });
  view.router.history.push('/contacts?new=1');
  const form = await screen.findByRole('dialog', { name: 'Nouveau contact' });
  await user.type(within(form).getByRole('textbox', { name: 'Prénom' }), given);
  return { ...view, form };
}
const save = (user: User, form: HTMLElement) =>
  user.click(within(form).getByRole('button', { name: 'Créer' }));
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

describe('a new contact whose answer is lost', () => {
  it('is sent again by itself with the same key, and made once', async () => {
    const user = userEvent.setup();
    const keys = losing(2);
    const { form } = await newForm(user, 'Paul');
    await save(user, form);
    await closed();
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
    expect(cards('Paul')).toHaveLength(1);
  });

  it('keeps what was typed, says it, and saves the same card under its etag', async () => {
    const user = userEvent.setup();
    const keys = losing(3);
    const { form } = await newForm(user, 'Paul');
    await save(user, form);
    expect((await within(form).findByRole('alert')).textContent).toBe(UNSURE);
    await user.type(within(form).getByRole('textbox', { name: 'Société' }), 'Exemple SA');
    await save(user, form);
    await closed();
    expect(new Set(keys).size).toBe(1);
    expect(cards('Paul')).toMatchObject([{ organization: 'Exemple SA' }]);
  });

  it('goes to the contacts of the app once the card is deleted, when the book was changed', async () => {
    const user = userEvent.setup();
    losing(3);
    const rows = appContacts();
    const { form } = await newForm(user, 'Paul');
    await save(user, form);
    await within(form).findByRole('alert');
    const book = within(form).getByRole('combobox', { name: 'Carnet' }) as HTMLSelectElement;
    await user.selectOptions(book, 'local');
    await save(user, form);
    await closed();
    expect(cards('Paul')).toHaveLength(0);
    expect([...rows.values()]).toMatchObject([{ firstName: 'Paul' }]);
  });

  it.each([
    [
      'refused',
      () => HttpResponse.json({ error: 'x' }, { status: 400 }),
      1,
      "L'enregistrement a échoué. Le contact a été retiré de son premier carnet et n'est pas encore dans le carnet choisi. Enregistrez-le de nouveau.",
    ],
    [
      'without an answer',
      () => HttpResponse.error(),
      3,
      "Le contact a été retiré de son premier carnet, et le serveur n'a pas confirmé son ajout au carnet choisi. Vérifiez ce carnet avant de l'enregistrer de nouveau.",
    ],
  ])(
    'says that it is in neither book when its creation in the other one is %s',
    async (_n, no, times, text) => {
      const user = userEvent.setup();
      const keys = losing(3);
      const rows = appContacts();
      const { form } = await newForm(user, 'Paul');
      await save(user, form);
      await within(form).findByRole('alert');
      await user.selectOptions(within(form).getByRole('combobox', { name: 'Carnet' }), 'local');
      let asked = 0;
      server.use(
        http.post(
          '*/api/contacts',
          ({ request }) => (isNew(request, keys) && asked++ < times ? no() : undefined) as never,
        ),
      );
      await save(user, form);
      await waitFor(() => expect(within(form).getByRole('alert').textContent).toBe(text));
      expect(cards('Paul')).toHaveLength(0);
      await save(user, form);
      await closed();
      expect([...rows.values()]).toMatchObject([{ firstName: 'Paul' }]);
    },
  );

  it('goes back to its first book once it was deleted there', async () => {
    const user = userEvent.setup();
    losing(3);
    const rows = appContacts();
    const { form } = await newForm(user, 'Paul');
    await save(user, form);
    await within(form).findByRole('alert');
    const book = within(form).getByRole('combobox', { name: 'Carnet' }) as HTMLSelectElement;
    const first = book.value;
    await user.selectOptions(book, 'local');
    // The delete arrives, its answers do not.
    server.use(
      http.delete('*/api/address-books/contacts/:id', ({ params }) => {
        cx.deleteContact(String(params.id), null);
        forgetCreated(String(params.id));
        return HttpResponse.error();
      }),
      http.get('*/api/address-books/contacts/:id', ({ params }) =>
        cx.contacts.some((c) => c.id === params.id)
          ? undefined
          : (HttpResponse.json({ error: 'Contact not found' }, { status: 404 }) as never),
      ),
    );
    createPauses.ms = [];
    await save(user, form);
    await waitFor(() => expect(cards('Paul')).toHaveLength(0));
    await waitFor(() =>
      expect(within(form).getByRole('button', { name: 'Créer' })).toHaveProperty('disabled', false),
    );
    await user.selectOptions(book, first);
    await save(user, form);
    await closed();
    expect(cards('Paul')).toHaveLength(1);
    expect(rows.size).toBe(0);
  });

  it('is not made twice on a server that takes no key any more without the person asking', async () => {
    const user = userEvent.setup();
    const keys = losing(3);
    const { form } = await newForm(user, 'Paul');
    await save(user, form);
    await within(form).findByRole('alert');
    const { createKeys: _, ...old } = fx.me;
    server.use(http.get(`*${route('auth.me').path}`, () => HttpResponse.json({ user: old })));
    await save(user, form);
    await waitFor(() =>
      expect(within(form).getByRole('alert').textContent).toBe(
        "Le premier envoi est resté sans réponse et Plimail ne peut pas vérifier si le contact existe déjà. Enregistrez de nouveau pour l'ajouter quand même.",
      ),
    );
    expect(cards('Paul')).toHaveLength(1);
    expect(keys).toHaveLength(3);
  });

  it('says that it was deleted meanwhile, then makes a new one', async () => {
    const user = userEvent.setup();
    losing(3);
    const { form } = await newForm(user, 'Paul');
    await save(user, form);
    await within(form).findByRole('alert');
    const [first] = cards('Paul');
    cx.deleteContact(first?.id ?? '', null);
    forgetCreated(first?.id ?? '');
    await save(user, form);
    expect((await within(form).findByRole('alert')).textContent).toBe(
      'Ce contact a été créé, puis supprimé. Réessayez pour le créer à nouveau.',
    );
    await save(user, form);
    await closed();
    expect(cards('Paul')).toHaveLength(1);
  });

  it('takes the name out of a contact of the app when the form no longer has one', async () => {
    const user = userEvent.setup();
    server.use(http.get('*/api/address-books', () => HttpResponse.json([])));
    const rows = appContacts(3);
    const view = await renderApp('/contacts?new=1');
    const form = await screen.findByRole('dialog', { name: 'Nouveau contact' });
    const given = within(form).getByRole('textbox', { name: 'Prénom' });
    await user.type(given, 'Paul');
    await user.type(within(form).getByRole('textbox', { name: 'Société' }), 'Exemple SA');
    await save(user, form);
    expect((await within(form).findByRole('alert')).textContent).toBe(UNSURE);
    await user.clear(given);
    await save(user, form);
    await waitFor(() => expect(view.router.state.location.search).toMatchObject({ c: expect.any(String) }));
    expect([...rows.values()]).toMatchObject([
      { displayName: 'Exemple SA', firstName: null, lastName: null, organization: 'Exemple SA' },
    ]);
  });
});

describe('a form closed while it saves', () => {
  function slowFirst() {
    let end: (r: Response) => void = () => {};
    let count = 0;
    server.use(
      http.post('*/api/address-books/:id/contacts', () => {
        count++;
        return new Promise<Response>((resolve) => {
          end = resolve;
        }) as never;
      }),
    );
    return { end: (r: Response) => end(r), sent: () => count };
  }

  it('neither closes the form opened since, nor leads anywhere', async () => {
    const user = userEvent.setup();
    const slow = slowFirst();
    const { form, router } = await newForm(user, 'Paul');
    await save(user, form);
    await waitFor(() => expect(slow.sent()).toBe(1));
    await user.click(within(form).getByRole('button', { name: 'Annuler' }));
    await closed();
    router.history.push('/contacts?new=1');
    const second = await screen.findByRole('dialog', { name: 'Nouveau contact' });
    expect(within(second).getByRole('button', { name: 'Créer' })).toHaveProperty('disabled', false);
    slow.end(
      HttpResponse.json(cx.createContact(cx.books[0]?.id ?? '', { formattedName: 'Paul' }), { status: 201 }),
    );
    await screen.findByText('Paul ajouté.');
    expect(router.state.location.search).toMatchObject({ new: 1 });
    expect(screen.getByRole('dialog', { name: 'Nouveau contact' })).toBe(second);
  });

  it('puts no error in the form opened since, and sends nothing more', async () => {
    const user = userEvent.setup();
    const slow = slowFirst();
    const { form, router } = await newForm(user, 'Paul');
    await save(user, form);
    await waitFor(() => expect(slow.sent()).toBe(1));
    await user.click(within(form).getByRole('button', { name: 'Annuler' }));
    await closed();
    router.history.push('/contacts?new=1');
    const second = await screen.findByRole('dialog', { name: 'Nouveau contact' });
    slow.end(HttpResponse.error());
    await screen.findByText(unsure('Paul'));
    expect(within(second).queryByRole('alert')).toBeNull();
    expect(slow.sent()).toBe(1);
  });

  it('says that it is in neither book once it was deleted from the first one', async () => {
    const user = userEvent.setup();
    const keys = losing(3);
    appContacts();
    const { form, router } = await newForm(user, 'Paul');
    await save(user, form);
    await within(form).findByRole('alert');
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Carnet' }), 'local');
    let end = () => {};
    let asked = 0;
    server.use(
      http.post('*/api/contacts', ({ request }) => {
        if (!isNew(request, keys)) return;
        asked++;
        return new Promise<Response>((resolve) => {
          end = () => resolve(HttpResponse.json({ error: 'x' }, { status: 400 }));
        }) as never;
      }),
    );
    await save(user, form);
    await waitFor(() => expect(asked).toBe(1));
    router.history.push('/calendar');
    await closed();
    end();
    await screen.findByText(
      "Le contact « Paul » a été retiré de son premier carnet et n'est pas encore dans le carnet choisi. Créez-le de nouveau.",
    );
  });

  it('never says that nothing changed when it was made, then deleted by somebody', async () => {
    const user = userEvent.setup();
    const slow = slowFirst();
    const { form, router } = await newForm(user, 'Paul');
    await save(user, form);
    await waitFor(() => expect(slow.sent()).toBe(1));
    router.history.push('/calendar');
    await closed();
    slow.end(HttpResponse.json({ error: 'x', code: 'create_gone' }, { status: 409 }));
    await screen.findByText(unsure('Paul'));
  });

  it('says that a refused creation changed nothing, even once the page is left', async () => {
    const user = userEvent.setup();
    const slow = slowFirst();
    const { form, router } = await newForm(user, 'Paul');
    await save(user, form);
    await waitFor(() => expect(slow.sent()).toBe(1));
    router.history.push('/calendar');
    await closed();
    slow.end(HttpResponse.json({ error: 'x' }, { status: 400 }));
    await screen.findByText(failed('Paul'));
  });

  it('says that nothing was changed when the server could not be asked before the first try', async () => {
    const user = userEvent.setup();
    const slow = slowFirst();
    const { form, router } = await newForm(user, 'Paul');
    let asked = 0;
    let end = () => {};
    server.use(
      http.get(`*${route('auth.me').path}`, () => {
        asked++;
        return new Promise<Response>((resolve) => {
          end = () => resolve(HttpResponse.error());
        }) as never;
      }),
    );
    await save(user, form);
    await waitFor(() => expect(asked).toBe(1));
    router.history.push('/calendar');
    await closed();
    end();
    await screen.findByText(failed('Paul'));
    expect(slow.sent()).toBe(0);
  });

  it.each([
    ['without an answer', true, unsure],
    ['that never left the browser', false, failed],
  ])('says it of an edit %s', async (_name, online, text) => {
    const user = userEvent.setup();
    let end: (r: Response) => void = () => {};
    let sent = 0;
    server.use(
      http.put('*/api/address-books/contacts/:id', () => {
        sent++;
        return new Promise<Response>((resolve) => {
          end = resolve;
        }) as never;
      }),
    );
    await renderApp(`/contacts?c=${cards('Léa Dubois')[0]?.id}`);
    await user.click(await screen.findByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: 'Modifier le contact' });
    if (!online) vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(sent).toBe(1));
    await user.click(within(form).getByRole('button', { name: 'Annuler' }));
    await closed();
    end(HttpResponse.error());
    await screen.findByText(text('Léa Dubois'));
  });
});
