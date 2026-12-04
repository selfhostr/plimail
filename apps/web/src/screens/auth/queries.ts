import { route } from '@plimail/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { setExpectedUser } from '../../app/activeUser.ts';
import { api } from '../../app/api.ts';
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
 * After any completed sign-in: drop everything cached for the previous session (another user may have
 * been signed in on this browser), then open the page the user came from.
 */
export function useFinishSignIn() {
  const queryClient = useQueryClient();
  const router = useRouter();
  return async (redirect?: string) => {
    // The user the page shows changes: the next `auth.me` says who (multi-session, activeUser.ts).
    setExpectedUser(null);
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
    try {
      ({ endSessionUrl } = await api.call(route('auth.logout'), { body: {} }));
    } catch {
      // The session ends on the server or it is already gone: the sign-in page is right either way.
    }
    queryClient.clear();
    forgetUnlockedKeys();
    if (endSessionUrl && /^https:\/\//.test(endSessionUrl)) {
      window.location.assign(endSessionUrl);
      return;
    }
    await router.navigate({ to: '/login', search: { notice }, replace: true });
  };
}
