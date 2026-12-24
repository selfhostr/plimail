import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useAnnounce } from '../../a11y/announce.ts';
import { plainMessage } from '../../app/plain/plain.ts';
import { pushedStale } from '../../app/push.ts';
import { type AccountSync, useSyncState } from '../../app/sync.ts';
import { ts } from '../../syncstatus/strings.ts';
import {
  Check,
  ConfirmDialog,
  Empty,
  ErrorText,
  Group,
  List,
  Loading,
  Row,
  RowMenu,
  Status,
  Swatch,
  TextButton,
} from '../kit/Kit.tsx';
import { ago } from '../kit/strings.ts';
import { useSieveStatus } from '../rules/sieveApi.tsx';
import { AccountDialog } from './AccountDialog.tsx';
import s from './Accounts.module.css';
import { codeText } from './errors.ts';
import { MicrosoftCodeDialog } from './MicrosoftSignIn.tsx';
import { takeSignIn } from './oauthParams.ts';
import { type MailAccount, useAccountsScope } from './scope.ts';
import { a } from './strings.ts';
import { syncLines } from './syncStatus.ts';
import {
  useAddressCheck,
  useSendCode,
  useVerificationPoll,
  VerifyAddressDialog,
  verifyError,
} from './VerifyAddress.tsx';

/** It has synced, or said why it does not. */
const settled = (acc: MailAccount) =>
  !!(acc.sync_status?.last_success_at || acc.sync_status?.last_error_reason || acc.sync_error_code);

function StateOf({
  account,
  sync,
  own,
}: {
  account: MailAccount;
  sync: AccountSync | undefined;
  own: boolean;
}) {
  if (account.enabled === false)
    return (
      <Status tone="muted" text={!own}>
        {a.mail.disabled}
      </Status>
    );
  if (sync?.error || account.sync_status?.last_error_reason || (!own && account.sync_error_code))
    return <Status tone="bad">{a.mail.syncError}</Status>;
  if (sync?.backfill)
    return <Status tone="busy">{a.mail.backfill(sync.backfill.synced, sync.backfill.total)}</Status>;
  const when = ago(account.sync_status?.last_success_at ?? sync?.lastSync);
  return when ? (
    <Status tone="ok" text={!own}>
      {a.mail.synced(when)}
    </Status>
  ) : (
    <Status tone="muted" text={!own}>
      {a.mail.neverSynced}
    </Status>
  );
}

/** Whether the address is proven: nothing for one that was already, else what the server is doing about it. */
function AddressLine({ account }: { account: MailAccount }) {
  const { words } = useAccountsScope();
  const check = useAddressCheck(account);
  if (check) return <span className={s.noteLine}>{a.verify[check]}</span>;
  if (account.verified !== false) return null;
  return (
    <span className={s.warnLine}>
      {(account.verification === 'code' && words?.codeSent) || a.mail.unverified}
    </span>
  );
}

