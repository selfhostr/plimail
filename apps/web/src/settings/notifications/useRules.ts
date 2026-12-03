// Reading and writing the notification rules: the preference keys through `auth.patchPreferences`, the folders
// through the account route of #275. Each write changes the cache at once and goes back if the server refuses.
import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import {
  accountsListRoute,
  getPreferencesRoute,
  type NotifyAccount,
  type NotifyPreferences,
  notificationFoldersRoute,
} from './routes.ts';

/** Under `auth.getPreferences`, so that every preference write refreshes it too. */
export const RULES_KEY = ['auth.getPreferences', 'notify'] as const;
/** Under `accounts.list`, for the same reason. */
export const ACCOUNTS_KEY = ['accounts.list', 'notify'] as const;

export type RulesPatch = Partial<Pick<NotifyPreferences, 'notifyVips' | 'mutedThreads' | 'quietHours'>>;

export function useRules() {
  return useQuery({
    queryKey: RULES_KEY,
    queryFn: ({ signal }) => api.call(getPreferencesRoute, {}, { signal }),
  });
}

export function usePatchRules() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: RulesPatch) => api.call(route('auth.patchPreferences'), { body: patch }),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: RULES_KEY });
      const previous = queryClient.getQueryData(RULES_KEY);
      queryClient.setQueryData(RULES_KEY, (old: NotifyPreferences | undefined) => ({ ...old, ...patch }));
      return { previous };
    },
    onError: (_err, _patch, ctx) => queryClient.setQueryData(RULES_KEY, ctx?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['auth.getPreferences'] }),
  });
}

export function useNotifyAccounts() {
  return useQuery({
    queryKey: ACCOUNTS_KEY,
    queryFn: ({ signal }) => api.call(accountsListRoute, {}, { signal }),
  });
}

export function useSetFolders() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; folders: string[] }) =>
      api.call(notificationFoldersRoute, { params: { id: v.id }, body: { folders: v.folders } }),
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: ACCOUNTS_KEY });
      const previous = queryClient.getQueryData(ACCOUNTS_KEY);
      queryClient.setQueryData(ACCOUNTS_KEY, (old: NotifyAccount[] | undefined) =>
        old?.map((a) => (a.id === v.id ? { ...a, notificationFolders: v.folders } : a)),
      );
      return { previous };
    },
    onError: (_err, _v, ctx) => queryClient.setQueryData(ACCOUNTS_KEY, ctx?.previous),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }),
  });
}
