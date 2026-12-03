import { route } from '@plimail/client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { allTasks, lists, resetTasks } from '../../mocks/tasksFixtures.ts';
import { emitCommand } from '../../palette/bus.ts';
import { setShortcutsEnabled, shortcutsEnabled } from '../../shortcuts/enabled.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { clearPendingDeletes } from './api.ts';
import { clearToasts, pushToast } from './toasts.ts';

const NOW = new Date(2026, 11, 1, 9, 0);
const PERSO = '00000000-0000-4000-8000-000000007001';
const COURSES = '00000000-0000-4000-8000-000000007003';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  resetTasks(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  clearToasts();
  clearPendingDeletes();
  setShortcutsEnabled(true);
});

async function openTasks(path = '/tasks', waitFor = 'Payer la facture Swisscom') {
  const view = await renderApp(path);
  await screen.findByText(waitFor);
  return view;
}

const stored = (title: string) => {
  const found = allTasks().find((x) => x.summary === title);
  if (!found) throw new Error(`no task ${title}`);
  return found;
};

async function openDetail(user: ReturnType<typeof userEvent.setup>, title: string) {
  await user.click(screen.getByText(title));
  return screen.findByRole('complementary', { name: 'Détail de la tâche' });
}

describe('the detail of a task', () => {
  it('opens beside the list on a click, and closes with its button or Escape', async () => {
    const user = userEvent.setup();
    const { router } = await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    expect((within(panel).getByRole('textbox', { name: 'Titre' }) as HTMLInputElement).value).toBe(
      'Payer la facture Swisscom',
    );
    expect(router.state.location.search).toMatchObject({ task: stored('Payer la facture Swisscom').id });
    // The list is still there.
    expect(screen.getByText('Valider le shadow run avec Mathieu')).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: 'Fermer le détail' }));
    expect(screen.queryByRole('complementary', { name: 'Détail de la tâche' })).toBeNull();
    await openDetail(user, 'Payer la facture Swisscom');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Détail de la tâche' })).toBeNull();
  });

  it('opens from the address, and from Enter on a row', async () => {
    const id = stored('Retirer le colis Digitec').id;
    await openTasks(`/tasks?task=${encodeURIComponent(id)}`);
    const panel = await screen.findByRole('complementary', { name: 'Détail de la tâche' });
    expect((within(panel).getByRole('textbox', { name: 'Titre' }) as HTMLInputElement).value).toBe(
      'Retirer le colis Digitec',
    );
  });

  it('renames the task when the field is left, and not on Escape', async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    const field = within(panel).getByRole('textbox', { name: 'Titre' });
    await user.clear(field);
    await user.type(field, 'Payer Swisscom{Enter}');
    await waitFor(() => expect(stored('Payer Swisscom')).toBeDefined());
    expect(await screen.findAllByText('Payer Swisscom')).not.toHaveLength(0);

    await user.type(field, ' en retard{Escape}');
    expect((field as HTMLInputElement).value).toBe('Payer Swisscom');
    expect(screen.getByRole('complementary', { name: 'Détail de la tâche' })).toBeTruthy();
  });

  it('sets the day and the time, and clears them', async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Envoyer les photos à Sophie');
    const date = within(panel).getByLabelText('Date d’échéance');
    const time = within(panel).getByLabelText('Heure d’échéance');
    expect(time.hasAttribute('disabled')).toBe(false);
    fireEvent.change(date, { target: { value: '2026-12-10' } });
    await waitFor(() =>
      expect(stored('Envoyer les photos à Sophie').due).toEqual({
        value: '2026-12-10',
        dateOnly: true,
        tzid: null,
      }),
    );
    fireEvent.change(time, { target: { value: '14:30' } });
    await waitFor(() =>
      expect(stored('Envoyer les photos à Sophie').due).toEqual({
        value: '2026-12-10T14:30:00',
        dateOnly: false,
        tzid: null,
      }),
    );
    await user.click(within(panel).getByRole('button', { name: 'Effacer l’échéance' }));
    await waitFor(() => expect(stored('Envoyer les photos à Sophie').due).toBeNull());
  });

  it('offers a reminder only for a task with a time, and saves it', async () => {
    const user = userEvent.setup();
    await openTasks();
    let panel = await openDetail(user, 'Envoyer les photos à Sophie');
    expect(within(panel).getByLabelText('Rappel').hasAttribute('disabled')).toBe(true);
    expect(within(panel).getByText(/Choisissez une heure/)).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: 'Fermer le détail' }));

    panel = await openDetail(user, 'Valider le shadow run avec Mathieu');
    const reminder = within(panel).getByLabelText('Rappel');
    await user.selectOptions(reminder, '15 min avant');
    await waitFor(() => expect(stored('Valider le shadow run avec Mathieu').reminderMinutes).toBe(15));
  });

  it('sets the priority', async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    await user.selectOptions(within(panel).getByLabelText('Priorité'), 'Haute');
    await waitFor(() => expect(stored('Payer la facture Swisscom').priority).toBe(1));
  });

  it('repeats a task: every day, every week, and a custom rule with its end', async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    const repeat = within(panel).getByLabelText('Répétition');
    await user.selectOptions(repeat, 'Tous les jours');
    await waitFor(() => expect(stored('Payer la facture Swisscom').rrule).toBe('FREQ=DAILY'));
    await user.selectOptions(repeat, 'Personnalisé…');
    fireEvent.change(await within(panel).findByLabelText('Intervalle de répétition'), {
      target: { value: '2' },
    });
    await waitFor(() => expect(stored('Payer la facture Swisscom').rrule).toMatch(/^FREQ=DAILY;INTERVAL=2$/));
    await user.selectOptions(within(panel).getByLabelText('Unité de répétition'), 'semaines');
    await user.click(await within(panel).findByRole('button', { name: 'lundi' }));
    await waitFor(() =>
      expect(stored('Payer la facture Swisscom').rrule).toMatch(/^FREQ=WEEKLY;INTERVAL=2;BYDAY=.*MO/),
    );
    await user.selectOptions(
      within(panel).getByLabelText('Fin de la répétition'),
      'Après un nombre d’occurrences',
    );
    await waitFor(() => expect(stored('Payer la facture Swisscom').rrule).toMatch(/;COUNT=10$/));
    expect(within(panel).getByLabelText('Résumé de la répétition').textContent).toMatch(
      /Toutes les 2 semaines.*10 fois/,
    );
    await user.selectOptions(repeat, 'Jamais');
    await waitFor(() => expect(stored('Payer la facture Swisscom').rrule).toBeNull());
  });

  it('says in words why the server refused a repeat, and puts the old one back', async () => {
    server.use(
      http.put('*/api/tasks/items/:id', () =>
        HttpResponse.json({ error: 'This repeat rule gives no date to repeat on' }, { status: 400 }),
      ),
    );
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    await user.selectOptions(within(panel).getByLabelText('Répétition'), 'Tous les jours');
    expect((await screen.findAllByRole('alert')).map((a) => a.textContent).join()).toMatch(
      /ne tombe jamais à une date/,
    );
    expect(stored('Payer la facture Swisscom').rrule).toBeNull();
  });

  it('refuses an end date before the task, and sends nothing', async () => {
    const user = userEvent.setup();
    stored('Payer la facture Swisscom').rrule = 'FREQ=DAILY';
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    await user.selectOptions(within(panel).getByLabelText('Fin de la répétition'), 'À une date');
    fireEvent.change(within(panel).getByLabelText('Date de fin de la répétition'), {
      target: { value: '2020-01-01' },
    });
    expect((await within(panel).findByRole('alert')).textContent).toMatch(/finir avant le début/);
    expect(stored('Payer la facture Swisscom').rrule).not.toContain('2020');
  });

  it('keeps a repeat it cannot express (the last day of the month), and says so', async () => {
    const user = userEvent.setup();
    stored('Payer la facture Swisscom').rrule = 'FREQ=MONTHLY;BYMONTHDAY=-1';
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    expect(within(panel).getByText(/conservée telle quelle/)).toBeTruthy();
    expect(within(panel).getByLabelText('Répétition personnalisée').textContent).toBe(
      'FREQ=MONTHLY;BYMONTHDAY=-1',
    );
    expect(stored('Payer la facture Swisscom').rrule).toBe('FREQ=MONTHLY;BYMONTHDAY=-1');
  });

  it('asks for a day before a task can repeat', async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Envoyer les photos à Sophie');
    fireEvent.change(within(panel).getByLabelText('Date d’échéance'), { target: { value: '' } });
    await waitFor(() =>
      expect(within(panel).getByText(/Choisissez une date d’échéance pour répéter/)).toBeTruthy(),
    );
    expect(within(panel).queryByLabelText('Répétition')).toBeNull();
  });

  it('saves the notes when the field is left', async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    await user.type(within(panel).getByRole('textbox', { name: 'Notes' }), 'Réf. 42{Enter}ligne 2');
    await user.tab();
    await waitFor(() => expect(stored('Payer la facture Swisscom').description).toBe('Réf. 42\nligne 2'));
  });

  it('adds, finishes and removes subtasks, kept out of the list', async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    await user.type(
      within(panel).getByRole('textbox', { name: 'Ajouter une sous-tâche' }),
      'Chercher le QR{Enter}',
    );
    await waitFor(() =>
      expect(stored('Chercher le QR').parentUid).toBe(stored('Payer la facture Swisscom').uid),
    );
    const sub = await within(panel).findByText('Chercher le QR');
    expect(sub).toBeTruthy();
    // Not a row of the list: the Today view still counts what it did.
    expect(screen.getByRole('link', { name: /^Aujourd'hui ?4 tâches ouvertes$/ })).toBeTruthy();
    expect(within(screen.getByRole('grid', { name: 'En retard' })).queryByText('Chercher le QR')).toBeNull();

    await user.click(within(panel).getByRole('button', { name: 'Terminer : Chercher le QR' }));
    await waitFor(() => expect(stored('Chercher le QR').status).toBe('COMPLETED'));
    expect(await within(panel).findByText('1/1')).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: 'Supprimer la sous-tâche : Chercher le QR' }));
    await waitFor(() => expect(within(panel).queryByText('Chercher le QR')).toBeNull());
  });

  it('links to the mail the task came from', async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Valider le shadow run avec Mathieu');
    const link = await within(panel).findByRole('link', { name: 'Ouvrir le mail : Re: shadow run G3' });
    expect(link.getAttribute('href')).toMatch(/^\/mail\/[^/]+\/INBOX\?m=[0-9a-f-]+$/);
  });

  it('puts a field back and says so when the server refuses', async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    server.use(
      http.put('*/api/tasks/items/:id', () => HttpResponse.json({ error: 'boom' }, { status: 502 })),
      http.get('*/api/tasks/lists/:id/tasks', () => new Promise<Response>(() => {})),
    );
    await user.selectOptions(within(panel).getByLabelText('Priorité'), 'Haute');
    expect((await screen.findByRole('alert')).textContent).toContain('Impossible de modifier la tâche');
    expect((within(panel).getByLabelText('Priorité') as HTMLSelectElement).value).toBe('');
  });

  it('sends the next edit with the etag the last one left', async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    const etags: string[] = [];
    server.use(
      http.put('*/api/tasks/items/:id', async ({ request, params }) => {
        const body = (await request.json()) as { etag: string; priority?: number | null };
        etags.push(body.etag);
        const task = allTasks().find((x) => x.id === params.id);
        Object.assign(task ?? {}, body, { etag: `"after-${etags.length}"` });
        return HttpResponse.json(task);
      }),
    );
    await user.selectOptions(within(panel).getByLabelText('Priorité'), 'Haute');
    await user.selectOptions(within(panel).getByLabelText('Priorité'), 'Basse');
    await waitFor(() => expect(etags).toHaveLength(2));
    expect(etags[1]).toBe('"after-1"');
  });
});

