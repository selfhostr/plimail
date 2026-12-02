import { LockedError, SessionExpiredError } from '@plimail/client';
import { EmptyState } from '@plimail/ui';
import type { ReactNode } from 'react';
import { t } from '../strings.ts';
import { useMe } from './api.ts';
import s from './Gate.module.css';
import { useLiveUpdates } from './live.ts';

/** Shows the app once `auth.me` answers; a dead or locked session gets its own page. */
export function Gate({ children }: { children: ReactNode }) {
  const me = useMe();
  useLiveUpdates(me.isSuccess);
  if (me.error instanceof SessionExpiredError || me.error instanceof LockedError) {
    const locked = me.error instanceof LockedError;
    return (
      <main id="main" className={s.page}>
        <EmptyState
          level={1}
          title={locked ? t.lockedTitle : t.signInTitle}
          description={locked ? t.lockedHint : t.signInHint}
        />
      </main>
    );
  }
  return children;
}
