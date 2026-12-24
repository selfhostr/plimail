// A backup is being restored from this browser. Its server ends every session, then gives this browser a new one: a
// call made in between is refused, and what the page holds is of the instance of before. So from the first byte sent
// to « Continuer » no tab of this browser shows the app, or calls anything (RestoreGuard.tsx). It ends with a page
// loaded afresh, or, when the server refused and changed nothing, with the app as it was.
import { useSyncExternalStore } from 'react';
import type { RestoreResult } from '../admin/backupApi.ts';
import { forgetOffline } from '../offline/offline.ts';
import { isAuthPath } from '../screens/auth/session.ts';

export type Restoring =
  | { at: 'running'; progress: string }
  | { at: 'done'; result: RestoreResult }
  /** No answer came back: the server may have restored or not. */
  | { at: 'lost' }
  /** Another tab of this browser restores. */
  | { at: 'elsewhere' };

/** What the tabs of a browser tell each other. `ask`: a tab that has just opened; `lost`: the restoring tab is gone. */
type Word = 'ask' | 'running' | 'refused' | 'lost' | 'restored' | 'signedOut';

/** The one way out to another page, apart for the tests. */
export const leave = { to: (url: string) => window.location.replace(url) };

let state: Restoring | null = null;
const listeners = new Set<() => void>();
const set = (next: Restoring | null) => {
  state = next;
  for (const l of [...listeners]) l();
};

export const restoring = (): Restoring | null => state;

export function useRestoring(): Restoring | null {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, restoring);
}

/** Whether this page belongs to someone signed in, or to the sign-in page: the others keep what is typed there. */
const concerned = () => window.location.pathname === '/login' || !isAuthPath(window.location.pathname);

let channel: BroadcastChannel | null = null;
const tell = (word: Word) => channel?.postMessage(word);

const afresh = (signedOut: boolean) => leave.to(signedOut ? '/login?notice=restored' : '/');

function hear(word: Word) {
  if (word === 'ask') {
    if (state?.at === 'running') tell('running');
    return;
  }
  if (!concerned()) return;
  if (word === 'running') {
    if (state === null) set({ at: 'elsewhere' });
  } else if (word === 'refused') {
    if (state?.at === 'elsewhere') set(null);
  } else if (word === 'restored' || word === 'signedOut') {
    // The result of a restore stays on the screen of the tab that made it.
    if (state === null || state.at === 'elsewhere') afresh(word === 'signedOut');
  } else if (state?.at === 'elsewhere') void forgetOffline().finally(() => afresh(false));
}

/** Listens to the other tabs; returns what stops it. */
export function joinTabs(): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  const mine = new BroadcastChannel('plimail-restore');
  channel = mine;
  mine.onmessage = (ev) => hear(ev.data as Word);
  tell('ask');
  return () => {
    mine.close();
    if (channel === mine) channel = null;
  };
}

const onLeaving = (ev: BeforeUnloadEvent) => ev.preventDefault();
const onGone = () => tell('lost');

/** The server said no and changed nothing: `run` throws it, anything else it throws leaves the outcome unknown. */
export class RestoreRefused extends Error {}

/** Holds every tab while `run` restores. Rejects, with the app back, only when nothing was changed. */
export async function holdForRestore(
  run: (progress: (text: string) => void) => Promise<RestoreResult>,
): Promise<void> {
  set({ at: 'running', progress: '' });
  tell('running');
  window.addEventListener('beforeunload', onLeaving);
  window.addEventListener('pagehide', onGone);
  try {
    const result = await run((progress) => set({ at: 'running', progress }));
    // Before the other tabs load again: nothing of the instance of before is left for them.
    await forgetOffline();
    set({ at: 'done', result });
    tell(result.signedOut ? 'signedOut' : 'restored');
  } catch (err) {
    if (err instanceof RestoreRefused) {
      set(null);
      tell('refused');
      throw err;
    }
    await forgetOffline();
    set({ at: 'lost' });
    tell('lost');
  } finally {
    window.removeEventListener('beforeunload', onLeaving);
    window.removeEventListener('pagehide', onGone);
  }
}

/** « Continuer »: everything is loaded again, from the page on. */
export function continueAfresh() {
  afresh(state?.at === 'done' && state.result.signedOut);
}

/** For tests. */
export function resetRestoring() {
  set(null);
}
