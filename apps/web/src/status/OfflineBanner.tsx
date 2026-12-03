import { IconButton, IconClose } from '@plimail/ui';
import { flagQueue, usePendingFlags } from '../offline/offline.ts';
import { ot } from '../offline/strings.ts';
import { t } from '../strings.ts';
import s from './Status.module.css';
import { useOnline } from './useOnline.ts';

/**
 * A thin line at the top of the page while the browser has no network, with the flag changes waiting for it.
 * Back online, the line stays while those changes are sent, and a change the server refused stays until it is
 * closed: a queued action never fails silently.
 */
export function OfflineBanner() {
  const online = useOnline();
  const queued = usePendingFlags();
  const pending = queued.filter((i) => i.state === 'pending').length;
  const failed = queued.filter((i) => i.state === 'failed');
  return (
    <>
      {!online ? (
        <div className={s.offline} role="status">
          <span className={s.dot} aria-hidden="true" />
          <span className={s.offlineTitle}>{t.offline.banner}</span>
          {pending > 0 ? <span className={s.offlineTitle}>· {ot.pending(pending)}</span> : null}
          <span className={s.offlineHint}>{ot.hint}</span>
        </div>
      ) : pending > 0 ? (
        <div className={s.offline} role="status">
          <span className={s.offlineHint}>{ot.sending(pending)}</span>
        </div>
      ) : null}
      {failed.map((f) => (
        <div key={f.key} className={s.offline} role="alert">
          <span className={s.dot} aria-hidden="true" />
          <span className={s.refusal}>{f.error}</span>
          <IconButton
            size="sm"
            aria-label={ot.dismiss}
            icon={<IconClose size="sm" />}
            onPress={() => void flagQueue().dismiss(f.key)}
          />
        </div>
      ))}
    </>
  );
}
