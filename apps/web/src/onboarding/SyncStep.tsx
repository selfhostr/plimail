import { Button } from '@plimail/ui';
import { useAccounts } from '../app/api.ts';
import { useSyncState } from '../app/sync.ts';
import { a } from '../settings/accounts/strings.ts';
import { useAddressCheck, useVerificationPoll } from '../settings/accounts/VerifyAddress.tsx';
import { useReconnect } from '../status/AccountIssues.tsx';
import { FailureNotice } from '../status/FailureNotice.tsx';
import { t } from '../strings.ts';
import { describeFailure } from './errors.ts';
import s from './Onboarding.module.css';

/** The first sync as the server reports it: the backfill events of `/ws`, then the account's last sync. */
export function SyncStep({
  accountId,
  onOpen,
  onRestart,
}: {
  accountId: string;
  onOpen: () => void;
  onRestart: () => void;
}) {
  const accounts = useAccounts().data;
  const account = accounts?.find((x) => x.id === accountId);
  const check = useAddressCheck(account);
  useVerificationPoll(accounts);
  const sync = useSyncState().accounts[accountId];
  const reconnect = useReconnect(accountId);
  const error = sync?.error ?? null;
  const backfill = sync?.backfill ?? null;
  const done = !error && !backfill && Boolean(sync?.lastSync);
  const percent =
    backfill?.total && backfill.total > 0
      ? Math.min(100, Math.round((backfill.synced / backfill.total) * 100))
      : null;
  const status = error
    ? null
    : done
      ? t.onboarding.syncDone
      : backfill
        ? backfill.total
          ? t.onboarding.syncProgress(backfill.synced, backfill.total)
          : t.onboarding.syncCount(backfill.synced)
        : t.onboarding.syncWaiting;
  return (
    <div className={s.form}>
      {error ? (
        <FailureNotice
          view={describeFailure({
            code: error.code,
            raw: error.message,
            email: account?.email_address ?? '',
          })}
        >
          <Button onPress={onRestart}>{t.onboarding.back}</Button>
          <Button isDisabled={reconnect.isPending} onPress={() => reconnect.mutate()}>
            {t.state.retry}
          </Button>
        </FailureNotice>
      ) : (
        <>
          <div
            className={s.bar}
            role="progressbar"
            aria-label={t.onboarding.syncProgressLabel}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={done ? 100 : (percent ?? undefined)}
            aria-valuetext={status ?? undefined}
          >
            <div
              className={s.fill}
              style={{ width: done ? '100%' : percent === null ? undefined : `${percent}%` }}
              data-indeterminate={!done && percent === null ? '' : undefined}
            />
          </div>
          <p role="status" className={s.progressText}>
            {status}
          </p>
          {check && <p className={s.progressText}>{`${account?.email_address} · ${a.verify[check]}`}</p>}
          {!done && <p className={s.notice}>{t.onboarding.syncBackground}</p>}
        </>
      )}
      <div className={s.actions}>
        <Button variant="primary" onPress={onOpen}>
          {done ? t.onboarding.open : t.onboarding.openNow}
        </Button>
      </div>
    </div>
  );
}
