import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { useAccounts } from '../app/api.ts';
import { AddAccountFlow } from './AddAccountFlow.tsx';

/**
 * A signed-in user with no mail account sees the add-account flow instead of the app. Once the flow has
 * started it stays up until its own last step, even though the account list is no longer empty.
 */
export function FirstRun({ children }: { children: ReactNode }) {
  const accounts = useAccounts();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [running, setRunning] = useState(false);
  if (accounts.isSuccess && accounts.data.length === 0 && !running) setRunning(true);
  if (!running) return children;
  return (
    <AddAccountFlow
      onDone={() => {
        void queryClient.invalidateQueries({ queryKey: ['mail.unreadCounts'] });
        setRunning(false);
        void navigate({ to: '/mail' });
      }}
    />
  );
}
