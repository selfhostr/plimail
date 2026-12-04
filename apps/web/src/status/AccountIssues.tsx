import { route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useAnnounce } from '../a11y/announce.ts';
import { type Account, api, useAccounts } from '../app/api.ts';
import { describeFailure } from '../onboarding/errors.ts';
import { oauthStartHref } from '../settings/accounts/oauthParams.ts';
import { lastSyncLabel } from '../shell/ConnectionBanner.tsx';
import { t } from '../strings.ts';
import { FailureNotice } from './FailureNotice.tsx';
import s from './Status.module.css';

/** Tries the account's connection again and waits for the answer; the account list shows what came of it. */
export function useReconnect(accountId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api.call(route('accounts.reconnect'), { params: { id: accountId }, query: { wait: '1' } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['accounts.list'] }),
  });
}

function AccountIssue({ account }: { account: Account }) {
  const reconnect = useReconnect(account.id);
  const view = describeFailure({
    code: account.sync_error_code,
    raw: account.sync_error ?? '',
    email: account.email_address,
  });
  const failedAgain =
    reconnect.data && 'connection' in reconnect.data && reconnect.data.connection === 'failed';
  useAnnounce(failedAgain ? t.accountIssue.stillFailing : null);
  const last = account.last_sync
    ? lastSyncLabel(new Date(account.last_sync), new Date())
    : t.accountIssue.never;
  return (
    <FailureNotice view={{ ...view, title: `${account.name} : ${view.title}`, hint: `${view.hint} ${last}` }}>
      {failedAgain && <span>{t.accountIssue.stillFailing}</span>}
      {view.action === 'reauth' && account.oauth_provider ? (
        <a className={s.link} href={oauthStartHref(account.oauth_provider, { accountId: account.id })}>
          {t.accountIssue.reauth}
        </a>
      ) : (
        <Link className={s.link} to="/settings/$section" params={{ section: 'accounts' }}>
          {t.accountIssue.settings}
        </Link>
      )}
      <Button isDisabled={reconnect.isPending} onPress={() => reconnect.mutate()}>
        {reconnect.isPending ? t.accountIssue.retrying : t.accountIssue.retry}
      </Button>
    </FailureNotice>
  );
}

/** One notice per enabled account whose connection is in error. It stays until the error clears. */
export function AccountIssues() {
  const accounts = useAccounts().data ?? [];
  const broken = accounts.filter((a) => a.enabled !== false && a.sync_error !== null);
  if (broken.length === 0) return null;
  return (
    <section className={s.issues} aria-label={t.accountIssue.region}>
      {broken.map((a) => (
        <AccountIssue key={a.id} account={a} />
      ))}
    </section>
  );
}
