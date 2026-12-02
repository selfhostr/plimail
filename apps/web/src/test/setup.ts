import { cleanup } from '@testing-library/react';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { resetMailMock } from '../mocks/mailFixtures.ts';
import { server } from '../mocks/server.ts';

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
});
afterAll(() => {
  server.close();
  globalThis.fetch = realFetch;
});
