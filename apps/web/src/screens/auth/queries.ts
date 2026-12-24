import { route, SessionExpiredError } from '@plimail/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { api, preferencesQuery } from '../../app/api.ts';
import { TRY_MS, unfinishedLock, unfinishedSignOut } from '../../app/unfinished.ts';
import { forgetOffline } from '../../offline/offline.ts';
import { forgetUnlockedKeys } from '../../pgp/session.ts';
import { rememberTheme, toTheme } from '../../theme.ts';
import { type Notice, safeRedirect } from './session.ts';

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
 * was here before, or in the default one and then theirs.
 */
export function useFinishSignIn() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return async (redirect?: string) => {
    unfinishedLock.clear();
    queryClient.clear();
    const prefs = queryClient
      .fetchQuery({ ...preferencesQuery(), retry: false })
      .then((p) => rememberTheme(toTheme(p.theme)))
      .catch(() => undefined);
    await Promise.race([prefs, new Promise((resolve) => setTimeout(resolve, THEME_WAIT_MS))]);
    await router.navigate({ href: safeRedirect(redirect), replace: true });
  };
}

/** Ends the session on the server and goes to the sign-in page. */
export function useSignOut() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return async (notice: Notice = 'signedOut') => {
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
      if (!(err instanceof SessionExpiredError)) {
        unfinishedSignOut.set(JSON.stringify({ notice, pushEndpoint }));
      }
    } finally {
      clearTimeout(limit);
    }
    unfinishedLock.clear();
    queryClient.clear();
    forgetUnlockedKeys();
    // Stored mail, the flag queue, the last user and the saved pictures: a signed-out browser keeps none of it.
    await forgetOffline();
    if (unfinishedSignOut.get() !== null) return;
    if (endSessionUrl && /^https:\/\//.test(endSessionUrl)) {
      window.location.assign(endSessionUrl);
      return;
    }
    await router.navigate({ to: '/login', search: { notice }, replace: true });
  };
}
