// The code of a part of the app that is a file of its own, when the file does not come. `lazyRouteComponent` takes every
// failure for a build the server no longer has: it loads the page again, once, then throws, and nothing under the root
// catches it. Without a network that load is the browser's own error page; and the loss of a stylesheet is not even
// known to it, and goes straight to the root error page. Here a file lost with the network is waited for instead: a part
// keeps its Suspense fallback, a whole screen says so in its own place. A file the server no longer has loads the page
// again once, as before.
import { lazyRouteComponent } from '@tanstack/react-router';
import { type ComponentType, lazy as reactLazy, Suspense } from 'react';
import { LoadError } from '../status/StateViews.tsx';
import { t } from '../strings.ts';
import { RETRY_MS, TRY_MS } from './unfinished.ts';
import { somethingUnsaved } from './unsaved.ts';

// biome-ignore lint/suspicious/noExplicitAny: the constraint of `lazyRouteComponent`, for a module of any exports
type Module = Record<string, any>;

/** What Chrome, Firefox and Safari say of a module that did not come, and Vite of its stylesheet. */
const NOT_THERE =
  /^(?:(?:Failed to fetch|error loading) dynamically imported module|Importing a module script failed|Unable to preload CSS)/;
const notThere = (err: unknown): err is Error => err instanceof Error && NOT_THERE.test(err.message);

let asking: Promise<boolean> | null = null;

/** Whether the server can be reached: the browser may say it has a network when nothing answers. */
function serverAnswers(): Promise<boolean> {
  if (!navigator.onLine) return Promise.resolve(false);
  asking ??= fetch('/', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(TRY_MS) })
    .then(
      (res) => res.status < 500,
      () => false,
    )
    .finally(() => {
      asking = null;
    });
  return asking;
}

let back: Promise<void> | null = null;
let look = () => {};

/** Resolves once the server answers again. One look at a time, however many files wait. */
function serverBack(): Promise<void> {
  back ??= new Promise((resolve) => {
    look = () =>
      void serverAnswers().then((yes) => {
        if (!yes) return;
        clearInterval(timer);
        window.removeEventListener('online', look);
        look = () => {};
        back = null;
        resolve();
      });
    const timer = setInterval(look, RETRY_MS);
    window.addEventListener('online', look);
  });
  return back;
}

let waiting = 0;

/** Some file was lost and is waited for. */
export const filesLost = (): boolean => waiting > 0;

/** The file, however long the network is away (`onLost` is told once). Rejects only when the server no longer has it. */
async function fetched<T>(load: () => Promise<T>, onLost?: () => void): Promise<T> {
  let lost = false;
  try {
    for (;;) {
      try {
        return await load();
      } catch (err) {
        if (!notThere(err)) throw err;
        // Once waited for, it is not what the user just asked for: no load of the page under what is being written.
        if ((await serverAnswers()) && !(lost && somethingUnsaved()))
          // In the words `lazyRouteComponent` knows, a stylesheet too.
          throw new TypeError(`Failed to fetch dynamically imported module: ${err.message}`);
      }
      if (!lost) {
        lost = true;
        waiting++;
        onLost?.();
      }
      await serverBack();
    }
  } finally {
    if (lost) waiting--;
  }
}

/** A part of a screen: until its file is there, the fallback of the `Suspense` around it. */
export function lazyPart<T extends Module, K extends keyof T>(load: () => Promise<T>, name: K) {
  return lazyRouteComponent<T, K>(() => fetched(load), name);
}

/** React's own `lazy`, whose file is waited for in the same way. One the server no longer has throws, as before. */
// biome-ignore lint/suspicious/noExplicitAny: the constraint of React's `lazy`
export function lazy<C extends ComponentType<any>>(load: () => Promise<{ default: C }>) {
  return reactLazy(() => fetched(load));
}

/** In the place of a screen whose file is lost, until it is there. */
function WaitedFor({ File, props }: { File: ComponentType<object>; props: object }) {
  return (
    <Suspense fallback={<LoadError message={t.state.loadFailed} onRetry={() => look()} />}>
      <File {...props} />
    </Suspense>
  );
}

/** A whole screen: without its file, a sentence and « Réessayer » in its place. */
export function lazyScreen<T extends Module, K extends keyof T>(load: () => Promise<T>, name: K) {
  const orSaysSo = () =>
    new Promise<T>((resolve, reject) => {
      const file = fetched(load, () => {
        const Later = lazyRouteComponent(() => file, name) as ComponentType<object>;
        resolve({ [name]: (props: object) => <WaitedFor File={Later} props={props} /> } as unknown as T);
      });
      file.then(resolve, reject);
    });
  return lazyRouteComponent<T, K>(orSaysSo, name);
}
