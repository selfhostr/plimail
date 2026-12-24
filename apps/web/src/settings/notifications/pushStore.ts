// The Web Push state of this browser, one for the whole page: the chat's bar, the profile menu and Réglages all read
// it here, so turning it on or off in one place shows in the others, and an error outlives the menu that raised it.
// Nothing asks the user anything on its own. Once per page load, what they turned on is put right without a word: the
// server may have lost the subscription (expired, other sign-in, restored data), the browser too, or its push may work
// again (Brave's setting changed). A failure of that is only remembered.
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  type BrowserPushState,
  claimBrowserPush,
  disableBrowserPush,
  enableBrowserPush,
  pushChoice,
  readBrowserPush,
  subscribeBrowser,
} from './browserPush.ts';
import { onPushChoice } from './pushChoice.ts';
import { lastPushFailure, type PushFailure, pushFailureOf } from './pushFailure.ts';

/** `error`: what the last click of this page met. `known`: the last failure in this browser, whenever it was. */
export type PushSnapshot = {
  state: BrowserPushState;
  pending: boolean;
  error: PushFailure | null;
  known: PushFailure | null;
};

const initial: PushSnapshot = { state: { kind: 'loading' }, pending: false, error: null, known: null };
let snap = initial;
const listeners = new Set<() => void>();
let synced = new Set<string>();

function set(patch: Partial<PushSnapshot>) {
  snap = { ...snap, ...patch };
  for (const l of listeners) l();
}

/** Tests: forget everything this page knew. */
export function resetPushStore() {
  snap = initial;
  synced = new Set();
}

async function refresh(userId: string) {
  const known = lastPushFailure(userId);
  try {
    set({ state: await readBrowserPush(userId), known });
  } catch {
    set({ state: { kind: 'off' }, known });
  }
}

/** The page left this sign-in (expired, locked): the next one registers the browser again, under its own session. */
export function forgetPushSync(userId: string) {
  synced.delete(userId);
}

/** Reads the state; then, once per page load and user, puts right what they turned on. */
export async function startPush(userId: string) {
  await claimBrowserPush(userId).catch((err) => console.warn('push: subscription not checked', err));
  await refresh(userId);
  const { kind } = snap.state;
  const wanted = kind === 'on' || kind === 'open' || (kind === 'off' && pushChoice(userId) === 'on');
  if (!wanted || synced.has(userId)) return;
  synced.add(userId);
  const failure = await subscribeBrowser(userId);
  // Not the browser's fault (signed out, server away): tried again by the next page that uses it.
  if (failure && pushChoice(userId) !== 'open') synced.delete(userId);
  await refresh(userId);
}

async function run(userId: string, action: () => Promise<PushFailure | null>) {
  if (snap.pending) return;
  set({ pending: true, error: null });
  const error = await action().catch(pushFailureOf);
  set({ pending: false, error });
  await refresh(userId);
}

export function usePushState(userId: string | undefined) {
  const s = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snap,
  );
  useEffect(() => {
    if (!userId) return;
    void startPush(userId);
    // Turned on or off in another tab.
    return onPushChoice(() => void refresh(userId));
  }, [userId]);
  const enable = useCallback(() => {
    if (!userId) return;
    synced.add(userId); // enabling registers it with the server itself
    void run(userId, () => enableBrowserPush(userId));
  }, [userId]);
  const disable = useCallback(() => {
    if (userId)
      void run(userId, async () => {
        synced.delete(userId);
        try {
          await disableBrowserPush(userId);
          return null;
        } catch (err) {
          return { cause: 'disable', detail: (await pushFailureOf(err)).detail };
        }
      });
  }, [userId]);
  const dismissError = useCallback(() => set({ error: null }), []);
  const canEnable = s.state.kind === 'ask' || s.state.kind === 'off';
  return { ...s, canEnable, enable, disable, dismissError };
}
