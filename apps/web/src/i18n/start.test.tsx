// What the first screen waits for: the texts of the language, all asked for at once, and the clock of last time, so
// that the app is drawn once.
import { route } from '@plimail/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, waitFor } from '@testing-library/react';
import { HttpResponse, http } from 'msw';
import { useEffect } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import * as fx from '../mocks/fixtures.ts';
import { server } from '../mocks/server.ts';
import { usePreferencesQuery } from '../settings/prefs.ts';
import { currentTimeFormat, initLanguage, loadLanguage, setTimeFormat } from './core.ts';
import { LanguageRoot } from './react.tsx';

const german = vi.hoisted(() => {
  let asked = () => {};
  const seen = new Promise<void>((resolve) => {
    asked = resolve;
  });
  return { asked: () => asked(), seen };
});
vi.mock('./de.ts', () => {
  german.asked();
  return { default: {} };
});
// English comes only once German has been asked for: one after the other would wait for ever.
vi.mock('./en.ts', async () => {
  await german.seen;
  return { default: {} };
});

afterEach(() => {
  setTimeFormat('auto');
  localStorage.clear();
});

it('asks for English and for the language at the same time', async () => {
  await loadLanguage('de');
}, 5_000);

function App({ mounted }: { mounted: () => void }) {
  usePreferencesQuery();
  // biome-ignore lint/correctness/useExhaustiveDependencies: counts the mounts, not the draws.
  useEffect(mounted, []);
  return null;
}

function countMounts() {
  const mounted = vi.fn();
  server.use(
    http.get(`*${route('auth.getPreferences').path}`, () =>
      HttpResponse.json({ ...fx.preferences, timeFormat: '24' }),
    ),
  );
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <LanguageRoot>
        <App mounted={mounted} />
      </LanguageRoot>
    </QueryClientProvider>,
  );
  return { mounted, view };
}

it('draws the app once when the clock is the one of last time', async () => {
  const first = countMounts();
  await waitFor(() => expect(currentTimeFormat()).toBe('24'));
  await waitFor(() => expect(first.mounted).toHaveBeenCalledTimes(2));
  first.view.unmount();
  // The page is loaded again: the memory of the module is gone, not the browser's.
  const kept = { ...localStorage };
  setTimeFormat('auto');
  Object.assign(localStorage, kept);
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['fr']);
  await initLanguage();
  expect(currentTimeFormat()).toBe('24');
  const again = countMounts();
  await new Promise((done) => setTimeout(done, 300));
  expect(again.mounted).toHaveBeenCalledTimes(1);
  expect(currentTimeFormat()).toBe('24');
});