describe('quick add', () => {
  it('shows what it understood before anything is created', async () => {
    const user = userEvent.setup();
    await openTasks();
    const field = screen.getByRole('textbox', { name: 'Ajouter une tâche' });
    await user.type(field, 'Rappeler Marc demain 10h');
    const preview = screen.getAllByRole('status').find((x) => x.textContent?.includes('Compris'));
    expect(preview?.textContent).toContain('titre : Rappeler Marc');
    expect(preview?.textContent).toContain('Demain, 10:00');
    expect(allTasks().find((x) => x.summary === 'Rappeler Marc')).toBeUndefined();
  });

  it('shows the repeat too, and creates it with its rule', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.type(
      screen.getByRole('textbox', { name: 'Ajouter une tâche' }),
      'Poubelles chaque lundi à 9h',
    );
    expect(screen.getByText('Chaque lundi')).toBeTruthy();
    await user.keyboard('{Enter}');
    const created = await waitFor(() => stored('Poubelles'));
    expect(created.rrule).toBe('FREQ=WEEKLY;BYDAY=MO');
    expect(created.due).toEqual({ value: '2026-12-07T09:00:00', dateOnly: false, tzid: null });
  });

  it('keeps the text as the title when the understanding is turned off', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.type(screen.getByRole('textbox', { name: 'Ajouter une tâche' }), 'Dîner jeudi');
    await user.click(screen.getByRole('button', { name: 'Garder le texte tel quel' }));
    expect(screen.queryByText('Compris')).toBeNull();
    await user.keyboard('{Enter}');
    const created = await waitFor(() => stored('Dîner jeudi'));
    expect(created.due).toBeNull();
  });

  it('says nothing about a title with no date', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.type(screen.getByRole('textbox', { name: 'Ajouter une tâche' }), 'Ranger la cave');
    expect(screen.queryByText('Compris')).toBeNull();
  });
});

