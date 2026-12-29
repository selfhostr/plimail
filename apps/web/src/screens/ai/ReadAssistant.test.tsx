import { route } from '@plimail/client';
import { ai } from '@plimail/contract';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPauses } from '../../app/createOnce.ts';
import { createdEvents, resetAiMock } from '../../mocks/aiFixtures.ts';
import { createOnceFor } from '../../mocks/createKeys.ts';
import { id } from '../../mocks/fixtures.ts';
import * as mail from '../../mocks/mailFixtures.ts';
import { server } from '../../mocks/server.ts';
import { allTasks, resetTasks } from '../../mocks/tasksFixtures.ts';
import { findFromPicker } from '../../test/fromPicker.ts';
import { renderApp } from '../../test/renderApp.tsx';

const thread = id(7001);

/** Bodies of every `ai.run` request. */
let runs: Record<string, unknown>[] = [];
/** Bodies of every task creation. */
let taskBodies: Record<string, unknown>[] = [];

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
  // "Rédiger une réponse" opens Écrire, whose editor asks for the caret's coordinates jsdom does not lay out.
  Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  document.elementFromPoint = () => null;
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

beforeEach(() => {
  resetAiMock({}, 0);
  resetTasks();
  mail.resetMailMock();
  runs = [];
  taskBodies = [];
  server.events.on('request:start', async ({ request }) => {
    const path = new URL(request.url).pathname;
    if (path === ai.run.path) runs.push(await request.clone().json());
    if (request.method === 'POST' && /^\/api\/tasks\/lists\/[^/]+\/tasks$/.test(path)) {
      taskBodies.push(await request.clone().json());
    }
  });
});
afterEach(() => server.events.removeAllListeners());

function reading() {
  return screen.getByRole('region', { name: 'Lecture' });
}

async function openMenu() {
  await renderApp(`/mail?m=${thread}`);
  const user = userEvent.setup();
  await within(reading()).findByRole('heading', { name: 'Re: shadow run G3' });
  await user.click(within(reading()).getByRole('button', { name: 'Assistant IA' }));
  const dialog = await screen.findByRole('dialog', { name: 'Assistant IA' });
  return { user, dialog };
}

