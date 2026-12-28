// The agenda reads instants in the browser zone; the fixtures are written in Europe/Zurich.
process.env.TZ = 'Europe/Zurich';

import { cleanup, configure } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { resetAccountOpen } from '../accounts/collapsed.ts';
import { page, resetPage } from '../app/leave.ts';
import { resetProfileName } from '../mocks/authHandlers.ts';
import { resetChat } from '../mocks/chat.ts';
import { resetContactGroups } from '../mocks/contactGroups.ts';
import { resetContacts } from '../mocks/contactsFixtures.ts';
import { resetMailExtras } from '../mocks/mailExtras.ts';
import { resetMailMock } from '../mocks/mailFixtures.ts';
import { resetNotifyRulesMock } from '../mocks/notifyRules.ts';
import { resetOnboardingMock } from '../mocks/onboardingMock.ts';
import { resetPerfMock } from '../mocks/perfFixtures.ts';
import { resetPromotionsMock } from '../mocks/promotions.ts';
import { resetReactionsMock } from '../mocks/reactions.ts';
import { server } from '../mocks/server.ts';
import { resetSyncMock } from '../mocks/syncStatusFixtures.ts';
import { resetOffline } from '../offline/offline.ts';
import { setOfflineStore } from '../offline/store.ts';
import { useCompose } from '../screens/compose/store.ts';
import { resetNotices } from '../screens/mail/Notices.tsx';
import { resetUndo } from '../screens/mail/undo.ts';
import { resetOffer } from '../screens/promotions/Offer.tsx';
import { resetRuns } from '../screens/promotions/runs.ts';

// The page's live region repeats what a screen shows (a11y/Announcer.tsx): queries by text find the screen.
// Ten seconds for what appears by itself (one by default): on a busy machine the first call of a screen takes longer.
configure({ asyncUtilTimeout: 10_000, defaultIgnore: 'script, style, [data-announcer], [data-announcer] *' });

const realFetch = globalThis.fetch;

// jsdom lays nothing out and gives a Range no rectangles: the editor asks for them when it scrolls to the caret,
// sometimes after its test is over, which fails the whole run as an unhandled error.
if (typeof Range !== 'undefined') {
  Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
}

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
// A composer unmounted by the cleanup after the hook below can still write its copy (localDraft.ts): a test
// starts without one, or it would open again in the next test.
beforeEach(() => {
  localStorage.clear();
  // jsdom loads no page: a load only forgets what the last one had shown.
  page.reload = resetPage;
  page.open = resetPage;
});
afterEach(() => {
  cleanup();
  resetPage();
  server.resetHandlers();
  resetUndo();
  resetNotices();
  resetMailMock();
  resetPromotionsMock();
  resetOffer();
  resetRuns();
  resetChat();
  (globalThis as { __mockNoChat?: boolean }).__mockNoChat = false;
  resetProfileName();
  resetContacts();
  resetContactGroups();
  resetPerfMock();
  resetMailExtras();
  resetOnboardingMock();
  resetNotifyRulesMock();
  (globalThis as { __mockNoAccounts?: boolean }).__mockNoAccounts = false;
  resetReactionsMock();
  resetSyncMock();
  // An open composer replaces the reading pane: it must not outlive its test.
  useCompose.setState({ sessions: [], toast: null });
  resetAccountOpen();
  resetOffline();
  setOfflineStore(null);
  localStorage.clear();
});
afterAll(async () => {
  // The editor of the last test is destroyed by a timer of 1 ms (@tiptap/react) that needs `window`: it runs now, not
  // after the page of the file is gone (« window is not defined »).
  await new Promise((done) => setTimeout(done, 20));
  server.close();
  globalThis.fetch = realFetch;
});
