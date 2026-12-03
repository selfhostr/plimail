// Turns a 401 or a 423 from any API call into a page: the sign-in page (then back to where the user was)
// or the lock screen. Mounted once, at the root of the router.
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import type { Me } from '../../app/api.ts';
import { isAuthPath, onAuthEvent } from './session.ts';

export function AuthWatcher() {
  const router = useRouter();
  const queryClient = useQueryClient();
  useEffect(
    () =>
      onAuthEvent((event) => {
        const location = router.state.location;
        if (isAuthPath(location.pathname)) return;
        if (event === 'locked') {
          queryClient.setQueryData<{ user: Me }>(['auth.me'], (old) =>
            old ? { user: { ...old.user, locked: true } } : old,
          );
          // `auth.me` still answers while locked: whether a PIN exists may have changed since it was read.
          void queryClient.invalidateQueries({ queryKey: ['auth.me'] });
          return;
        }
        // Leave first, then forget the session's data: the page behind must not refetch it as a 401 storm.
        void router
          .navigate({ to: '/login', search: { redirect: location.href, notice: 'expired' }, replace: true })
          .then(() => queryClient.clear());
      }),
    [router, queryClient],
  );
  return null;
}
