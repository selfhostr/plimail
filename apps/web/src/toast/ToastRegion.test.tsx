import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SendToast } from '../screens/compose/ComposeLayer.tsx';
import { useCompose } from '../screens/compose/store.ts';
import { notify } from '../screens/mail/Notices.tsx';
import { offerUndo, resetUndo } from '../screens/mail/undo.ts';
import { clearToasts, pushToast } from '../screens/tasks/toasts.ts';
import { showToast } from './store.ts';
import { liftFor, ToastRegion } from './ToastRegion.tsx';

afterEach(() => {
  resetUndo();
  clearToasts();
  useCompose.setState({ session: null, toast: null });
});

const rect = (left: number, top: number, right: number, bottom: number) =>
  ({ left, top, right, bottom, width: right - left, height: bottom - top }) as DOMRect;

function mount() {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <SendToast />
      <ToastRegion />
    </QueryClientProvider>,
  );
}

describe('the one notice', () => {
  it('shows every source in the same region, in the same shape', () => {
    mount();
    act(() => {
      offerUndo('Mail archivé.', () => {});
      pushToast({ message: 'Tâche terminée.', undoLabel: 'Annuler', undo: () => {} });
      notify('Échec', 'error');
      useCompose.getState().showToast({ text: 'Message envoyé' });
    });
    const region = document.querySelector('[data-toast-region]') as HTMLElement;
    const toasts = region.querySelectorAll('[data-toast]');
    // Three at most: the oldest (the mail undo) made room.
    expect(toasts).toHaveLength(3);
    expect(document.querySelectorAll('[data-toast-region]')).toHaveLength(1);
    for (const toast of toasts) expect(toast.parentElement).toBe(region);
    expect(region.getAttribute('aria-live')).toBe('polite');
  });

  it('puts every source at the bottom right, whatever it says', () => {
    mount();
    act(() => {
      notify('Échec');
    });
    const region = document.querySelector('[data-toast-region]') as HTMLElement;
    expect(region.className).toMatch(/region/);
    // The position is one CSS rule on the region; no notice carries a position of its own.
    for (const el of region.querySelectorAll('[data-toast]'))
      expect((el as HTMLElement).style.position).toBe('');
  });

  it('an error is announced as an alert and has a labelled cross', async () => {
    mount();
    act(() => {
      notify('Échec de la suppression');
    });
    const alert = screen.getByRole('alert');
    expect(within(alert).getByRole('button', { name: 'Fermer' })).toBeTruthy();
    await userEvent.click(within(alert).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('its buttons are reachable with the keyboard and close the notice', async () => {
    const undo = vi.fn();
    mount();
    act(() => {
      showToast({ text: 'Fait', actions: [{ label: 'Annuler', run: undo }], close: { label: 'Fermer' } });
    });
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe('Annuler');
    await userEvent.keyboard('{Enter}');
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Fait')).toBeNull();
  });
});

describe('the compose window in the way', () => {
  const region = rect(1000, 800, 1432, 892);
  it('does not lift the notices when the window is elsewhere or absent', () => {
    expect(liftFor(region, undefined, 900)).toBe(0);
    expect(liftFor(region, rect(100, 300, 500, 880), 900)).toBe(0);
  });
  it('lifts them above the window at the bottom right, and above its folded bar', () => {
    expect(liftFor(region, rect(1000, 400, 1432, 900), 900)).toBe(500);
    expect(liftFor(region, rect(1100, 852, 1432, 900), 900)).toBe(48);
  });
});
