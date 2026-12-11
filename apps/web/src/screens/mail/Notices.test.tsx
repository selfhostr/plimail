import { act, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastRegion } from '../../toast/ToastRegion.tsx';
import { notify } from './Notices.tsx';
import { offerUndo, resetUndo, UNDO_MS } from './undo.ts';

afterEach(() => {
  resetUndo();
  vi.useRealTimers();
});

describe('the undo bar', () => {
  it('closes when its time is up', () => {
    vi.useFakeTimers();
    render(<ToastRegion />);
    act(() => offerUndo('Mail archivé.', () => {}));
    expect(screen.getByText('Mail archivé.')).toBeTruthy();
    expect(document.querySelector('[data-undo-notice] [data-toast-progress]')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(UNDO_MS);
    });
    expect(screen.queryByText('Mail archivé.')).toBeNull();
  });

  it('Annuler takes the action back and the cross lets it stand', async () => {
    const undo = vi.fn();
    render(<ToastRegion />);
    act(() => offerUndo('Mail archivé.', undo));
    await userEvent.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Mail archivé.')).toBeNull();
    act(() => offerUndo('Mail supprimé.', undo));
    await userEvent.click(
      within(screen.getByText('Mail supprimé.').parentElement as HTMLElement).getByRole('button', {
        name: 'Fermer',
      }),
    );
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Mail supprimé.')).toBeNull();
  });
});

describe('notify', () => {
  it('shows the same text once', () => {
    render(<ToastRegion />);
    act(() => {
      notify('Échec');
      notify('Échec');
    });
    expect(screen.getAllByText('Échec')).toHaveLength(1);
  });
});
