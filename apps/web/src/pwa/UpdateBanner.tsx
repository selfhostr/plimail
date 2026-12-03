import { applyUpdate, useUpdateAvailable } from './register.ts';
import { p } from './strings.ts';
import s from './UpdateBanner.module.css';

/** A thin line at the top of the page when a new version of the app is ready. */
export function UpdateBanner() {
  const available = useUpdateAvailable();
  if (!available) return null;
  return (
    <div className={s.banner} role="status">
      <span className={s.dot} aria-hidden="true" />
      <span className={s.text}>{p.updateReady}</span>
      <button type="button" className={s.action} onClick={applyUpdate}>
        {p.reload}
      </button>
    </div>
  );
}
