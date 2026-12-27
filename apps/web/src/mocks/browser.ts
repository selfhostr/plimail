import { route } from '@plimail/client';
import { setupWorker } from 'msw/browser';
import { api } from '../app/api.ts';
import { accounts } from './fixtures.ts';
import { handlers, live } from './handlers.ts';
import * as perf from './perfFixtures.ts';
import { filePromotions, recentPromotions } from './promotions.ts';

/** What the Playwright scenarios drive from the page: server events on `/ws`, and the mailbox they report. */
export type MockControl = {
  broadcast: (event: unknown) => void;
  setStarred: (id: string, starred: boolean) => void;
  setRead: (id: string, read: boolean) => void;
  /** Any call of the app, for what its answer sets off. */
  ask: () => void;
};

export async function startMockApi() {
  // The demo shows the Promotions folder, on for two accounts. A browser driven by a test keeps the mailbox the specs
  // were written for, unless `localStorage['plimail.mock.promotions']` asks: `on`, or `offer` (off, with recent advertising).
  const promotions = localStorage.getItem('plimail.mock.promotions');
  if (promotions === 'offer') recentPromotions(accounts[0]?.id ?? '', 12);
  else if (promotions === 'on' || !navigator.webdriver) filePromotions();
  await setupWorker(...handlers).start({ onUnhandledFrame: 'bypass', quiet: true });
  const control: MockControl = {
    broadcast: (event) => live.broadcast(JSON.stringify(event)),
    setStarred: perf.setStarred,
    setRead: perf.setRead,
    ask: () => void api.call(route('accounts.list'), {}).catch(() => undefined),
  };
  (window as unknown as { __mockControl: MockControl }).__mockControl = control;
}
