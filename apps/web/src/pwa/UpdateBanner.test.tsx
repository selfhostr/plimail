import { act, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { watchRegistration } from './register.ts';
import { UpdateBanner } from './UpdateBanner.tsx';

describe('UpdateBanner', () => {
  it('is absent until a version waits, then offers to reload', async () => {
    render(<UpdateBanner />);
    expect(screen.queryByRole('status')).toBeNull();
    const postMessage = vi.fn();
    const worker = { postMessage } as unknown as ServiceWorker;
    act(() =>
      watchRegistration(
        {
          waiting: worker,
          installing: null,
          addEventListener: vi.fn(),
        } as unknown as ServiceWorkerRegistration,
        true,
      ),
    );
    expect(screen.getByRole('status').textContent).toContain('Nouvelle version disponible.');
    await userEvent.click(screen.getByRole('button', { name: 'Recharger' }));
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });
});
