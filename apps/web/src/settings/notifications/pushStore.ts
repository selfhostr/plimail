// The Web Push state of this browser, one for the whole page: the chat's bar, the profile menu and Réglages all read
// it here, so turning it on or off in one place shows in the others, and an error outlives the menu that raised it.
// Opening a page that uses it also registers a subscription the user turned on with the server again, once per page
// load: the server may have lost it (expired, other sign-in, restored data) while the browser still holds it.
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import {
  type BrowserPushState,
  disableBrowserPush,
  enableBrowserPush,
  pushFailure,
  readBrowserPush,
  registerBrowserPush,
} from './browserPush.ts';

export type PushError = 'blocked' | 'not_configured' | 'other' | 'disable';
export type PushSnapshot = { state: BrowserPushState; pending: boolean; error: PushError | null };

const initial: PushSnapshot = { state: { kind: 'loading' }, pending: false, error: null };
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
  try {
    set({ state: await readBrowserPush(userId) });
  } catch {
    set({ state: { kind: 'off' } });
  }
}

/** Reads the state; then, once per page load and user, tells the server about a subscription they turned on. */
async function start(userId: string) {
  await refresh(userId);
  if (snap.state.kind !== 'on' || synced.has(userId)) return;
  synced.add(userId);
  try {
    await registerBrowserPush();
  } catch {
    synced.delete(userId); // Retried at the next page that uses it; nothing to tell the user meanwhile.
  }
}

async function run(userId: string, action: () => Promise<boolean>, fail: PushError) {
  if (snap.pending) return;
  set({ pending: true, error: null });
  try {
    if (!(await action())) set({ error: 'blocked' });
  } catch (e) {
    set({ error: pushFailure(e) === 'not_configured' ? 'not_configured' : fail });
  }
  set({ pending: false });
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
    if (userId) void start(userId);
  }, [userId]);
  const enable = useCallback(() => {
    if (!userId) return;
    synced.add(userId); // enabling registers it with the server itself
    void run(userId, () => enableBrowserPush(userId), 'other');
  }, [userId]);
  const disable = useCallback(() => {
    if (userId)
      void run(
        userId,
        async () => {
          synced.delete(userId);
          await disableBrowserPush(userId);
          return true;
        },
        'disable',
      );
  }, [userId]);
  const canEnable = s.state.kind === 'ask' || s.state.kind === 'off';
  return { ...s, canEnable, enable, disable };
}