describe('finishing, reopening and deleting with a way back', () => {
  it('offers to take back a finished task', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.click(screen.getByRole('button', { name: 'Terminer : Payer la facture Swisscom' }));
    const notice = await screen.findByText('« Payer la facture Swisscom » terminée.');
    expect(notice).toBeTruthy();
    await waitFor(() => expect(stored('Payer la facture Swisscom').status).toBe('COMPLETED'));
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(stored('Payer la facture Swisscom').status).toBe('NEEDS-ACTION'));
    expect(await screen.findByRole('button', { name: 'Terminer : Payer la facture Swisscom' })).toBeTruthy();
    expect(screen.queryByText('« Payer la facture Swisscom » terminée.')).toBeNull();
  });

  it('takes back a finished repeating task to its earlier day', async () => {
    const user = userEvent.setup();
    const task = stored('Payer la facture Swisscom');
    task.rrule = 'FREQ=DAILY';
    const before = task.due;
    server.use(
      http.post('*/api/tasks/items/:id/complete', ({ params }) => {
        const moved = { value: '2026-12-02', dateOnly: true, tzid: null };
        const next = allTasks().find((x) => x.id === params.id);
        if (next) next.due = moved;
        return HttpResponse.json({ ...next, due: moved, advanced: true });
      }),
    );
    await openTasks();
    await user.click(screen.getByRole('button', { name: 'Terminer : Payer la facture Swisscom' }));
    expect(await screen.findByText(/prochaine échéance planifiée/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(stored('Payer la facture Swisscom').due).toEqual(before));
  });

  it('reopens a done task, and takes that back too', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.click(screen.getByRole('button', { name: 'Terminées (12)' }));
    await user.click(screen.getByRole('button', { name: 'Rouvrir : Lait' }));
    await waitFor(() => expect(stored('Lait').status).toBe('NEEDS-ACTION'));
    expect(await screen.findByText('« Lait » rouverte.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await waitFor(() => expect(stored('Lait').status).toBe('COMPLETED'));
  });

  it('deletes a task at once on screen, and for good only when the notice goes', async () => {
    const user = userEvent.setup();
    await openTasks();
    const deleted: string[] = [];
    server.use(
      http.delete('*/api/tasks/items/:id', ({ params }) => {
        deleted.push(String(params.id));
        return HttpResponse.json({ ok: true });
      }),
    );
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    await user.click(within(panel).getByRole('button', { name: 'Supprimer la tâche' }));
    expect(await screen.findByText('« Payer la facture Swisscom » supprimée.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Terminer : Payer la facture Swisscom' })).toBeNull();
    // Nothing was sent yet: Annuler is a local undo.
    expect(deleted).toEqual([]);
    // A newer notice ends the wait.
    act(() => {
      pushToast({ message: 'autre', undoLabel: 'Annuler', undo: () => {} });
    });
    await waitFor(() => expect(deleted).toEqual([stored('Payer la facture Swisscom').id]));
  });

  it('brings a deleted task back untouched with Annuler, and deletes nothing', async () => {
    const user = userEvent.setup();
    await openTasks();
    const deleted: string[] = [];
    server.use(
      http.delete('*/api/tasks/items/:id', ({ params }) => {
        deleted.push(String(params.id));
        return HttpResponse.json({ ok: true });
      }),
    );
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    await user.click(within(panel).getByRole('button', { name: 'Supprimer la tâche' }));
    await screen.findByText('« Payer la facture Swisscom » supprimée.');
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(
      await screen.findAllByRole('button', { name: 'Terminer : Payer la facture Swisscom' }),
    ).not.toHaveLength(0);
    act(() => {
      pushToast({ message: 'autre', undoLabel: 'Annuler', undo: () => {} });
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(deleted).toEqual([]);
    expect(allTasks().some((x) => x.summary === 'Payer la facture Swisscom')).toBe(true);
  });

  it("takes the deleted task's subtasks along, and brings them back together", async () => {
    const user = userEvent.setup();
    await openTasks();
    const panel = await openDetail(user, 'Payer la facture Swisscom');
    await user.type(
      within(panel).getByRole('textbox', { name: 'Ajouter une sous-tâche' }),
      'Chercher le QR{Enter}',
    );
    await within(panel).findByText('Chercher le QR');
    await user.click(within(panel).getByRole('button', { name: 'Supprimer la tâche' }));
    await screen.findByText('« Payer la facture Swisscom » supprimée.');
    // The sub-task is not left behind as a task of its own.
    expect(screen.queryByText('Chercher le QR')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await user.click(await screen.findByText('Payer la facture Swisscom'));
    expect(await screen.findByText('Chercher le QR')).toBeTruthy();
  });
});

describe('order', () => {
  it('moves a task up or down with Alt and the arrows, and keeps it where it was dropped', async () => {
    const user = userEvent.setup();
    await openTasks();
    const section = screen.getByRole('grid', { name: "Aujourd'hui" });
    const order = () =>
      within(section)
        .getAllByRole('row')
        .map((r) => r.textContent ?? '');
    expect(order()[0]).toContain('Valider le shadow run');
    const row = within(section).getAllByRole('row')[0] as HTMLElement;
    row.focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await waitFor(() => expect(order()[1]).toContain('Valider le shadow run'));
    expect(stored('Valider le shadow run avec Mathieu').sortOrder).toBe(2048);
    expect(stored('Retirer le colis Digitec').sortOrder).toBe(1024);
    expect(
      (await screen.findAllByRole('status')).some((x) => x.textContent?.includes('position 2 sur 4')),
    ).toBe(true);
    // Back up.
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    await waitFor(() => expect(order()[0]).toContain('Valider le shadow run'));
  });

  it('keeps the first and last rows where they are', async () => {
    const user = userEvent.setup();
    await openTasks();
    const section = screen.getByRole('grid', { name: "Aujourd'hui" });
    (within(section).getAllByRole('row')[0] as HTMLElement).focus();
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
    expect(allTasks().every((x) => x.sortOrder === null)).toBe(true);
  });

  it('describes how to move a row to a screen reader', async () => {
    await openTasks();
    const handle = screen.getByRole('button', { name: 'Déplacer : Relire les maquettes UI' });
    const hint = document.getElementById(handle.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toContain('Alt');
  });
});

describe('keyboard', () => {
  it('moves with j and k, finishes with x, stars with s and opens with o and Enter', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.keyboard('j');
    const first = document.activeElement as HTMLElement;
    expect(first.getAttribute('role')).toBe('row');
    expect(first.textContent).toContain('Payer la facture Swisscom');
    await user.keyboard('j');
    expect((document.activeElement as HTMLElement).textContent).toContain('Valider le shadow run');
    await user.keyboard('k');
    expect((document.activeElement as HTMLElement).textContent).toContain('Payer la facture Swisscom');

    await user.keyboard('s');
    await waitFor(() => expect(stored('Payer la facture Swisscom').priority).toBe(1));
    await user.keyboard('o');
    expect(await screen.findByRole('complementary', { name: 'Détail de la tâche' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'Détail de la tâche' })).toBeNull(),
    );
    await waitFor(() =>
      expect((document.activeElement as HTMLElement).textContent).toContain('Payer la facture Swisscom'),
    );
    await user.keyboard('x');
    await waitFor(() => expect(stored('Payer la facture Swisscom').status).toBe('COMPLETED'));
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => expect(stored('Payer la facture Swisscom').status).toBe('NEEDS-ACTION'));
  });

  it('opens a row with Enter', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.keyboard('j');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('complementary', { name: 'Détail de la tâche' })).toBeTruthy();
  });

  it('does nothing while typing in a field', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.type(screen.getByRole('textbox', { name: 'Ajouter une tâche' }), 'jxs');
    expect(allTasks().filter((x) => x.priority === 1)).toHaveLength(0);
    expect((screen.getByRole('textbox', { name: 'Ajouter une tâche' }) as HTMLInputElement).value).toBe(
      'jxs',
    );
  });

  it('is off when the shortcuts setting is off', async () => {
    const user = userEvent.setup();
    server.use(
      http.get(`*${route('auth.getPreferences').path}`, () =>
        HttpResponse.json({ ...fx.preferences, shortcutsEnabled: false }),
      ),
    );
    await openTasks();
    await waitFor(() => expect(shortcutsEnabled()).toBe(false));
    await user.keyboard('j');
    expect(document.activeElement?.getAttribute('role')).not.toBe('row');
  });

  it('deletes with # and moves the focus on', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.keyboard('j#');
    expect(await screen.findByText('« Payer la facture Swisscom » supprimée.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Terminer : Payer la facture Swisscom' })).toBeNull();
    expect((document.activeElement as HTMLElement).textContent).toContain('Valider le shadow run');
  });
});

