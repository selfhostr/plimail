// A sign-out that did not reach the server: the session is still open there, and its cookie, which the page cannot
// remove, still in this browser. Until the server has ended it nothing else shows, sign-in page included.
import { route, SessionExpiredError } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { type ReactNode, Suspense, useCallback, useEffect, useState } from 'react';
import { NOTICES, type Notice } from '../screens/auth/session.ts';
import { api } from './api.ts';
import { SignOutWaiting } from './lazy.ts';
import { unfinishedSignOut, useMark, useRetry } from './unfinished.ts';

function read(value: string | null): { notice: Notice; pushEndpoint?: string } {
  try {
    const v = JSON.parse(value ?? '') as { notice?: Notice; pushEndpoint?: unknown };
    return {
      notice: v.notice && NOTICES.includes(v.notice) ? v.notice : 'signedOut',
      ...(typeof v.pushEndpoint === 'string' ? { pushEndpoint: v.pushEndpoint } : {}),
    };
  } catch {
    return { notice: 'signedOut' };
  }
}

export function SignOutGuard({ children }: { children: ReactNode }) {
  const mark = useMark(unfinishedSignOut);
  const waiting = mark !== null;
  const queryClient = useQueryClient();
  const router = useRouter();
  // Held until the sign-in page is there, also in a tab where another one finished the sign-out.
  const [held, setHeld] = useState<Notice | null>(null);
  useEffect(() => {
    if (mark !== null) setHeld(read(mark).notice);
  }, [mark]);
  useEffect(() => {
    if (waiting || held === null) return;
    queryClient.clear();
    void router
      .navigate({ to: '/login', search: { notice: held }, replace: true })
      .finally(() => setHeld(null));
  }, [waiting, held, queryClient, router]);

  const attempt = useCallback(async (signal: AbortSignal) => {
    const { pushEndpoint } = read(unfinishedSignOut.get());
    let endSessionUrl: string | null = null;
    try {
      ({ endSessionUrl } = await api.call(
        route('auth.logout'),
        { body: pushEndpoint ? { pushEndpoint } : {} },
        { signal },
      ));
    } catch (err) {
      // 401: there is no session left to end.
      if (!(err instanceof SessionExpiredError)) throw err;
    }
    unfinishedSignOut.clear();
    if (endSessionUrl && /^https:\/\//.test(endSessionUrl)) window.location.assign(endSessionUrl);
  }, []);
  useRetry(waiting, attempt);

  if (!waiting && held === null) return children;
  return (
    <Suspense fallback={null}>
      <SignOutWaiting />
    </Suspense>
  );
}
