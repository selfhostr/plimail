import { Skeleton } from '@plimail/ui';
import { useAccounts } from '../app/api.ts';
import { t } from '../strings.ts';
import s from './Fields.module.css';
import type { Variant } from './GeneralFields.tsx';

/** The mail accounts, read-only. Adding, editing and removing them comes with the Comptes screen. */
export function AccountsList({ variant }: { variant: Variant }) {
  const accounts = useAccounts();
  if (accounts.isPending) return <Skeleton height={48} />;
  if (accounts.isError) return <p className={s.error}>{t.settingsPage.accountsError}</p>;
  if (accounts.data.length === 0) return <p className={s.hint}>{t.settingsPage.accountsEmpty}</p>;
  return (
    <ul
      className={variant === 'page' ? s.page : s.panel}
      style={{ margin: 0, padding: 0, listStyle: 'none' }}
    >
      {accounts.data.map((a) => (
        <li key={a.id} className={s.row}>
          <span className={s.lbl}>
            {a.name}
            <span className={s.hint}>
              {a.email_address}
              {a.sync_error ? ` · ${t.settingsPage.accountSyncError}` : ''}
            </span>
          </span>
          <span className={s.hint}>{a.enabled ? a.protocol.toUpperCase() : t.settingsPage.accountOff}</span>
        </li>
      ))}
    </ul>
  );
}
