// The settings of the Promotions folder (specs/api/promotions.md), as the column, the lists and the reading pane need
// them. Its key sits under `mail.unreadCounts`: what refreshes the counts of the column refreshes these too.
import { type CallResult, type RouteById, route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../app/api.ts';

export const PROMOTIONS = 'Promotions';
export const PROMOTIONS_KEY = ['mail.unreadCounts', 'promotions'] as const;

export type PromotionsState = CallResult<RouteById<'promotions.state'>>;
export type PromotionsAccount = PromotionsState['accounts'][number];

export const promotionsQuery = () => ({
  queryKey: PROMOTIONS_KEY,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.call(route('promotions.state'), {}, { signal }),
});

export function usePromotions(enabled = true) {
  return useQuery({ ...promotionsQuery(), enabled, retry: false });
}

/** Whether `folder` is the Promotions folder of the account. */
export function inPromotions(state: PromotionsState | undefined, accountId: string, folder: string): boolean {
  return !!state?.accounts.some((a) => a.accountId === accountId && a.folder === folder);
}

/** The folders the unified « Promotions » view shows. */
export function promotionFolders(
  state: PromotionsState | undefined,
): { accountId: string; folder: string }[] {
  return (state?.accounts ?? []).flatMap((a) =>
    a.mode === 'on' && a.folder ? [{ accountId: a.accountId, folder: a.folder }] : [],
  );
}
