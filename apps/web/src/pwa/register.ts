// Registers the service worker and tells the page when a new version is waiting. A first install is silent: the
// banner is only for an update of a worker that already controls the page.
import { useSyncExternalStore } from 'react';

type Listener = () => void;

export type WorkerEnv = {
  container: Pick<ServiceWorkerContainer, 'register' | 'addEventListener' | 'controller'>;
  reload(): void;
};

let waiting: ServiceWorker | null = null;
const listeners = new Set<Listener>();
const notify = () => {
  for (const l of listeners) l();
};

/** The worker that is installed and waits for the user to accept it, or null. */
export const updateWaiting = () => waiting;

/** Decides whether `reg` has a version waiting that the user should be offered. */
export function watchRegistration(
  reg: Pick<ServiceWorkerRegistration, 'waiting' | 'installing' | 'addEventListener'>,
  hadController: boolean,
): void {
  const offer = (worker: ServiceWorker | null) => {
    if (!worker || !hadController) return;
    waiting = worker;
    notify();
  };
  offer(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const next = reg.installing;
    next?.addEventListener('statechange', () => {
      if (next.state === 'installed') offer(next);
    });
  });
}

export async function registerAppWorker(env: WorkerEnv = browserEnv()): Promise<void> {
  const { container } = env;
  const hadController = container.controller != null;
  const reg = await container.register('/sw.js', { scope: '/', updateViaCache: 'none' });
  watchRegistration(reg, hadController);
  let reloading = false;
  container.addEventListener('controllerchange', () => {
    // The first claim of a fresh install is not an update, and one reload is enough.
    if (!hadController || reloading) return;
    reloading = true;
    env.reload();
  });
  // A tab left open for days still looks for a new version now and then.
  setInterval(() => void reg.update().catch(() => undefined), 60 * 60 * 1000);
}

function browserEnv(): WorkerEnv {
  return { container: navigator.serviceWorker, reload: () => window.location.reload() };
}

/** Asks the waiting worker to take over; the page reloads when it does. */
export function applyUpdate(): void {
  waiting?.postMessage({ type: 'SKIP_WAITING' });
}

export function useUpdateAvailable(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => waiting !== null,
  );
}

/** Whether this build registers a worker: a production build in a browser that has one. The mock build runs
 * MSW's worker on the same scope, and the dev server has no `/sw.js`. */
export function workerWanted(mode: string, hasWorker: boolean): boolean {
  return hasWorker && mode === 'production';
}
