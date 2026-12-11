// An arrow key in the mail list re-renders the row it leaves and the row it reaches, not every row on screen:
// a held key repeats every 30 ms or so, and re-rendering the whole list each time is what made it stutter.
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';

// Every row asks for the row menu's host once per render, and nothing else on the screen does while no
// message is open: counting the calls counts the rows rendered.
const rowRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('./actions/ExtraHost.tsx', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./actions/ExtraHost.tsx')>();
  return {
    ...actual,
    useExtra: () => {
      rowRenders.count++;
      return actual.useExtra();
    },
  };
});

// jsdom lays nothing out: give the list's scroll box a height so that the virtualizer draws its rows.
const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 900 });
  Element.prototype.scrollTo ??= () => {};
});
afterAll(() => {
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 30, 12, 0));
});
afterEach(() => {
  server.events.removeAllListeners();
  vi.useRealTimers();
});

const links = () =>
  within(screen.getByRole('region', { name: 'Liste des mails' })).getAllByRole('link') as HTMLElement[];

describe('the list under the arrow keys', () => {
  it('re-renders two rows per move, and the reached row shows as open at once', async () => {
    await renderApp('/mail');
    await within(screen.getByRole('region', { name: 'Liste des mails' })).findAllByRole('link');
    const shown = links();
    expect(shown.length).toBeGreaterThan(6);
    // Let the queries the rows read (preferences, labels) settle first: their answers re-render every row once.
    await act(() => new Promise((r) => setTimeout(r, 300)));
    act(() => shown[0]?.focus());
    for (let i = 0; i < 3; i++) {
      rowRenders.count = 0;
      act(() => {
        fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
      });
      expect(rowRenders.count).toBeLessThanOrEqual(2);
      // Before the message is asked for, the row it is under already has the open row's background.
      const reached = links()[i + 1]?.closest('[data-row]');
      expect(reached?.hasAttribute('data-selected')).toBe(true);
      expect(links()[i]?.closest('[data-row]')?.hasAttribute('data-selected')).toBe(false);
    }
  });
});