describe('lists', () => {
  const nav = () => screen.getByRole('navigation', { name: 'Vues des tâches' });

  it('creates a list and opens it', async () => {
    const user = userEvent.setup();
    const { router } = await openTasks();
    await user.click(within(nav()).getByRole('button', { name: 'Nouvelle liste' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom de la liste' }), 'Vacances{Enter}');
    await waitFor(() => expect(lists.some((l) => l.name === 'Vacances')).toBe(true));
    expect(await screen.findByRole('heading', { level: 1, name: 'Vacances' })).toBeTruthy();
    const created = lists.find((l) => l.name === 'Vacances');
    expect(router.state.location.search).toMatchObject({ list: created?.id });
    expect(within(nav()).getByRole('link', { name: /^Vacances/ })).toBeTruthy();
  });

  it('opens the new list dialog on the palette command', async () => {
    await openTasks();
    act(() => emitCommand('newList'));
    expect(await screen.findByRole('dialog', { name: 'Nouvelle liste' })).toBeTruthy();
  });

  it('asks for a name', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.click(within(nav()).getByRole('button', { name: 'Nouvelle liste' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Créer' }));
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Donnez un nom');
    expect(lists).toHaveLength(3);
  });

  it('says so when the server refuses, and keeps the dialog open', async () => {
    const user = userEvent.setup();
    server.use(http.post('*/api/tasks/lists', () => HttpResponse.json({ error: 'no' }, { status: 502 })));
    await openTasks();
    await user.click(within(nav()).getByRole('button', { name: 'Nouvelle liste' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom de la liste' }), 'Vacances{Enter}');
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Impossible de créer la liste');
  });

  it('renames a list from the menu of its title', async () => {
    const user = userEvent.setup();
    await openTasks(`/tasks?list=${COURSES}`, 'Piles AA');
    await user.click(screen.getByRole('button', { name: 'Options de la liste Courses' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Renommer la liste' }));
    const dialog = await screen.findByRole('dialog');
    const field = within(dialog).getByRole('textbox', { name: 'Nom de la liste' });
    expect((field as HTMLInputElement).value).toBe('Courses');
    await user.clear(field);
    await user.type(field, 'Supermarché{Enter}');
    await waitFor(() => expect(lists.find((l) => l.id === COURSES)?.name).toBe('Supermarché'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Supermarché' })).toBeTruthy();
  });

  it('says a server without the route cannot rename yet', async () => {
    const user = userEvent.setup();
    server.use(
      http.put('*/api/tasks/lists/:id', () => HttpResponse.json({ error: 'Not found' }, { status: 404 })),
    );
    await openTasks(`/tasks?list=${COURSES}`, 'Piles AA');
    await user.click(screen.getByRole('button', { name: 'Options de la liste Courses' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Renommer la liste' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'Nom de la liste' }), ' bis{Enter}');
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      'Pas encore disponible sur ce serveur',
    );
  });

  it('deletes a list only after a confirmation that says what goes with it', async () => {
    const user = userEvent.setup();
    await openTasks(`/tasks?list=${COURSES}`, 'Piles AA');
    await user.click(screen.getByRole('button', { name: 'Options de la liste Courses' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer la liste' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Supprimer la liste « Courses » ?');
    expect(dialog.textContent).toContain('5 tâches');
    expect(dialog.textContent).toContain('ne peut pas être annulé');
    // Cancel leaves everything.
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(lists.some((l) => l.id === COURSES)).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Options de la liste Courses' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer la liste' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Supprimer la liste' }),
    );
    await waitFor(() => expect(lists.some((l) => l.id === COURSES)).toBe(false));
    expect(await screen.findByRole('heading', { level: 1, name: "Aujourd'hui" })).toBeTruthy();
    expect(within(nav()).queryByRole('link', { name: /^Courses/ })).toBeNull();
    expect(allTasks().some((x) => x.listId === COURSES)).toBe(false);
  });

  it('has no menu on a view that is not a list', async () => {
    await openTasks();
    expect(screen.queryByRole('button', { name: /Options de la liste/ })).toBeNull();
  });

  it('does not delete a list when the server fails, and says so', async () => {
    const user = userEvent.setup();
    server.use(
      http.delete('*/api/tasks/lists/:id', () => HttpResponse.json({ error: 'no' }, { status: 502 })),
    );
    await openTasks(`/tasks?list=${PERSO}`);
    await user.click(screen.getByRole('button', { name: 'Options de la liste Perso' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer la liste' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Supprimer la liste' }),
    );
    expect((await screen.findByRole('alertdialog')).textContent).toContain(
      'Impossible de supprimer la liste',
    );
    expect(lists.some((l) => l.id === PERSO)).toBe(true);
  });
});
