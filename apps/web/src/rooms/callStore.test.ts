// A call chunk that does not load (offline, replaced by a new version) frees the state and says so.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetToasts, toastItems } from '../toast/store.ts';

vi.mock('./controller.ts', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

import { getActiveCall, joinCall } from './callStore.ts';

afterEach(() => resetToasts());

describe('joinCall when the call chunk cannot be loaded', () => {
  it('frees the state, and shows an error toast', async () => {
    joinCall('r1', 'Atelier');
    await vi.waitFor(() => expect(toastItems().some((t) => t.tone === 'error')).toBe(true));
    expect(getActiveCall()).toBeNull();
    expect(toastItems()[0]?.text).toContain('salons vocaux');
  });
});
