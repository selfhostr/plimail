// Sign-out: what the browser's push of the user who leaves must forget (see `leaveBrowserPush`). Apart from
// `queries.ts` so that the first screen does not carry it.
import type { QueryClient } from '@tanstack/react-query';
import { leaveBrowserPush } from './browserPush.ts';
import { resetPushStore } from './pushStore.ts';

/** The endpoint to give `auth.logout`, for the user of the `auth.me` cache. */
export async function leavePush(queryClient: QueryClient): Promise<string | undefined> {
  const userId = queryClient.getQueryData<{ user: { id: string } }>(['auth.me'])?.user.id;
  resetPushStore();
  return userId ? leaveBrowserPush(userId) : undefined;
}
