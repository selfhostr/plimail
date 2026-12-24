import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, Suspense, useEffect } from 'react';
import { recheckReload } from '../pwa/register.ts';
import { RestoreScreen } from './lazy.ts';
import { joinTabs, useRestoring } from './restoring.ts';

/** While a backup is restored from this browser: that alone, in the place of the app (restoring.ts). */
export function RestoreGuard({ children }: { children: ReactNode }) {
  const state = useRestoring();
  const queryClient = useQueryClient();
  const held = state !== null;
  useEffect(joinTabs, []);
  useEffect(() => {
    // The calls under way are of the session that ends: their refusals mean nothing.
    if (held) void queryClient.cancelQueries();
    else recheckReload();
  }, [held, queryClient]);
  if (!state) return children;
  return (
    <Suspense fallback={null}>
      <RestoreScreen state={state} />
    </Suspense>
  );
}
