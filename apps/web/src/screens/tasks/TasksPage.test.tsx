import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server.ts';
import { allTasks, resetTasks } from '../../mocks/tasksFixtures.ts';
import { renderApp } from '../../test/renderApp.tsx';

const NOW = new Date(2026, 11, 1, 9, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  resetTasks(NOW);
});
afterEach(() => vi.useRealTimers());

/** The name of a row with a count, as jsdom computes it (browsers put a space before the count). */
function open(label: string, count: number): RegExp {
  return new RegExp(`^${label} ?${count} tâches? ouvertes?$`);
}

async function openTasks(path = '/tasks') {
  const view = await renderApp(path);
  await screen.findByText('Payer la facture Swisscom');
  return view;
}

describe('Tasks screen', () => {
  it('shows the views and lists of the left column with their counts', async () => {
    await openTasks();
    const nav = screen.getByRole('navigation', { name: 'Vues des tâches' });
    expect(
      within(nav)
        .getByRole('link', { name: open("Aujourd'hui", 4) })
        .getAttribute('aria-current'),
    ).toBe('page');
    for (const [label, n] of [
      ['Planifiées', 9],
      ['Depuis un mail', 3],
      ['Toutes', 21],
      ['Perso', 8],
      ['selfhostr', 10],
      ['Courses', 3],
    ] as const) {
      expect(within(nav).getByRole('link', { name: open(label, n) })).toBeTruthy();
    }
    expect(within(nav).getByRole('button', { name: 'Nouvelle liste' }).hasAttribute('disabled')).toBe(false);
  });

  it('shows the sections of the day and the date', async () => {
    await openTasks();
    expect(screen.getByRole('heading', { level: 1, name: "Aujourd'hui" })).toBeTruthy();
    expect(screen.getByText('Mardi 1 décembre')).toBeTruthy();
    // The page title says « Aujourd'hui »: its own section is not called the same.
    expect(screen.queryByRole('heading', { level: 2, name: "Aujourd'hui" })).toBeNull();
    for (const name of ['En retard', 'À faire', 'Plus tard']) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeTruthy();
    }
    expect(screen.getByText('Hier · Perso')).toBeTruthy();
    expect(screen.getByText('10:00 · selfhostr')).toBeTruthy();
    expect(screen.getByText('Jeudi · selfhostr')).toBeTruthy();
  });

  it('opens the list of the ?list= parameter', async () => {
    await renderApp('/tasks?list=00000000-0000-4000-8000-000000007003');
    expect(await screen.findByRole('heading', { level: 1, name: 'Courses' })).toBeTruthy();
    expect(await screen.findByText('Piles AA')).toBeTruthy();
    expect(screen.queryByText('Payer la facture Swisscom')).toBeNull();
  });

  it('links a task to its mail with the subject as label', async () => {
    await openTasks();
    const chip = await screen.findByRole('link', { name: 'Ouvrir le mail : Re: shadow run G3' });
    // `?m=` is the open message of the mail routes: anything else in the query is dropped.
    expect(chip.getAttribute('href')).toMatch(/^\/mail\/[^/]+\/INBOX\?m=[0-9a-f-]+$/);
  });

  it('opens the mail of the fallback link of the chip, found by its Message-ID', async () => {
    const { router } = await renderApp('/mail?messageId=shadow-run-g3%40selfhostr.test');
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/mail\/[^/]+\/INBOX$/));
    expect(router.state.location.search).toEqual({ m: expect.stringMatching(/^[0-9a-f-]+$/) });
  });

  it('stays on every inbox when the fallback link names a mail that is not synced', async () => {
    const { router } = await renderApp('/mail?messageId=unknown%40example.org');
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(router.state.location.pathname).toBe('/mail');
  });

  it('says "Mail d\'origine" when the mail is not found', async () => {
    server.use(
      http.get('*/api/mail/messages/by-message-id', () =>
        HttpResponse.json({ error: 'Not found' }, { status: 404 }),
      ),
    );
    await openTasks();
    expect(await screen.findAllByRole('link', { name: "Ouvrir le mail : Mail d'origine" })).toHaveLength(3);
  });

  it('folds the done tasks until asked', async () => {
    const user = userEvent.setup();
    await openTasks();
    const toggle = screen.getByRole('button', { name: 'Terminées (12)' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Lait')).toBeNull();
    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Lait')).toBeTruthy();
  });

  it('completes a task at once and keeps it done once the server agrees', async () => {
    const user = userEvent.setup();
    await openTasks();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    server.use(
      http.post('*/api/tasks/items/:id/complete', async ({ params }) => {
        await gate;
        const task = allTasks().find((x) => x.id === params.id);
        return HttpResponse.json({
          ...task,
          status: 'COMPLETED',
          completed: NOW.toISOString(),
          advanced: false,
        });
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Terminer : Payer la facture Swisscom' }));
    // Gone before the server answered.
    await waitFor(() => expect(screen.queryByText('Payer la facture Swisscom')).toBeNull());
    expect(screen.getByRole('button', { name: 'Terminées (13)' })).toBeTruthy();
    release();
  });

  it('puts the task back and says so when the server refuses', async () => {
    const user = userEvent.setup();
    await openTasks();
    // The reload that follows a write never answers, so only the rollback can bring the task back.
    server.use(
      http.get('*/api/tasks/lists/:id/tasks', () => new Promise<Response>(() => {})),
      http.post('*/api/tasks/items/:id/complete', () =>
        HttpResponse.json({ error: 'boom' }, { status: 502 }),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Terminer : Payer la facture Swisscom' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Impossible de terminer la tâche');
    expect(screen.getByText('Payer la facture Swisscom')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Terminées (12)' })).toBeTruthy();
  });

  it('adds a task from the quick-add field, with its day and time', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.type(
      screen.getByRole('textbox', { name: 'Ajouter une tâche' }),
      'Rappeler Marc demain 10h{Enter}',
    );
    const created = await waitFor(() => {
      const found = allTasks().find((x) => x.summary === 'Rappeler Marc');
      expect(found).toBeDefined();
      return found;
    });
    expect(created?.due).toEqual({ value: '2026-12-02T10:00:00', dateOnly: false, tzid: null });
    expect(await screen.findByText('Demain, 10:00 · Perso')).toBeTruthy();
  });

  it('keeps what was typed when adding fails', async () => {
    const user = userEvent.setup();
    server.use(
      http.post('*/api/tasks/lists/:id/tasks', () => HttpResponse.json({ error: 'no' }, { status: 502 })),
    );
    await openTasks();
    const field = screen.getByRole('textbox', { name: 'Ajouter une tâche' });
    await user.type(field, 'Ranger la cave{Enter}');
    expect((await screen.findByRole('alert')).textContent).toContain("Impossible d'ajouter la tâche");
    expect((field as HTMLInputElement).value).toBe('Ranger la cave');
  });

  it('follows a task with the star', async () => {
    const user = userEvent.setup();
    await openTasks();
    await user.click(screen.getAllByRole('button', { name: 'Suivre' })[0] as HTMLElement);
    await waitFor(() => expect(allTasks().filter((x) => x.priority === 1)).toHaveLength(1));
  });

  it('shows an alert with a retry when the lists cannot be read', async () => {
    server.use(http.get('*/api/tasks/lists', () => HttpResponse.json({ error: 'down' }, { status: 502 })));
    await renderApp('/tasks');
    expect((await screen.findByRole('alert')).textContent).toContain('Impossible de charger les tâches');
    expect(screen.getByRole('button', { name: 'Réessayer' })).toBeTruthy();
  });
});
