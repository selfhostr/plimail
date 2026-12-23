import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useAnnounce } from '../../a11y/announce.ts';
import { type Account, api, useAccounts } from '../../app/api.ts';
import { type AccountSync, useSyncState } from '../../app/sync.ts';
import { ts } from '../../syncstatus/strings.ts';
import {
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
import { AccountDialog } from './AccountDialog.tsx';
import s from './Accounts.module.css';
import { codeText } from './errors.ts';
import { a } from './strings.ts';
import { syncLines } from './syncStatus.ts';
import {
  useAddressCheck,
  useSendCode,
  useVerificationPoll,
  VerifyAddressDialog,
  verifyError,
} from './VerifyAddress.tsx';

function StateOf({ account, sync }: { account: Account; sync: AccountSync | undefined }) {
  if (account.enabled === false) return <Status tone="muted">{a.mail.disabled}</Status>;
  if (sync?.error || account.sync_status?.last_error_reason)
    return <Status tone="bad">{a.mail.syncError}</Status>;
  if (sync?.backfill)
    return <Status tone="busy">{a.mail.backfill(sync.backfill.synced, sync.backfill.total)}</Status>;
  const when = ago(account.sync_status?.last_success_at ?? sync?.lastSync);
  return when ? (
    <Status tone="ok">{a.mail.synced(when)}</Status>
  ) : (
    <Status tone="muted">{a.mail.neverSynced}</Status>
  );
}

/** Whether the address is proven: nothing for one that was already, else what the server is doing about it. */
function AddressLine({ account }: { account: Account }) {
  const check = useAddressCheck(account);
  if (check) return <span className={s.noteLine}>{a.verify[check]}</span>;
  return account.verified === false ? <span className={s.warnLine}>{a.mail.unverified}</span> : null;
}

export function MailAccounts() {
  const qc = useQueryClient();
  const accounts = useAccounts();
  const sync = useSyncState().accounts;
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<Account | 'new' | null>(null);
  const [removing, setRemoving] = useState<Account | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  // An error is an alert where it shows; the rest is read out by the page's live region.
  useAnnounce(notice && !notice.error ? notice.text : null);
  const verifying = accounts.data?.find((x) => x.id === verifyingId);
  useVerificationPoll(accounts.data);
  const refresh = () => qc.invalidateQueries({ queryKey: ['accounts.list'] });

  const toggle = useMutation({
    mutationFn: (acc: Account) =>
      api.call(route('accounts.update'), {
        params: { id: acc.id },
        body: { enabled: acc.enabled === false },
      }),
    onSuccess: refresh,
    onError: () => setNotice({ text: a.mail.actionError, error: true }),
  });
  const reconnect = useMutation({
    mutationFn: async (acc: Account) => {
      setNotice({ text: a.mail.reconnecting(acc.name), error: false });
      const r = await api.call(route('accounts.reconnect'), { params: { id: acc.id }, query: { wait: '1' } });
      return { acc, r };
    },
    onSuccess: ({ acc, r }) => {
      void refresh();
      if (!('connection' in r) || r.connection === 'connecting')
        setNotice({ text: a.mail.reconnectBusy(acc.name), error: false });
      else if (r.connection === 'connected') setNotice({ text: a.mail.reconnected(acc.name), error: false });
      else setNotice({ text: a.mail.reconnectFailed(acc.name, codeText(r.code)), error: true });
    },
    onError: () => setNotice({ text: a.mail.actionError, error: true }),
  });
  const sendCode = useSendCode();
  const verify = (acc: Account) => {
    setNotice(null);
    sendCode.mutate(acc, {
      onSuccess: () => {
        // The server cannot read this mailbox itself (disabled, or read-only): the code is typed at once.
        const now = qc.getQueryData<Account[]>(['accounts.list'])?.find((x) => x.id === acc.id);
        if (now?.verification === 'code') setVerifyingId(acc.id);
      },
      onError: (err) => setNotice({ text: verifyError(err), error: true }),
    });
  };
  const remove = useMutation({
    mutationFn: (acc: Account) => api.call(route('accounts.delete'), { params: { id: acc.id } }),
    onSuccess: () => {
      setRemoving(null);
      void refresh();
    },
  });

  return (
    <Group
      wide
      title={a.mail.title}
      action={<TextButton onPress={() => setDialog('new')}>{a.mail.add}</TextButton>}
    >
      {accounts.isPending && <Loading />}
      {accounts.isError && <ErrorText>{a.mail.loadError}</ErrorText>}
      {accounts.data?.length === 0 && <Empty>{a.mail.empty}</Empty>}
      {notice &&
        (notice.error ? <ErrorText>{notice.text}</ErrorText> : <p className={s.hintBox}>{notice.text}</p>)}
      {accounts.data && accounts.data.length > 0 && (
        <List label={a.mail.list}>
          {accounts.data.map((acc) => {
            const state = sync[acc.id];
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
                      {acc.email_address} · {server}
                      {acc.protocol === 'jmap' && <span className={s.noteLine}>{a.mail.readOnlyHint}</span>}
                      <AddressLine account={acc} />
                      {lines && (
                        <>
                          <span className={s.errLine}>{lines.error}</span>
                          <span className={s.noteLine}>{lines.success}</span>
                        </>
                      )}
                      {!lines && state?.error && acc.enabled !== false && (
                        <span
                          className={s.errLine}
                        >{`${state.error.message} ${codeText(state.error.code)}`}</span>
                      )}
                    </>
                  }
                >
                  {acc.protocol === 'jmap' && (
                    <span className={s.readOnly} title={a.mail.readOnlyHint}>
                      {a.mail.readOnly}
                    </span>
                  )}
                  {acc.verified === false && acc.verification === 'code' && (
                    <TextButton onPress={() => setVerifyingId(acc.id)}>{a.verify.enter}</TextButton>
                  )}
                  <StateOf account={acc} sync={state} />
                  <RowMenu
                    label={a.mail.more(acc.name)}
                    actions={[
                      { id: 'edit', label: a.mail.actions.edit, onAction: () => setDialog(acc) },
                      ...(acc.verified === false && !acc.verification
                        ? [
                            {
                              id: 'verify',
                              label: a.mail.actions.verify,
                              disabled: sendCode.isPending,
                              onAction: () => verify(acc),
                            },
                          ]
                        : []),
                      {
                        id: 'status',
                        label: ts.nav,
                        onAction: () => void navigate({ to: '/status', search: { account: acc.id } }),
                      },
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
                        onAction: () => setRemoving(acc),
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
      {verifying && (
        <VerifyAddressDialog key={verifying.id} account={verifying} onClose={() => setVerifyingId(null)} />
      )}
      <ConfirmDialog
        open={removing !== null}
        title={a.mail.removeTitle(removing?.name ?? '')}
        body={a.mail.removeBody(removing?.name ?? '', removing?.email_address ?? '')}
        confirmLabel={a.mail.removeConfirm}
        pending={remove.isPending}
        error={remove.isError ? a.mail.actionError : null}
        onConfirm={() => removing && remove.mutate(removing)}
        onCancel={() => {
          remove.reset();
          setRemoving(null);
        }}
      />
    </Group>
  );
}
