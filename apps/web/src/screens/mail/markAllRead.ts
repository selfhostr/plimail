// « Tout marquer comme lu »: the whole folder, not only the rows loaded in the list. One call per account for the
// unified inbox (`mail.markAllRead` takes an account and a folder).

import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, useAccounts } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { PROMOTIONS, PROMOTIONS_KEY, type PromotionsState, promotionFolders } from '../promotions/state.ts';
import { notify } from './Notices.tsx';
import type { Scope } from './queries.ts';

export function useMarkAllRead(scope: Scope) {
  const qc = useQueryClient();
  const accounts = useAccounts();
  return useMutation({
    mutationFn: async () => {
      const targets = scope.accountId
        ? [{ accountId: scope.accountId, folder: scope.folder }]
        : scope.folder === PROMOTIONS
          ? promotionFolders(qc.getQueryData<PromotionsState>(PROMOTIONS_KEY))
          : (accounts.data ?? []).map((a) => ({ accountId: a.id, folder: 'INBOX' }));
      const results = await Promise.allSettled(
        targets.map((body) => api.call(route('mail.markAllRead'), { body })),
      );
      if (results.some((r) => r.status === 'rejected')) throw new Error('mark all read failed');
    },
    onSuccess: () => notify(t.sort.markAllDone, 'info'),
    onError: () => notify(t.sort.markAllFailed),
    onSettled: () =>
      qc.invalidateQueries({
        predicate: (q) => typeof q.queryKey[0] === 'string' && q.queryKey[0].startsWith('mail.'),
      }),
  });
}
