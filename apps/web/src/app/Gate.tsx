import { LockedError, SessionExpiredError } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { type ReactNode, Suspense, useEffect, useLayoutEffect, useState } from 'react';
import { forgetOffline, useOfflineMode } from '../offline/offline.ts';
import { usePreferencesQuery } from '../settings/prefs.ts';
import { showChosenTheme } from '../theme.ts';
import { type Me, useMe } from './api.ts';
import { autoLockMs, lockNow, useAutoLock } from './autoLock.ts';
import s from './Gate.module.css';
import { LockScreen } from './lazy.ts';
import { useLiveUpdates } from './live.ts';

/** Locks the session after the idle time of Réglages > Sécurité; mounted only while unlocked and a PIN exists. */
function AutoLock() {
  const queryClient = useQueryClient();
  const prefs = usePreferencesQuery();
  const ms = autoLockMs(prefs.data?.autoLockMinutes);
  useAutoLock({
    enabled: true,
    ms,
    onLock: () => {
      void lockNow().then(
        () =>
          queryClient.setQueryData<{ user: Me }>(['auth.me'], (old) =>
            old ? { user: { ...old.user, locked: true } } : old,
          ),
        () => undefined,
      );
    },
  });
  return null;
}

/**
 * Shows the app once `auth.me` answers. No session: the sign-in page, which comes back here. A locked
 * session: the lock screen, with the app kept mounted (hidden) once it has been shown.
 */
export function Gate({ children }: { children: ReactNode }) {
  const me = useMe();
  const router = useRouter();
  const locked = me.data?.user.locked === true || me.error instanceof LockedError;
  const ready = me.isSuccess && !locked;
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (ready) setOpened(true);
  }, [ready]);
  const userId = me.data?.user.id;
  useLiveUpdates(ready, userId);
  useOfflineMode(useQueryClient(), me.data?.user.id);
  const expired = me.error instanceof SessionExpiredError;
  // A dead session leaves no mail behind in the browser.
  useEffect(() => {
    if (expired) void forgetOffline();
  }, [expired]);
  useEffect(() => {
    if (!expired) return;
    const redirect = router.state.location.href;
    void router.navigate({ to: '/login', search: { redirect }, replace: true });
  }, [expired, router]);

  const blank = expired || me.isPending;
  // Any other failure of `auth.me` (offline, server error) leaves the app to show its own errors.
  const showApp = ready || opened || (me.isError && !locked);
  // Before the paint that shows the app or its lock screen, never on the empty page before it: a visitor without a
  // session goes from here to the sign-in page, which follows the computer.
  useLayoutEffect(() => {
    if (!blank) showChosenTheme();
  }, [blank]);

  if (blank) return null;
  return (
    <>
      {ready && me.data?.user.hasLockPin ? <AutoLock /> : null}
      {locked ? (
        // A chunk of its own: only a locked session needs it. The app stays hidden meanwhile.
        <Suspense fallback={null}>
          <LockScreen user={me.data?.user} />
        </Suspense>
      ) : null}
      {showApp ? (
        // Keyed by user: another user signing in mounts the app afresh, with no state of the previous one.
        <div className={s.app} hidden={locked} key={userId}>
          {children}
        </div>
      ) : null}
    </>
  );
}
