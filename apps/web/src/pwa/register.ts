// Registers the service worker and tells the page when a new version is waiting. A first install is silent: the
// banner is only for an update of a worker that already controls the page.
import { useSyncExternalStore } from 'react';

type Listener = () => void;

export type WorkerEnv = {
  container: Pick<ServiceWorkerContainer, 'register' | 'addEventListener' | 'controller'>;
  reload(): void;
};

// A new version is applied by itself, but only when nothing can be lost: no compose window is open and no field
// holds something typed. The app sets the first condition (`setReloadGuard`); the second is checked here.
let guard: () => boolean = () => true;
export function setReloadGuard(fn: () => boolean): void {
  guard = fn;
}

/** Whether a field of the page holds text that a reload would drop. */
function typing(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return (el.textContent ?? '').trim() !== '';
  return (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value.trim() !== '';
}

export const safeToReload = (): boolean => guard() && !typing();

let checkers: (() => void)[] = [];

/** Runs `go` now if it is safe, else as soon as it becomes so (re-checked on focus changes, tab hiding, and every 15 s). */
export function whenSafe(go: () => void): void {
  if (safeToReload()) {
    go();
    return;
  }
  const retry = () => {
    if (!safeToReload()) return;
    off();
    go();
  };
  const timer = setInterval(retry, 15_000);
  document.addEventListener('visibilitychange', retry);
  const off = () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', retry);
    checkers = checkers.filter((c) => c !== retry);
  };
  checkers.push(retry);
}

/** The app calls this when something that made a reload unsafe ends (a compose window closed). */
export function recheckReload(): void {
  for (const c of [...checkers]) c();
}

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
    // The banner stays as a manual way; the update is applied by itself at the first safe moment.
    whenSafe(applyUpdate);
  };
  const follow = () => {
    const next = reg.installing;
    next?.addEventListener('statechange', () => {
      if (next.state === 'installed') offer(next);
    });
  };
  offer(reg.waiting);
  // The browser looks for a new version as the page opens: it may be on its way already, `updatefound` said and gone.
  follow();
  reg.addEventListener('updatefound', follow);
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
    // Another tab may have applied the update: this one reloads when it is safe too.
    whenSafe(env.reload);
  });
  // A tab left open for days still looks for a new version now and then, and when it comes back into view.
  let lastCheck = Date.now();
  const check = () => {
    lastCheck = Date.now();
    void reg.update().catch(() => undefined);
  };
  setInterval(check, 15 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck > 60 * 1000) check();
  });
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
