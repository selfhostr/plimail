// The loading and error states every screen shares: grey rows instead of a spinner, a sentence that says
// what happened, and a Réessayer button.
import { Button, Skeleton } from '@plimail/ui';
import { t } from '../strings.ts';
import s from './Status.module.css';
import { useOnline } from './useOnline.ts';

/** A failed load: what failed, and the button that tries again. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const online = useOnline();
  return (
    <div role="alert" className={s.loadError}>
      <span>{online ? message : t.state.offlineFailed}</span>
      <Button onPress={onRetry}>{t.state.retry}</Button>
    </div>
  );
}

const rowKeys = ['a', 'b', 'c', 'd', 'e', 'f'] as const;

/** Rows standing in for a list that loads. Offline, a fetch only waits: say so instead of pulsing forever. */
export function SkeletonRows({ count = 4 }: { count?: number }) {
  const online = useOnline();
  if (!online) {
    return (
      <p role="status" className={s.note}>
        {t.state.offlineFailed}
      </p>
    );
  }
  return (
    <div role="status" aria-label={t.state.loading} className={s.rows}>
      {rowKeys.slice(0, count).map((key, i) => (
        <div key={key} className={s.row}>
          <Skeleton width={32} height={32} />
          <div className={s.lines}>
            <Skeleton width={i % 2 ? 140 : 180} />
            <Skeleton width={i % 2 ? 220 : 260} />
          </div>
        </div>
      ))}
    </div>
  );
}
