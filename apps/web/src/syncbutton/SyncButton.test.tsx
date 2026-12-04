import { screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { server } from '../mocks/server.ts';
import { advancedHandlers, advancedMock, resetAdvancedMocks } from '../mocks/settings/advanced.ts';
import { renderApp } from '../test/renderApp.tsx';

beforeEach(() => {
  server.use(...advancedHandlers);
  resetAdvancedMocks();
});

const button = () => screen.findByRole('button', { name: 'Synchroniser maintenant' });

describe('SyncButton', () => {
  it.each([
    ['/mail', 'mail'],
    ['/calendar', 'calendar'],
    ['/contacts', 'contacts'],
  ])(
    'is on %s and asks the server for a %s sync, as often as pressed, with no error shown',
    async (url, kind) => {
      const user = userEvent.setup();
      await renderApp(url);
      const b = await button();
      await user.click(b);
      await user.click(b);
      await user.click(b);
      await waitFor(() => expect(advancedMock.syncNowButton).toHaveLength(3));
      expect(advancedMock.syncNowButton[0]).toEqual({ kind });
      expect(b.getAttribute('data-syncing')).not.toBeNull(); // the icon turns after a press
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('is on the tasks and only refetches them', async () => {
    const user = userEvent.setup();
    await renderApp('/tasks');
    await user.click(await button());
    expect(advancedMock.syncNowButton).toHaveLength(0);
  });
});
