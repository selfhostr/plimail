// Turns a 401 or a 423 from any API call into a page: the sign-in page (then back to where the user was)
// or the lock screen. Mounted once, at the root of the router, with the questions a sign-out may ask.
import { route } from '@plimail/client';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Suspense, useEffect } from 'react';
import { api, type Me } from '../../app/api.ts';
import { LeaveDialog } from '../../app/lazy.ts';
import { answer, leave, useLeaveAsk } from '../../app/leave.ts';
import { TRY_MS } from '../../app/unfinished.ts';
import { type AuthEvent, isAuthPath, onAuthEvent, sessionIsOver } from './session.ts';

type Nav = {
  state: { location: { pathname: string; href: string } };
  navigate(options: object): Promise<unknown>;
};
type Cache = Pick<QueryClient, 'setQueryData' | 'invalidateQueries' | 'clear'>;

/**
 * The listener of one mount. Several calls of the first screen leave together (`earlyStart.ts`), so a dead session
 * or a lock reports once per call: only the first one acts, and the sign-in page is navigated to once. Leaving erases
 * what this browser keeps, so a 401 is checked first: only `auth.me` can say that the session is over.
 */
export function authHandler(router: Nav, queryClient: Cache): (event: AuthEvent) => void {
  let checking = false;
  return (event) => {
    const location = router.state.location;
    if (isAuthPath(location.pathname)) return;
    if (event === 'locked') {
      let already = false;
      queryClient.setQueryData<{ user: Me }>(['auth.me'], (old) => {
        already = old?.user.locked === true;
        return old ? { user: { ...old.user, locked: true } } : old;
      });
      if (already) return;
      // `auth.me` still answers while locked: whether a PIN exists may have changed since it was read.
      void queryClient.invalidateQueries({ queryKey: ['auth.me'] });
      return;
    }
    if (checking) return;
    checking = true;
    void api
      .call(route('auth.me'), {}, { signal: AbortSignal.timeout(TRY_MS) })
      .catch((err: unknown) =>
        sessionIsOver(err)
          ? leave(router, queryClient, {
              redirect: router.state.location.href,
              notice: 'expired',
              unsaved: 'keep',
            })
          : undefined,
      )
      .finally(() => {
        checking = false;
      });
  };
}

export function AuthWatcher() {
  const router = useRouter();
  const queryClient = useQueryClient();
  useEffect(() => onAuthEvent(authHandler(router as unknown as Nav, queryClient)), [router, queryClient]);
  const asking = useLeaveAsk();
  return asking ? (
    <Suspense fallback={null}>
      <LeaveDialog onAnswer={answer} />
    </Suspense>
  ) : null;
}
