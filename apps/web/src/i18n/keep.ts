// The texts of the language in use, whole, in the copy a start without a network opens from. The worker keeps what
// passes through it, and the first texts of a first visit came before it was there.
import { subscribeLanguage, textFiles, wantedLanguage } from './core.ts';

/** Resolves once a worker answers for this page. */
function worked(container: ServiceWorkerContainer): Promise<void> {
  if (container.controller) return Promise.resolve();
  return new Promise((resolve) => {
    container.addEventListener('controllerchange', () => resolve(), { once: true });
  });
}

async function keep(container: ServiceWorkerContainer): Promise<void> {
  await worked(container);
  for (const file of textFiles(wantedLanguage())) {
    // Through the worker, which puts it in the copy. Without an answer: at the next start.
    if (!(await caches.match(file, { ignoreVary: true }))) await fetch(file).catch(() => undefined);
  }
}

/** Call once the first screen is drawn. */
export function keepLanguage(container: ServiceWorkerContainer = navigator.serviceWorker): void {
  const again = () => void keep(container).catch(() => undefined);
  again();
  subscribeLanguage(again);
}
