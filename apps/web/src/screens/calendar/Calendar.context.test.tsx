import { route } from '@plimail/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-01T14:20:00+01:00'));
});
afterEach(() => vi.useRealTimers());

const week = '/calendar?week=2026-11-30';
const at = (id: Parameters<typeof route>[0]) => `*${route(id).path}`;

describe('right-click in the agenda', () => {
  it('opens the event menu on an event of the week, and moves it to another calendar', async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.patch(at('calendar.updateEvent'), async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ok: true });
      }),
    );
    const user = userEvent.setup();
    await renderApp(week);
    fireEvent.contextMenu(await screen.findByRole('button', { name: /Déjeuner Sophie/ }));
    const menu = await screen.findByRole('menu', { name: /Actions de l'événement Déjeuner Sophie/ });
    for (const name of ['Modifier', 'Dupliquer', 'Supprimer'])
      expect(within(menu).getByRole('menuitem', { name })).toBeTruthy();
    const other = fx.calendars.find((c) => !c.readOnly && c.id !== fx.mockupWeekEvents()[2]?.calendarId);
    await user.click(within(menu).getByRole('menuitem', { name: other?.displayName ?? other?.name ?? '' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ scope: 'all', calendarId: other?.id });
  });

  it('opens it in the month view too, and Supprimer asks before deleting', async () => {
    const user = userEvent.setup();
    await renderApp('/calendar?week=2026-12-10&view=month');
    fireEvent.contextMenu(await screen.findByRole('button', { name: /Déjeuner Sophie/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Supprimer' }));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
  });

  it('opens the same menu as the ⋯ on a calendar of the column', async () => {
    const user = userEvent.setup();
    await renderApp(week);
    const cal = fx.calendars[0];
    const name = cal?.displayName ?? cal?.name ?? '';
    fireEvent.contextMenu(await screen.findByText(name));
    const menu = await screen.findByRole('menu');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toContain('Renommer');
    await user.keyboard('{Escape}');
  });

  it('renames a calendar in place, with the typography of the list', async () => {
    const sent: Record<string, unknown>[] = [];
    server.use(
      http.patch(at('calendar.updateCalendar'), async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ ok: true });
      }),
    );
    const user = userEvent.setup();
    await renderApp(week);
    const cal = fx.calendars[0];
    fireEvent.contextMenu(await screen.findByText(cal?.displayName ?? cal?.name ?? ''));
    await user.click(await screen.findByRole('menuitem', { name: 'Renommer' }));
    const field = await screen.findByRole('textbox', { name: "Nom de l'agenda" });
    // One class sets the face, and nothing but `inherit` there: the field reads what the row says.
    expect(field.className).toMatch(/nameEdit/);
    await user.clear(field);
    await user.type(field, 'Privé{Enter}');
    await waitFor(() => expect(sent).toEqual([{ displayName: 'Privé' }]));
  });
});
