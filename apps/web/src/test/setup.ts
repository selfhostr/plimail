// The agenda reads instants in the browser zone; the fixtures are written in Europe/Zurich.
process.env.TZ = 'Europe/Zurich';

import { cleanup, configure } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { resetAccountOpen } from '../accounts/collapsed.ts';
import { resetMailMock } from '../mocks/mailFixtures.ts';
import { resetOnboardingMock } from '../mocks/onboardingMock.ts';
import { resetReactionsMock } from '../mocks/reactions.ts';
import { server } from '../mocks/server.ts';

// The page's live region repeats what a screen shows (a11y/Announcer.tsx): queries by text find the screen.
configure({ defaultIgnore: 'script, style, [data-announcer], [data-announcer] *' });

const realFetch = globalThis.fetch;

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
  // The app fetches same-origin paths; Node's fetch needs an absolute URL, and refuses jsdom's AbortSignal.
  const mswFetch = globalThis.fetch;
  globalThis.fetch = (input, init) =>
    mswFetch(typeof input === 'string' ? new URL(input, window.location.origin) : input, {
      ...init,
      signal: undefined,
    });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
  resetMailMock();
  resetOnboardingMock();
  (globalThis as { __mockNoAccounts?: boolean }).__mockNoAccounts = false;
  resetReactionsMock();
  resetAccountOpen();
});
afterAll(() => {
  server.close();
  globalThis.fetch = realFetch;
});
