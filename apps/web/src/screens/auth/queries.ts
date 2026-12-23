import { route } from '@plimail/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { api } from '../../app/api.ts';
import { forgetOffline } from '../../offline/offline.ts';
import { forgetUnlockedKeys } from '../../pgp/session.ts';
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

/**
 * After any completed sign-in: drop everything cached for the previous session, then open the page the user came from.
 */
export function useFinishSignIn() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return async (redirect?: string) => {
    queryClient.clear();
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
    try {
      ({ endSessionUrl } = await api.call(route('auth.logout'), {
        body: pushEndpoint ? { pushEndpoint } : {},
      }));
    } catch {
      // The session ends on the server or it is already gone: the sign-in page is right either way.
    }
    queryClient.clear();
    forgetUnlockedKeys();
    // Stored mail, the flag queue, the last user and the saved pictures: a signed-out browser keeps none of it.
    await forgetOffline();
    if (endSessionUrl && /^https:\/\//.test(endSessionUrl)) {
      window.location.assign(endSessionUrl);
      return;
    }
    await router.navigate({ to: '/login', search: { notice }, replace: true });
  };
}
