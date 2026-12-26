import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installInputModality } from './a11y/inputModality.ts';
import { createQueryClient } from './app/api.ts';
import { startEarlyQueries } from './app/earlyStart.ts';
import { startFirstScreenClock, whenFirstScreenReady } from './app/firstScreen.ts';
import { load, mailWindows, ReadingPane } from './app/lazy.ts';
import { installPageErrors } from './app/pageErrors.ts';
import { restoring } from './app/restoring.ts';
import { makeRouter, preloadScreens } from './app/router.tsx';
import { forgetSignedOut } from './app/storedKeys.ts';
import { initLanguage } from './i18n/core.ts';
import { keepLanguage } from './i18n/keep.ts';
import { LanguageRoot } from './i18n/react.tsx';
import { knownUser, prepareOffline } from './offline/offline.ts';
import { ErrorBoundary } from './pages/ErrorBoundary.tsx';
import { listenEarlyPaletteKey } from './palette/openState.ts';
import { recheckReload, registerAppWorker, setReloadGuard, workerWanted } from './pwa/register.ts';
import { useCompose } from './screens/compose/store.ts';
import './styles/global.css';

async function main() {
  installPageErrors();
  // The calls of the first screen leave now, beside the language and the first draw (see earlyStart.ts).
  const queryClient = createQueryClient();
  if (import.meta.env.MODE !== 'mock') {
    // Nobody is signed in here: what waited too long for its author goes.
    if (!knownUser()) forgetSignedOut();
    startEarlyQueries(queryClient);
  }
  // Before anything is drawn: the first screen is in the language of the browser, not French then redrawn.
  await initLanguage();
  installInputModality();
  listenEarlyPaletteKey();
  if (import.meta.env.MODE === 'mock') {
    const { startMockApi } = await import('./mocks/browser.ts');
    await startMockApi();
  }
  if (workerWanted(import.meta.env.MODE, 'serviceWorker' in navigator)) {
    // Never reload under a compose window (or a send that can still be undone), nor under the result of a restore: the update waits for it to close.
    setReloadGuard(() => {
      const { sessions, toast } = useCompose.getState();
      return restoring() === null && sessions.length === 0 && !(toast?.undo && toast.undo.until > Date.now());
    });
    useCompose.subscribe(recheckReload);
    registerAppWorker().catch((err) => console.warn('service worker: not registered', err));
    void whenFirstScreenReady().then(() => keepLanguage());
  }
  const root = document.getElementById('root');
  if (!root) throw new Error('#root is missing');
  const router = makeRouter();
  await prepareOffline(queryClient);
  createRoot(root).render(
    <StrictMode>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <LanguageRoot>
            <RouterProvider router={router} />
          </LanguageRoot>
        </QueryClientProvider>
      </ErrorBoundary>
    </StrictMode>,
  );
  // The other screens' code, once the first one is drawn (or after 6 s on a page that is not the mail list) and the
  // page has nothing else to do. The reading pane comes first: a mail is opened within seconds.
  startFirstScreenClock(6_000);
  void whenFirstScreenReady().then(() => {
    void load(ReadingPane, ...mailWindows);
    const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 1));
    setTimeout(() => idle(() => void preloadScreens(), { timeout: 4_000 }), 1_000);
  });
}

void main();
