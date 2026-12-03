import { route } from '@plimail/client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetComposeMock } from '../../mocks/compose.ts';
import * as fx from '../../mocks/fixtures.ts';
import { server } from '../../mocks/server.ts';
import { renderApp } from '../../test/renderApp.tsx';
import { useCompose } from './store.ts';

beforeAll(async () => {
  await import('./ComposeWindow.tsx');
  const empty = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getClientRects = empty;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  document.elementFromPoint = () => null;
});

beforeEach(() => {
  server.use(
    http.get(`*${route('auth.getPreferences').path}`, () =>
      HttpResponse.json({ ...fx.preferences, defaultSender: `account:${fx.accounts[1]?.id}` }),
    ),
  );
  resetComposeMock();
  localStorage.clear();
  useCompose.setState({ session: null, toast: null, minimized: false });
});
afterEach(() => {
  vi.restoreAllMocks();
  useCompose.setState({ session: null, toast: null, minimized: false });
});

async function openWindow() {
  await renderApp('/mail');
  await userEvent.click(screen.getByRole('button', { name: 'Écrire' }));
  const win = await screen.findByRole('dialog', { name: "Fenêtre d'écriture" }, { timeout: 5000 });
  await within(win).findByRole('combobox', { name: 'De' }, { timeout: 5000 });
  return win;
}

describe('the floating window', () => {
  it('opens over the page: the reading pane stays', async () => {
    const win = await openWindow();
    expect(screen.getByRole('region', { name: 'Lecture' })).toBeTruthy();
    expect(win.contains(screen.getByRole('region', { name: 'Lecture' }))).toBe(false);
    expect(within(win).getByRole('region', { name: 'Nouveau message' })).toBeTruthy();
  });

  it('folds to its bar and opens again; the draft is kept', async () => {
    const win = await openWindow();
    await userEvent.type(within(win).getByRole('textbox', { name: 'Objet' }), 'Devis');
    await userEvent.click(within(win).getByRole('button', { name: 'Réduire' }));
    expect(win.getAttribute('data-minimized')).toBe('true');
    await userEvent.click(within(win).getByRole('button', { name: 'Rouvrir' }));
    expect(win.getAttribute('data-minimized')).toBe('false');
    expect(within(win).getByRole('textbox', { name: 'Objet' })).toHaveProperty('value', 'Devis');
  });

  it('is enlarged and brought back', async () => {
    const win = await openWindow();
    await userEvent.click(within(win).getByRole('button', { name: 'Agrandir' }));
    expect(win.getAttribute('data-maximized')).toBe('true');
    await userEvent.click(within(win).getByRole('button', { name: 'Réduire la taille' }));
    expect(win.getAttribute('data-maximized')).toBe('false');
  });

  it('is dragged by its header', async () => {
    const win = await openWindow();
    win.getBoundingClientRect = () => new DOMRect(400, 300, 600, 500);
    const header = within(win).getByRole('heading', { name: 'Nouveau message' }).parentElement as HTMLElement;
    header.setPointerCapture = () => {};
    fireEvent.pointerDown(header, { button: 0, clientX: 450, clientY: 320, pointerId: 1 });
    fireEvent.pointerMove(header, { clientX: 350, clientY: 270, pointerId: 1 });
    fireEvent.pointerUp(header, { pointerId: 1 });
    expect(win.style.left).toBe('300px');
    expect(win.style.top).toBe('250px');
  });

  it('Échap closes it, the draft kept', async () => {
    const win = await openWindow();
    await userEvent.click(within(win).getByRole('textbox', { name: 'Objet' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(useCompose.getState().session).toBeNull());
    expect(screen.queryByRole('dialog', { name: "Fenêtre d'écriture" })).toBeNull();
  });

  it('« Ouvrir dans une nouvelle fenêtre » opens /compose and hands the draft over', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    const win = await openWindow();
    await userEvent.type(within(win).getByRole('textbox', { name: 'Objet' }), 'Devis');
    await userEvent.click(within(win).getByRole('button', { name: 'Plus d’options' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Ouvrir dans une nouvelle fenêtre' }));
    expect(open).toHaveBeenCalledTimes(1);
    const url = String(open.mock.calls[0]?.[0]);
    expect(url).toMatch(/^\/compose\?k=/);
    // The new window asks for the draft; this one saves it, then lets go.
    const key = new URL(url, 'http://x').searchParams.get('k') ?? '';
    const draft = await act(() => window.__plimailCompose?.(key));
    expect(draft?.subject).toBe('Devis');
    expect(useCompose.getState().session).toBeNull();
    expect(await window.__plimailCompose?.(key)).toBeNull();
  });
});
