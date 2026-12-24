// Turns a 401 or a 423 from any API call into a page: the sign-in page (then back to where the user was)
// or the lock screen. Mounted once, at the root of the router, with the questions a sign-out may ask.
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Suspense, useEffect } from 'react';
import type { Me } from '../../app/api.ts';
import { LeaveDialog } from '../../app/lazy.ts';
import { answer, leave, useLeaveAsk } from '../../app/leave.ts';
import { type AuthEvent, isAuthPath, onAuthEvent } from './session.ts';

type Nav = {
  state: { location: { pathname: string; href: string } };
  navigate(options: object): Promise<unknown>;
};
type Cache = Pick<QueryClient, 'setQueryData' | 'invalidateQueries' | 'clear'>;

/**
 * The listener of one mount. Several calls of the first screen leave together (`earlyStart.ts`), so a dead session
 * or a lock reports once per call: only the first one acts (`leave`), and the sign-in page is navigated to once.
 */
export function authHandler(router: Nav, queryClient: Cache): (event: AuthEvent) => void {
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
    void leave(router, queryClient, { redirect: location.href, notice: 'expired', unsaved: 'keep' });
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
