import { LockedError, SessionExpiredError } from '@plimail/client';
import { useRouter } from '@tanstack/react-router';
import { type ReactNode, useEffect, useState } from 'react';
import { LockScreen } from '../screens/auth/LockScreen.tsx';
import { useMe } from './api.ts';
import s from './Gate.module.css';
import { useLiveUpdates } from './live.ts';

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
  useLiveUpdates(ready);
  const expired = me.error instanceof SessionExpiredError;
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
      {locked ? <LockScreen user={me.data?.user} /> : null}
      {showApp ? (
        <div className={s.app} hidden={locked}>
          {children}
        </div>
      ) : null}
    </>
  );
}
