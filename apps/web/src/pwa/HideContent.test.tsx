import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { HideContent } from './HideContent.tsx';
import { readPrefs } from './prefs.ts';

beforeEach(() => {
  const store = new Map<string, Response>();
  globalThis.caches = {
    open: async () => ({
      put: async (k: string, r: Response) => void store.set(k, r),
      match: async (k: string) => store.get(k)?.clone(),
    }),
  } as unknown as CacheStorage;
});

describe('HideContent', () => {
  it('saves the choice where the worker reads it', async () => {
    render(<HideContent />);
    const toggle = await screen.findByRole('switch', { name: 'Masquer le contenu des notifications' });
    expect(toggle).toHaveProperty('checked', false);
    await userEvent.click(toggle);
    await waitFor(async () => expect(await readPrefs()).toEqual({ hideContent: true }));
    expect(toggle).toHaveProperty('checked', true);
  });
});
