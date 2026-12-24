import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { type ReactNode, Suspense, useState } from 'react';
import { useAccounts, useMe } from '../app/api.ts';
import { AddAccountFlow } from '../app/lazy.ts';
import { putWelcomeAside, welcomeAside } from './welcome.ts';

/**
 * A signed-in user with no mail account sees the add-account flow in the place of the empty inbox, the page the app
 * opens on, until they put it aside. Any other page they asked for (a setting, a restore) is shown as it is. Once the
 * flow has started it stays up until its own last step, even though the account list is no longer empty.
 */
export function FirstRun({ children }: { children: ReactNode }) {
  const accounts = useAccounts();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [running, setRunning] = useState(false);
  const userId = useMe().data?.user.id;
  const inbox = useRouterState({ select: (st) => st.location.pathname.replace(/\/+$/, '') === '/mail' });
  const none = accounts.isSuccess && accounts.data.length === 0;
  // Also when this browser stores nothing: then until the next load.
  const [dismissed, setDismissed] = useState(false);
  if (none && inbox && !running && !dismissed && !welcomeAside(userId)) setRunning(true);
  const leave = () => {
    setRunning(false);
    setDismissed(true);
  };
  if (!running) return children;
  // Its code is a chunk of its own: only a user without an account sees it.
  return (
    <Suspense fallback={null}>
      <AddAccountFlow
        onLeave={leave}
        onDone={() => {
          void queryClient.invalidateQueries({ queryKey: ['mail.unreadCounts'] });
          putWelcomeAside(userId);
          leave();
          void navigate({ to: '/mail' });
        }}
      />
    </Suspense>
  );
}
