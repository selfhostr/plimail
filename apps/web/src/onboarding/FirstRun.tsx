import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, Suspense, useState } from 'react';
import { useAccounts } from '../app/api.ts';
import { AddAccountFlow } from '../app/lazy.ts';

/**
 * A signed-in user with no mail account sees the add-account flow instead of the app. Once the flow has
 * started it stays up until its own last step, even though the account list is no longer empty.
 */
export function FirstRun({ children }: { children: ReactNode }) {
  const accounts = useAccounts();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [running, setRunning] = useState(false);
  // Skipping the flow with no account leaves the user in the app: it is not asked again until the next visit.
  const [dismissed, setDismissed] = useState(false);
  if (accounts.isSuccess && accounts.data.length === 0 && !running && !dismissed) setRunning(true);
  if (!running) return children;
  // Its code is a chunk of its own: only a user without an account sees it.
  return (
    <Suspense fallback={null}>
      <AddAccountFlow
        onLeave={() => {
          setRunning(false);
          setDismissed(true);
        }}
        onDone={() => {
          void queryClient.invalidateQueries({ queryKey: ['mail.unreadCounts'] });
          setRunning(false);
          setDismissed(true);
          void navigate({ to: '/mail' });
        }}
      />
    </Suspense>
  );
}
