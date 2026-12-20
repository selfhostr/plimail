import { EmptyState, IconMail, Skeleton } from '@plimail/ui';
import { t } from '../../strings.ts';
import s from './ReadingPaneShell.module.css';

export const paneClass = s.pane;
export const emptyClass = s.empty;

/**
 * The reading pane while its code (a chunk of its own, `ReadingPane.tsx`) is on its way: the empty state when no
 * mail is open, the loading skeleton when one is. The pane replaces it in place, so the list does not move.
 */
export function ReadingPaneFallback({ open }: { open: boolean }) {
  return (
    <section className={s.pane} aria-label={t.messages.reading}>
      {open ? (
        <div role="status" aria-label={t.loading} className={s.loading}>
          <Skeleton width="60%" height={24} />
          <Skeleton width="40%" />
          <Skeleton width="90%" />
        </div>
      ) : (
        <div className={s.empty}>
          <EmptyState
            level={2}
            icon={<IconMail />}
            title={t.messages.noSelection}
            description={t.messages.noSelectionHint}
          />
        </div>
      )}
    </section>
  );
}
