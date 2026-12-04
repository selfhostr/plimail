import { LockedError, SessionExpiredError } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { forgetOffline, useOfflineMode } from '../offline/offline.ts';
import { LockScreen } from '../screens/auth/LockScreen.tsx';
import { usePreferencesQuery } from '../settings/prefs.ts';
import { listenForSwitch, setExpectedUser } from './activeUser.ts';
import { type Me, useMe } from './api.ts';
import { autoLockMs, lockNow, useAutoLock } from './autoLock.ts';
import s from './Gate.module.css';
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
  // Every call of this page is for this user from now on, and a switch in another tab reloads it.
  // (Cleared by the flows that change the user on purpose: sign-in, switch, add; not while `auth.me` reloads.)
  useEffect(() => {
    if (!userId) return;
    setExpectedUser(userId);
    return listenForSwitch();
  }, [userId]);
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

  if (expired || me.isPending) return null;
  // Any other failure of `auth.me` (offline, server error) leaves the app to show its own errors.
  const showApp = ready || opened || (me.isError && !locked);
  return (
    <>
      {ready && me.data?.user.hasLockPin ? <AutoLock /> : null}
      {locked ? <LockScreen user={me.data?.user} /> : null}
      {showApp ? (
        // Keyed by user: a switch to another user mounts the app afresh, with no state of the previous one.
        <div className={s.app} hidden={locked} key={userId}>
          {children}
        </div>
      ) : null}
    </>
  );
}
