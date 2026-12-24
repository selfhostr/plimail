import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../app/api.ts';

export const recoveryEmailKey = ['auth.getRecoveryEmail'] as const;

/** The active recovery address and the one waiting for its link (`pendingEmail` is absent from an older server). */
export function useRecoveryEmail(enabled = true) {
  return useQuery({
    queryKey: recoveryEmailKey,
    queryFn: ({ signal }) => api.call(route('auth.getRecoveryEmail'), {}, { signal }),
    select: (data) => ({
      email: data.email,
      pendingEmail: data.pendingEmail ?? null,
      // An older server does not say: it may send.
      canSend: data.canSend !== false,
    }),
    staleTime: 5 * 60_000,
    enabled,
  });
}
