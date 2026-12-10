import { type SyncView, useSyncState } from '../app/sync.ts';
import { locale } from '../i18n/core.ts';
import { t } from '../strings.ts';
import s from './ConnectionBanner.module.css';
import { dayDiff } from './when.ts';

/** The most recent successful sync of any account, or null when none ever synced. */
export function latestSync(accounts: SyncView['accounts']): Date | null {
  let latest: string | null = null;
  for (const a of Object.values(accounts))
    if (a.lastSync && (!latest || a.lastSync > latest)) latest = a.lastSync;
  return latest ? new Date(latest) : null;
}

export function lastSyncLabel(at: Date, now: Date): string {
  const time = at.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  if (dayDiff(at, now) === 0) return t.lastSyncAt(time);
  return t.lastSyncOn(at.toLocaleDateString(locale(), { day: 'numeric', month: 'short' }), time);
}

/** A thin line at the top of the page once the live connection has been down for 5 s. */
export function ConnectionBanner() {
  const { reconnecting, accounts } = useSyncState();
  if (!reconnecting) return null;
  const last = latestSync(accounts);
  return (
    <div className={s.banner} role="status">
      <span className={s.dot} aria-hidden="true" />
      <span className={s.text}>{t.reconnecting}</span>
      {last && <span className={s.last}>{lastSyncLabel(last, new Date())}</span>}
    </div>
  );
}
