import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type Account, api } from '../app/api.ts';
import { withOrder } from './order.ts';

const KEY = ['accounts.list'] as const;

/** Saves the order of the accounts: the left column changes at once, and goes back if the server refuses. */
export function useReorderAccounts(onError: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[]) => api.call(route('accounts.reorder'), { body: { ids } }),
    onMutate: async (ids) => {
      await qc.cancelQueries({ queryKey: KEY });
      const previous = qc.getQueryData<Account[]>(KEY);
      qc.setQueryData<Account[]>(KEY, (old) => (old ? withOrder(old, ids) : old));
      return { previous };
    },
    onError: (_e, _ids, ctx) => {
      qc.setQueryData(KEY, ctx?.previous);
      onError();
    },
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}
