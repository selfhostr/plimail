import { route } from '@plimail/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import { api, type Me, meQuery, preferencesQuery } from '../../app/api.ts';
import {
  allSaved,
  askLeave,
  forgetUser,
  isLeaving,
  leave,
  page,
  setSigningOut,
  shownUser,
  sweepAtTheEnd,
} from '../../app/leave.ts';
import { noteHow } from '../../app/storedKeys.ts';
import { TRY_MS, unfinishedLock, unfinishedSignOut } from '../../app/unfinished.ts';
import { lastUser } from '../../offline/offline.ts';
import { rememberTheme, toTheme } from '../../theme.ts';
import { type Notice, safeRedirect, sessionIsOver } from './session.ts';

export function useRegistrationStatus() {
  return useQuery({
    queryKey: ['auth.registrationStatus'],
    queryFn: ({ signal }) => api.call(route('auth.registrationStatus'), {}, { signal }),
  });
}

export function usePasskeyStatus() {
  return useQuery({
    queryKey: ['passkeys.status'],
    queryFn: ({ signal }) => api.call(route('passkeys.status'), {}, { signal }),
  });
}

export function useInvite(token: string | undefined) {
  return useQuery({
    queryKey: ['auth.validateInvite', token],
    queryFn: ({ signal }) =>
      api.call(route('auth.validateInvite'), { params: { token: token ?? '' } }, { signal }),
    enabled: !!token,
    retry: false,
  });
}

/** The longest a slow server may hold the app back for the sake of its colours. */
const THEME_WAIT_MS = 2_000;

/**
 * After any completed sign-in: drop everything cached for the previous session, then open the page the user came from.
 * The preferences are read first (the app needs them anyway): it opens in this user's theme, not in the one of whoever
 * was here before, or in the default one and then theirs. When this page or this browser still holds someone, who
 * signed in is asked too: someone else's things go, and a page that showed them is loaded again.
 */
export function useFinishSignIn() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return async (redirect?: string) => {
    unfinishedLock.clear();
    queryClient.clear();
    const [remembered, shown] = [lastUser(), shownUser()];
    const prefs = queryClient
      .fetchQuery({ ...preferencesQuery(), retry: false })
      .then((p) => rememberTheme(toTheme(p.theme)))
      .catch(() => undefined);
    const me =
      remembered || shown
        ? await queryClient.fetchQuery({ ...meQuery(), retry: false }).then(
            (r) => r.user.id,
            () => null,
          )
        : null;
    if (me && remembered && me !== remembered) await forgetUser(remembered, 'drop');
    await Promise.race([prefs, new Promise((resolve) => setTimeout(resolve, THEME_WAIT_MS))]);
    const next = safeRedirect(redirect);
    if (shown && shown !== me) page.open(next);
    else await router.navigate({ href: next, replace: true });
  };
}

/** `/login` opened in a browser that still remembers a user whose session is dead: their things go here too. */
export function useDeadSession() {
  useEffect(() => {
    const user = lastUser();
    if (!user || isLeaving()) return;
    api.call(route('auth.me'), {}).catch((err: unknown) => {
      if (sessionIsOver(err) && lastUser() === user) void forgetUser(user, 'keep');
    });
  }, []);
}

let signingOut = false;

/**
 * Ends the session on the server, forgets the user in this browser and goes to the sign-in page. A text the server
 * does not have is asked about first.
 */
export function useSignOut() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const run = async (notice: Notice) => {
    const user = queryClient.getQueryData<{ user: Me }>(['auth.me'])?.user.id ?? lastUser();
    if (!(await allSaved(user)) && !(await askLeave())) return;
    setSigningOut(true);
    // Before the server closes the other tabs' connections: they leave the same way.
    noteHow('drop');
    let endSessionUrl: string | null = null;
    // The browser's push of this user stops with the sign-in (loaded here only: not part of the first screen).
    const pushEndpoint = await import('../../settings/notifications/leavePush.ts')
      .then((m) => m.leavePush(queryClient))
      .catch(() => undefined);
    const ctl = new AbortController();
    const limit = setTimeout(() => ctl.abort(), TRY_MS);
    try {
      ({ endSessionUrl } = await api.call(
        route('auth.logout'),
        { body: pushEndpoint ? { pushEndpoint } : {} },
        { signal: ctl.signal },
      ));
    } catch (err) {
      // 401: the session was already gone. Anything else leaves it open on the server: the browser shows nothing but
      // that, and ends it as soon as the server answers (app/SignOutGuard.tsx).
      if (!sessionIsOver(err)) {
        unfinishedSignOut.set(JSON.stringify({ notice, pushEndpoint }));
      }
    } finally {
      clearTimeout(limit);
    }
    if (unfinishedSignOut.get() !== null) {
      // This page stays, to send the sign-out again: a load without a network could lose it. It shows nothing of the
      // user, the browser forgets them now, and the guard loads it again at the end.
      unfinishedLock.clear();
      queryClient.clear();
      await forgetUser(user, 'drop');
      sweepAtTheEnd(user, 'drop');
      return;
    }
    await leave(router, queryClient, {
      notice,
      unsaved: 'drop',
      next: endSessionUrl && /^https:\/\//.test(endSessionUrl) ? endSessionUrl : undefined,
    });
  };
  return async (notice: Notice = 'signedOut') => {
    if (signingOut) return;
    signingOut = true;
    try {
      await run(notice);
    } finally {
      signingOut = false;
    }
  };
}
