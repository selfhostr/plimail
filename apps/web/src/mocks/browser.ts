import { setupWorker } from 'msw/browser';
import { handlers, live } from './handlers.ts';
import * as perf from './perfFixtures.ts';

/** What the Playwright scenarios drive from the page: server events on `/ws`, and the mailbox they report. */
export type MockControl = {
  broadcast: (event: unknown) => void;
  setStarred: (id: string, starred: boolean) => void;
  setRead: (id: string, read: boolean) => void;
};

export async function startMockApi() {
  await setupWorker(...handlers).start({ onUnhandledFrame: 'bypass', quiet: true });
  const control: MockControl = {
    broadcast: (event) => live.broadcast(JSON.stringify(event)),
    setStarred: perf.setStarred,
    setRead: perf.setRead,
  };
  (window as unknown as { __mockControl: MockControl }).__mockControl = control;
}
