import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installInputModality } from './a11y/inputModality.ts';
import { createQueryClient } from './app/api.ts';
import { installPageErrors } from './app/pageErrors.ts';
import { makeRouter, preloadScreens } from './app/router.tsx';
import { initLanguage } from './i18n/core.ts';
import { LanguageRoot } from './i18n/react.tsx';
import { prepareOffline } from './offline/offline.ts';
import { ErrorBoundary } from './pages/ErrorBoundary.tsx';
import { listenEarlyPaletteKey } from './palette/openState.ts';
import { registerAppWorker, workerWanted } from './pwa/register.ts';
import './styles/global.css';

async function main() {
  installPageErrors();
  // Before anything is drawn: the first screen is in the language of the browser, not French then redrawn.
  await initLanguage();
  installInputModality();
  listenEarlyPaletteKey();
  if (import.meta.env.MODE === 'mock') {
    const { startMockApi } = await import('./mocks/browser.ts');
    await startMockApi();
  }
  if (workerWanted(import.meta.env.MODE, 'serviceWorker' in navigator)) {
    registerAppWorker().catch((err) => console.warn('service worker: not registered', err));
  }
  const root = document.getElementById('root');
  if (!root) throw new Error('#root is missing');
  const queryClient = createQueryClient();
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
  // The other screens' code, once the first one is up and the page has nothing else to do.
  const idle = window.requestIdleCallback ?? ((fn: () => void) => setTimeout(fn, 1));
  setTimeout(() => idle(() => void preloadScreens()), 2_000);
}

void main();
