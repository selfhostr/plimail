import { t } from '../strings.ts';
import s from './Status.module.css';
import { useOnline } from './useOnline.ts';

/**
 * A thin line at the top of the page while the browser has no network. TanStack Query pauses its fetches and
 * mutations then and runs them when the network is back, so nothing is lost and nothing needs a click.
 */
export function OfflineBanner() {
  if (useOnline()) return null;
  return (
    <div className={s.offline} role="status">
      <span className={s.dot} aria-hidden="true" />
      <span className={s.offlineTitle}>{t.offline.banner}</span>
      <span className={s.offlineHint}>{t.offline.hint}</span>
    </div>
  );
}