describe('the assistant in the reading pane', () => {
  it('opens the menu: a question field, then five actions (the conversation is in the sidebar)', async () => {
    const { dialog } = await openMenu();
    expect(
      screen.getByRole('button', { name: 'Assistant IA', hidden: true }).getAttribute('aria-expanded'),
    ).toBe('true');
    const field = await within(dialog).findByRole('textbox', { name: "Demander à l'IA" });
    expect(field.getAttribute('placeholder')).toBe('Demander quelque chose sur ce mail…');
    const items = within(dialog).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([
      '≡RésumerLes points clés du fil en 3 lignes',
      '↩Rédiger une réponseUn brouillon à relire avant envoi',
      'ATraduireDans la langue de votre choix',
      '✓Extraire les tâchesDates, demandes, rendez-vous',
      '◷Ajouter à l’agendaSi le mail parle d’un rendez-vous',
    ]);
    // No line about the provider under the menu.
    expect(within(dialog).queryByText(/Le texte part chez/)).toBeNull();
    expect(runs).toEqual([]);
  });

  it('summarizes the open message under its header', async () => {
    const { user, dialog } = await openMenu();
    await user.click(within(dialog).getByRole('menuitem', { name: /Résumer/ }));
    const panel = await screen.findByRole('region', { name: 'Résumé' });
    await within(panel).findByText(/Il propose de lancer le shadow run ce soir/);
    expect(panel.getAttribute('aria-busy')).toBe('false');
    expect(runs).toEqual([{ action: 'summarize', messageId: thread }]);
    expect(within(panel).getByText("Écrit par l'IA : relisez avant de vous en servir.")).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByRole('region', { name: 'Résumé' })).toBeNull();
  });

  it('drafts a reply and opens it in Écrire', async () => {
    const { user, dialog } = await openMenu();
    await user.click(within(dialog).getByRole('menuitem', { name: /Rédiger une réponse/ }));
    await findFromPicker(document.body, 3000);
    const reply = screen.getByRole('region', { name: 'Réponse' });
    expect(within(reply).getByRole('textbox', { name: 'Corps du message' }).textContent).toMatch(
      /Merci pour la relecture/,
    );
    expect(runs).toEqual([{ action: 'reply', messageId: thread }]);
  });

  it('asks a free question', async () => {
    const { user, dialog } = await openMenu();
    await user.type(
      within(dialog).getByRole('textbox', { name: "Demander à l'IA" }),
      'Que veut Mathieu ?{Enter}',
    );
    const panel = await screen.findByRole('region', { name: 'Réponse' });
    await within(panel).findByText(/attend ta validation/);
    expect(runs).toEqual([{ action: 'ask', messageId: thread, options: { prompt: 'Que veut Mathieu ?' } }]);
  });

  it('translates into the language of the settings, then into another one', async () => {
    const { user, dialog } = await openMenu();
    await user.click(within(dialog).getByRole('menuitem', { name: /Traduire/ }));
    const panel = await screen.findByRole('region', { name: 'Traduction en anglais' });
    await within(panel).findByText(/I reviewed the shadow run PR/);
    await user.selectOptions(within(panel).getByRole('combobox', { name: 'Langue' }), 'de');
    const again = await screen.findByRole('region', { name: 'Traduction en allemand' });
    await within(again).findByText(/Shadow Run gelesen/);
    expect(runs.map((r) => r.options)).toEqual([{ language: 'en' }, { language: 'de' }]);
  });

  it('shows what the model writes as text, never as markup', async () => {
    server.use(
      http.post(`*${ai.run.path}`, () =>
        HttpResponse.json({ action: 'summarize', text: '<img src=x onerror="alert(1)"><b>gras</b>' }),
      ),
    );
    const { user, dialog } = await openMenu();
    await user.click(within(dialog).getByRole('menuitem', { name: /Résumer/ }));
    const panel = await screen.findByRole('region', { name: 'Résumé' });
    await within(panel).findByText('<img src=x onerror="alert(1)"><b>gras</b>');
    expect(panel.querySelector('img, b')).toBeNull();
  });

  it('sends nothing while the assistant is off, and says so', async () => {
    resetAiMock({ enabled: false }, 0);
    const { dialog } = await openMenu();
    expect(await within(dialog).findByText("L'assistant IA est désactivé : rien n'est envoyé.")).toBeTruthy();
    expect(within(dialog).getByRole('link', { name: 'Activer dans les réglages' }).getAttribute('href')).toBe(
      '/settings/ai',
    );
    expect(within(dialog).queryByRole('menuitem')).toBeNull();
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(runs).toEqual([]);
  });

  it('counts a quota down to the end, then offers to retry', async () => {
    const { user, dialog } = await openMenu();
    await user.type(within(dialog).getByRole('textbox', { name: "Demander à l'IA" }), 'quota{Enter}');
    const panel = await screen.findByRole('region', { name: 'Réponse' });
    const alert = await within(panel).findByRole('alert');
    expect(alert.textContent).toBe('Quota atteint. Réessayez dans 1:30.');
    const retry = within(panel).getByRole('button', { name: 'Réessayer' }) as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    // Then the end of the wait enables it again.
    server.use(
      http.post(`*${ai.run.path}`, () =>
        HttpResponse.json({ error: 'quota', code: 'ai_quota', retryAfter: 1 }, { status: 429 }),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Fermer' }));
    await user.click(within(reading()).getByRole('button', { name: 'Assistant IA' }));
    const again = await screen.findByRole('dialog', { name: 'Assistant IA' });
    await user.type(within(again).getByRole('textbox', { name: "Demander à l'IA" }), 'encore{Enter}');
    const second = await screen.findByRole('region', { name: 'Réponse' });
    await waitFor(
      () =>
        expect(within(second).getByRole('timer').textContent).toBe('Quota rétabli : vous pouvez réessayer.'),
      { timeout: 4000 },
    );
    expect((within(second).getByRole('button', { name: 'Réessayer' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('words the provider’s failures by code and offers to retry', async () => {
    const { user, dialog } = await openMenu();
    const ask = within(dialog).getByRole('textbox', { name: "Demander à l'IA" });
    await user.type(ask, 'panne{Enter}');
    const panel = await screen.findByRole('region', { name: 'Réponse' });
    expect((await within(panel).findByRole('alert')).textContent).toBe(
      'Le fournisseur est injoignable. Réessayez dans un moment.',
    );
    server.use(
      http.post(`*${ai.run.path}`, () =>
        HttpResponse.json({ error: 'refused', code: 'ai_provider_error' }, { status: 502 }),
      ),
    );
    await user.click(within(panel).getByRole('button', { name: 'Réessayer' }));
    await waitFor(() =>
      expect(within(panel).getByRole('alert').textContent).toBe(
        'Le fournisseur a refusé la demande. Vérifiez la clé et le modèle dans les réglages.',
      ),
    );
    expect(runs).toHaveLength(2);
  });

  it('turns the menu into the off state when the server answers 403 ai_disabled', async () => {
    const { user, dialog } = await openMenu();
    server.use(
      http.post(`*${ai.run.path}`, () => {
        resetAiMock({ enabled: false }, 0);
        return HttpResponse.json({ error: 'off', code: 'ai_disabled' }, { status: 403 });
      }),
    );
    await user.click(within(dialog).getByRole('menuitem', { name: /Résumer/ }));
    const panel = await screen.findByRole('region', { name: 'Résumé' });
    expect((await within(panel).findByRole('alert')).textContent).toBe(
      "L'assistant IA est désactivé : rien n'a été envoyé.",
    );
  });

  it('says the assistant is not set up on a 409 and when the model is missing', async () => {
    resetAiMock({ provider: 'ollama', baseUrl: 'https://ollama.example.com', model: null }, 0);
    const { dialog } = await openMenu();
    expect(
      await within(dialog).findByText(
        "L'assistant IA n'est pas configuré : choisissez un fournisseur et sa clé dans les réglages.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByRole('menuitem')).toBeNull();
  });

  it('says the administrator turned the assistant off when no provider is offered', async () => {
    resetAiMock({ enabled: false, providers: [] }, 0);
    const { dialog } = await openMenu();
    expect(
      await within(dialog).findByText("L'assistant IA est désactivé par l'administrateur."),
    ).toBeTruthy();
    expect(within(dialog).queryByRole('menuitem')).toBeNull();
  });

  it('proposes tasks and creates the ones kept, pointing back to the mail', async () => {
    const before = allTasks().length;
    const { user, dialog } = await openMenu();
    await user.click(within(dialog).getByRole('menuitem', { name: /Extraire les tâches/ }));
    const panel = await screen.findByRole('region', { name: 'Tâches proposées' });
    const boxes = await within(panel).findAllByRole('checkbox');
    expect(boxes).toHaveLength(3);
    await user.click(within(panel).getByRole('checkbox', { name: /Vérifier le désabonnement/ }));
    await user.click(within(panel).getByRole('button', { name: 'Créer 2 tâches' }));
    expect((await within(panel).findByRole('status')).textContent).toBe('2 tâches créées.');
    const created = allTasks().slice(before);
    // They are created side by side: either can be first.
    expect(created.map((t) => t.summary).toSorted()).toEqual([
      'Lancer le shadow run G3',
      'Répondre aux remarques sur le rôle en lecture seule',
    ]);
    expect(runs[0]).toMatchObject({
      action: 'tasks',
      messageId: thread,
      options: { timeZone: 'Europe/Zurich' },
    });
    const messageId = `<${thread}@selfhostr.test>`;
    expect(taskBodies.toSorted((a, b) => (String(a.summary) < String(b.summary) ? -1 : 1))).toEqual([
      {
        summary: 'Lancer le shadow run G3',
        description: 'Sur la VM de build, en lecture seule.',
        due: {
          value: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
          dateOnly: false,
          tzid: null,
        },
        messageId,
      },
      {
        summary: 'Répondre aux remarques sur le rôle en lecture seule',
        description: null,
        due: { value: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), dateOnly: true, tzid: null },
        messageId,
      },
    ]);
  });

  it('proposes an event and adds it only once confirmed', async () => {
    const { user, dialog } = await openMenu();
    await user.click(within(dialog).getByRole('menuitem', { name: /Ajouter à l’agenda/ }));
    const panel = await screen.findByRole('region', { name: 'Événement proposé' });
    const title = await within(panel).findByRole('textbox', { name: 'Titre' });
    expect((title as HTMLInputElement).value).toBe('Shadow run G3');
    expect((within(panel).getByRole('textbox', { name: 'Lieu' }) as HTMLInputElement).value).toBe(
      'VM de build',
    );
    expect(createdEvents).toEqual([]);
    await user.clear(title);
    await user.type(title, 'Shadow run G3, lancement');
    await user.click(within(panel).getByRole('button', { name: "Ajouter à l'agenda" }));
    expect((await within(panel).findByRole('status')).textContent).toBe("Ajouté à l'agenda.");
    expect(createdEvents).toHaveLength(1);
    expect(createdEvents[0]).toMatchObject({
      summary: 'Shadow run G3, lancement',
      allDay: false,
      location: 'VM de build',
      timezone: 'Europe/Zurich',
    });
  });

  it('adds the proposed event once when its answer is lost', async () => {
    const pauses = createPauses.ms;
    createPauses.ms = [1, 1];
    const events = new Set<string>();
    let left = 3;
    server.use(
      http.post(`*${route('calendar.createEvent').path}`, async ({ request }) => {
        const answer = createOnceFor(request, 'event', await request.json(), () => {
          const id = crypto.randomUUID();
          events.add(id);
          return { id, answer: { ok: true, eventId: id } };
        });
        return left-- > 0 ? HttpResponse.error() : answer;
      }),
    );
    const { user, dialog } = await openMenu();
    await user.click(within(dialog).getByRole('menuitem', { name: /Ajouter à l’agenda/ }));
    const panel = await screen.findByRole('region', { name: 'Événement proposé' });
    const add = await within(panel).findByRole('button', { name: "Ajouter à l'agenda" });
    await user.click(add);
    expect((await within(panel).findByRole('alert')).textContent).toMatch(/ne sera pas créé deux fois/);
    await user.click(add);
    expect((await within(panel).findByRole('status')).textContent).toBe("Ajouté à l'agenda.");
    expect(events.size).toBe(1);
    createPauses.ms = pauses;
  });

  it('says outside of the panel that the event may be there, once it is closed', async () => {
    let end: (r: Response) => void = () => {};
    let sent = 0;
    server.use(
      http.post(`*${route('calendar.createEvent').path}`, () => {
        sent++;
        return new Promise<Response>((resolve) => {
          end = resolve;
        }) as never;
      }),
    );
    await renderApp(`/mail?m=${thread}`).then(async ({ router }) => {
      const user = userEvent.setup();
      await within(reading()).findByRole('heading', { name: 'Re: shadow run G3' });
      await user.click(within(reading()).getByRole('button', { name: 'Assistant IA' }));
      const dialog = await screen.findByRole('dialog', { name: 'Assistant IA' });
      await user.click(within(dialog).getByRole('menuitem', { name: /Ajouter à l’agenda/ }));
      const panel = await screen.findByRole('region', { name: 'Événement proposé' });
      await user.click(await within(panel).findByRole('button', { name: "Ajouter à l'agenda" }));
      await waitFor(() => expect(sent).toBe(1));
      router.history.push('/contacts');
      await waitFor(() => expect(screen.queryByRole('region', { name: 'Événement proposé' })).toBeNull());
    });
    end(HttpResponse.error());
    await screen.findByText(/n'a pas abouti après la fermeture du formulaire/, undefined, { timeout: 4000 });
    expect(sent).toBe(1);
  });

  it('drops the answer when another message opens', async () => {
    const { user, dialog } = await openMenu();
    await user.click(within(dialog).getByRole('menuitem', { name: /Résumer/ }));
    await screen.findByRole('region', { name: 'Résumé' });
    await user.click(
      within(screen.getByRole('region', { name: 'Liste des mails' })).getByRole('link', {
        name: /^Banque Raiffeisen/,
      }),
    );
    await within(reading()).findByRole('heading', { name: "Calendrier de l'Avent" });
    expect(screen.queryByRole('region', { name: 'Résumé' })).toBeNull();
  });
});
