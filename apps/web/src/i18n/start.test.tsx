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
import {
  currentTimeFormat,
  defineStrings,
  initLanguage,
  setLanguage,
  setTimeFormat,
  withTexts,
} from './core.ts';
import { LanguageRoot } from './react.tsx';

const asked = vi.hoisted(() => [] as string[]);
vi.mock('virtual:texts/en-first', () => {
  asked.push('en-first');
  return { default: {} };
});
vi.mock('virtual:texts/de-first', () => {
  asked.push('de-first');
  return { default: { 'start.first': { hello: 'Guten Tag' } } };
});
vi.mock('virtual:texts/de-rest', () => {
  asked.push('de-rest');
  return { default: { 'start.rest': { bye: 'Auf Wiedersehen' } } };
});

afterEach(() => {
  setTimeFormat('auto');
  localStorage.clear();
});

it('starts with the first texts of the language alone, and a screen comes with the rest', async () => {
  const first = defineStrings('start.first', { hello: 'Bonjour' });
  const rest = defineStrings('start.rest', { bye: 'Au revoir' });
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-CH']);
  await initLanguage();
  expect(asked).toEqual(['de-first']);
  expect(first.hello).toBe('Guten Tag');
  expect(rest.bye).toBe('Au revoir');
  // A text read too early does not stay in French.
  await expect(withTexts(Promise.resolve('the screen'))).resolves.toBe('the screen');
  expect(asked).toEqual(['de-first', 'de-rest']);
  expect(rest.bye).toBe('Auf Wiedersehen');
  await setLanguage('fr');
});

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
