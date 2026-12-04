import { route } from '@plimail/client';
import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { closeLayer } from '../../palette/openState.ts';
import { renderApp } from '../../test/renderApp.tsx';

const prefs = (tasksEnabled?: boolean) =>
  server.use(
    http.get(`*${route('auth.getPreferences').path}`, () =>
      HttpResponse.json({ ...fx.preferences, tasksEnabled: tasksEnabled as boolean }),
    ),
  );

afterEach(closeLayer);

describe('the Tâches screen, off by default', () => {
  it('sends /tasks to the mail and leaves it out of the apps and the palette', async () => {
    prefs(undefined);
    const user = userEvent.setup();
    const { router } = await renderApp('/tasks');
    await waitFor(() => expect(router.state.location.pathname).toBe('/mail'));
    expect(screen.queryByRole('link', { name: 'Tâches' })).toBeNull();
    await user.keyboard('{Control>}k{/Control}');
    await user.keyboard('tâche');
    expect(screen.queryByRole('option', { name: /Tâches|tâche/i })).toBeNull();
  });

  it('shows it once the setting is on', async () => {
    prefs(true);
    const { router } = await renderApp('/tasks');
    expect(await screen.findByRole('link', { name: 'Tâches' }, { timeout: 5000 })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/tasks');
  });
});