/** `span`: how many groups beside it it is as high as. */
export function MailAccounts({ span }: { span?: number }) {
  const qc = useQueryClient();
  const scope = useAccountsScope();
  const { own, words, poll } = scope;
  const accounts = useQuery({
    queryKey: scope.mail.key,
    queryFn: ({ signal }) => scope.mail.list(signal),
    ...(own && { staleTime: pushedStale }),
    refetchInterval: (q) =>
      poll
        ? q.state.data?.some((x) => x.verification || (x.enabled !== false && !settled(x)))
          ? poll.connecting
          : poll.idle
        : false,
  });
  // What the live connection says is about the signed-in person's accounts.
  const sync: Partial<Record<string, AccountSync>> = useSyncState().accounts;
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<MailAccount | 'new' | null>(null);
  const [removing, setRemoving] = useState<MailAccount | null>(null);
  const [stopFilters, setStopFilters] = useState(true);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  /** The account a « Reconnecter » link sent here to be signed in again with a code. */
  const [againId, setAgainId] = useState(() => (own ? takeSignIn() : null));
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  // An error is an alert where it shows; the rest is read out by the page's live region.
  useAnnounce(notice && !notice.error ? notice.text : null);
  const verifying = accounts.data?.find((x) => x.id === verifyingId);
  const again = accounts.data?.find((x) => x.id === againId);
  useVerificationPoll(accounts.data);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: scope.dav.mailKey });
    return qc.invalidateQueries({ queryKey: scope.mail.key });
  };
  const failed = (err: unknown) => setNotice({ text: scope.why?.(err) ?? a.mail.actionError, error: true });

  const toggle = useMutation({
    mutationFn: (acc: MailAccount) => scope.mail.update(acc.id, { enabled: acc.enabled === false }),
    onSuccess: refresh,
    onError: failed,
  });
  const reconnect = useMutation({
    mutationFn: async (acc: MailAccount) => {
      setNotice({ text: a.mail.reconnecting(acc.name), error: false });
      return { acc, r: await scope.mail.reconnect(acc.id) };
    },
    onSuccess: ({ acc, r }) => {
      void refresh();
      if (!r.connection || r.connection === 'connecting')
        setNotice({ text: a.mail.reconnectBusy(acc.name), error: false });
      else if (r.connection === 'connected') setNotice({ text: a.mail.reconnected(acc.name), error: false });
      else setNotice({ text: a.mail.reconnectFailed(acc.name, codeText(r.code)), error: true });
    },
    onError: failed,
  });
  const sendCode = useSendCode();
  const verify = (acc: MailAccount) => {
    setNotice(null);
    sendCode.mutate(acc, {
      onSuccess: () => {
        // The server cannot read this mailbox itself (disabled, or read-only): the code is typed at once.
        const now = qc.getQueryData<MailAccount[]>(scope.mail.key)?.find((x) => x.id === acc.id);
        if (scope.mail.confirm && now?.verification === 'code') setVerifyingId(acc.id);
      },
      onError: (err) => setNotice({ text: scope.why?.(err) ?? verifyError(err), error: true }),
    });
  };
  // What Plimail runs on the mail server would outlive the account: offered, unless the server says there is nothing.
  // Someone else's server is not asked about: it is offered for each account that can have some.
  const mayRun = removing?.protocol === 'imap' && !removing.oauth_provider;
  const onServer = useSieveStatus(own && mayRun ? removing.id : '');
  const filtersRun =
    onServer.data?.supported === true &&
    onServer.data.plimail.exists &&
    onServer.data.placement !== 'inactive';
  const offersStop = mayRun && (!onServer.data || filtersRun);
  const remove = useMutation({
    mutationFn: (acc: MailAccount) => scope.mail.remove(acc.id, offersStop && stopFilters),
    onSuccess: ({ serverFilters }, acc) => {
      setRemoving(null);
      if (serverFilters === 'failed' || (serverFilters === 'unknown' && filtersRun))
        setNotice({ text: a.mail.filtersLeft(acc.name), error: true });
      void refresh();
    },
  });

  return (
    <Group
      at="accounts"
      {...(span && { span })}
      title={a.mail.title}
      action={<TextButton onPress={() => setDialog('new')}>{a.mail.add}</TextButton>}
    >
      {accounts.isPending && <Loading />}
      {accounts.isError && <ErrorText>{a.mail.loadError}</ErrorText>}
      {accounts.data?.length === 0 && <Empty>{words?.mailEmpty ?? a.mail.empty}</Empty>}
      {notice &&
        (notice.error ? <ErrorText>{notice.text}</ErrorText> : <p className={s.hintBox}>{notice.text}</p>)}
      {accounts.data && accounts.data.length > 0 && (
        <List label={a.mail.list}>
          {accounts.data.map((acc) => {
            const state = own ? sync[acc.id] : undefined;
            const lines = acc.enabled === false ? null : syncLines(acc.sync_status);
            const server = acc.oauth_provider
              ? a.mail.oauth(acc.oauth_provider)
              : `${acc.protocol.toUpperCase()} ${acc.imap_host ?? ''}`.trim();
            return (
              <li key={acc.id}>
                <Row
                  lead={<Swatch color={acc.color} />}
                  label={acc.name}
                  hint={
                    <>
                      {/* The server is for whoever looks after it: its owner finds it under « Modifier ». */}
                      {own ? acc.email_address : `${acc.email_address} · ${server}`}
                      {acc.protocol === 'jmap' && <span className={s.noteLine}>{a.mail.readOnlyHint}</span>}
                      <AddressLine account={acc} />
                      {lines && (
                        <>
                          <span className={s.errLine}>{lines.error}</span>
                          <span className={s.noteLine}>{lines.success}</span>
                        </>
                      )}
                      {!own && !lines && acc.sync_error_code && acc.enabled !== false && (
                        <span className={s.errLine}>{codeText(acc.sync_error_code)}</span>
                      )}
                      {!lines && state?.error && acc.enabled !== false && (
                        <span className={s.errLine}>
                          {`${plainMessage(state.error.message) ?? ''} ${codeText(state.error.code)}`.trim()}
                        </span>
                      )}
                    </>
                  }
                >
                  {acc.protocol === 'jmap' && (
                    <span className={s.readOnly} title={a.mail.readOnlyHint}>
                      {a.mail.readOnly}
                    </span>
                  )}
                  {scope.mail.confirm && acc.verified === false && acc.verification === 'code' && (
                    <TextButton onPress={() => setVerifyingId(acc.id)}>{a.verify.enter}</TextButton>
                  )}
                  <StateOf account={acc} sync={state} own={own} />
                  <RowMenu
                    label={a.mail.more(acc.name)}
                    actions={[
                      { id: 'edit', label: a.mail.actions.edit, onAction: () => setDialog(acc) },
                      ...(acc.verified === false &&
                      (!acc.verification || (!own && acc.verification === 'code'))
                        ? [
                            {
                              id: 'verify',
                              label: a.mail.actions.verify,
                              disabled: sendCode.isPending,
                              onAction: () => verify(acc),
                            },
                          ]
                        : []),
                      ...(own
                        ? [
                            {
                              id: 'status',
                              label: ts.nav,
                              onAction: () => void navigate({ to: '/status', search: { account: acc.id } }),
                            },
                          ]
                        : []),
                      {
                        id: 'reconnect',
                        label: a.mail.actions.reconnect,
                        disabled: acc.enabled === false,
                        onAction: () => reconnect.mutate(acc),
                      },
                      {
                        id: 'toggle',
                        label: acc.enabled === false ? a.mail.actions.enable : a.mail.actions.disable,
                        onAction: () => toggle.mutate(acc),
                      },
                      {
                        id: 'remove',
                        label: a.mail.actions.remove,
                        danger: true,
                        onAction: () => {
                          setStopFilters(true);
                          setRemoving(acc);
                        },
                      },
                    ]}
                  />
                </Row>
              </li>
            );
          })}
        </List>
      )}
      {dialog && (
        <AccountDialog
          key={dialog === 'new' ? 'new' : dialog.id}
          account={dialog === 'new' ? null : dialog}
          onClose={() => setDialog(null)}
        />
      )}
      {again && (
        <MicrosoftCodeDialog
          email={again.email_address}
          accountId={again.id}
          onClose={() => setAgainId(null)}
        />
      )}
      {verifying && (
        <VerifyAddressDialog key={verifying.id} account={verifying} onClose={() => setVerifyingId(null)} />
      )}
      <ConfirmDialog
        open={removing !== null}
        title={a.mail.removeTitle(removing?.name ?? '')}
        body={(words?.removeMail ?? a.mail.removeBody)(removing?.name ?? '', removing?.email_address ?? '')}
        confirmLabel={a.mail.removeConfirm}
        pending={remove.isPending}
        error={remove.isError ? (scope.why?.(remove.error) ?? a.mail.actionError) : null}
        onConfirm={() => removing && remove.mutate(removing)}
        onCancel={() => {
          remove.reset();
          setRemoving(null);
        }}
      >
        {offersStop && <Check label={a.mail.stopFilters} checked={stopFilters} onChange={setStopFilters} />}
      </ConfirmDialog>
    </Group>
  );
}
