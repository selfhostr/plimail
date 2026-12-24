// CalDAV calendars and CardDAV address books: the same list and the same dialogs over two sets of routes.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useAnnounce } from '../../a11y/announce.ts';
import { plainError } from '../../app/plain/plain.ts';
import { Select } from '../Controls.tsx';
import {
  Check,
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Group,
  List,
  Loading,
  Row,
  RowMenu,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { ago } from '../kit/strings.ts';
import s from './Accounts.module.css';
import { statusOf } from './errors.ts';
import { type DavAccount, type DavOps, type DavValues, useAccountsScope } from './scope.ts';
import { a } from './strings.ts';

type Kind = {
  title: string;
  list: string;
  empty: string;
  add: string;
  addTitle: string;
  editTitle: (n: string) => string;
  removeTitle: (n: string) => string;
  urlHint: string;
  count: (acc: DavAccount) => string;
};

const calendars: Kind = { ...a.dav.cal, count: (acc) => a.dav.cal.count(acc.calendarCount ?? 0) };
const books: Kind = {
  ...a.dav.card,
  count: ({ bookCount = 0, contactCount }) =>
    contactCount === undefined ? a.dav.card.books(bookCount) : a.dav.card.count(bookCount, contactCount),
};

export function CaldavGroup() {
  return <DavGroup kind={calendars} ops={useAccountsScope().caldav} withInterval allowFromMail />;
}

export function CarddavGroup() {
  return <DavGroup kind={books} ops={useAccountsScope().carddav} />;
}

function DavGroup({
  kind,
  ops,
  withInterval = false,
  allowFromMail = false,
}: {
  kind: Kind;
  ops: DavOps;
  withInterval?: boolean;
  allowFromMail?: boolean;
}) {
  const qc = useQueryClient();
  const scope = useAccountsScope();
  const { own, words, poll } = scope;
  const query = useQuery({
    queryKey: ops.key,
    queryFn: ({ signal }) => ops.list(signal),
    // The first sync runs after the answer.
    refetchInterval: (q) =>
      poll ? (q.state.data?.some((x) => !x.lastSyncAt && !x.lastError) ? poll.connecting : poll.idle) : false,
  });
  const [dialog, setDialog] = useState<DavAccount | 'new' | null>(null);
  const [removing, setRemoving] = useState<DavAccount | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  // An error is an alert where it shows; the rest is read out by the page's live region.
  useAnnounce(notice && !notice.error ? notice.text : null);
  const refresh = () => qc.invalidateQueries({ queryKey: ops.key });

  const sync = useMutation({
    mutationFn: async (acc: DavAccount) => ({ acc, r: await ops.sync(acc.id) }),
    onSuccess: ({ acc, r }) => {
      void refresh();
      setNotice(
        r.ok
          ? { text: a.dav.syncDone(acc.name), error: false }
          : { text: a.dav.syncFailed(acc.name, r.error ?? ''), error: true },
      );
    },
    onError: (err, acc) => {
      const status = statusOf(err);
      setNotice({
        text:
          status === 409
            ? a.dav.syncRunning(acc.name)
            : status === 429
              ? a.dav.syncRate
              : (scope.why?.(err) ?? a.dav.actionError),
        error: status !== 409,
      });
    },
  });
  const test = useMutation({
    mutationFn: async (acc: DavAccount) => {
      setNotice({ text: a.test.running, error: false });
      return { acc, r: await ops.test?.(acc.id) };
    },
    onSuccess: ({ acc, r }) =>
      setNotice(
        r?.ok
          ? { text: a.dav.testOk(acc.name), error: false }
          : { text: a.dav.testFailed(acc.name, r?.error ?? ''), error: true },
      ),
    onError: (err) =>
      setNotice({
        text: statusOf(err) === 429 ? a.test.tooMany : (scope.why?.(err) ?? a.test.unreachable),
        error: true,
      }),
  });
  const remove = useMutation({
    mutationFn: (acc: DavAccount) => ops.remove(acc.id),
    onSuccess: () => {
      setRemoving(null);
      void refresh();
    },
  });

  // The route is not served: say so here, the rest of the page stays.
  const unavailable = own && query.isError && statusOf(query.error) === 404;

  return (
    <Group
      wide
      title={kind.title}
      action={unavailable ? undefined : <TextButton onPress={() => setDialog('new')}>{kind.add}</TextButton>}
    >
      {query.isPending && <Loading />}
      {unavailable && <Empty>{a.dav.unavailable}</Empty>}
      {query.isError && !unavailable && <ErrorText>{a.dav.loadError}</ErrorText>}
      {query.data?.length === 0 && <Empty>{words?.davEmpty ?? kind.empty}</Empty>}
      {notice &&
        (notice.error ? <ErrorText>{notice.text}</ErrorText> : <p className={s.hintBox}>{notice.text}</p>)}
      {query.data && query.data.length > 0 && (
        <List label={kind.list}>
          {query.data.map((acc) => {
            const when = ago(acc.lastSyncAt);
            return (
              <li key={acc.id}>
                <Row
                  label={acc.name}
                  hint={
                    <>
                      {own ? kind.count(acc) : `${acc.serverUrl} · ${acc.username} · ${kind.count(acc)}`}
                      {acc.lastError && <span className={s.errLine}>{a.dav.error(acc.lastError)}</span>}
                    </>
                  }
                >
                  {acc.lastError ? (
                    <Status tone="bad">{a.mail.syncError}</Status>
                  ) : (
                    <Status tone={when ? 'ok' : 'muted'} text={!own}>
                      {when ? a.dav.syncedAt(when) : a.dav.never}
                    </Status>
                  )}
                  <RowMenu
                    label={a.mail.more(acc.name)}
                    actions={[
                      { id: 'sync', label: a.dav.sync, onAction: () => sync.mutate(acc) },
                      ...(ops.test
                        ? [{ id: 'test', label: a.form.test, onAction: () => test.mutate(acc) }]
                        : []),
                      { id: 'edit', label: a.mail.actions.edit, onAction: () => setDialog(acc) },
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
        <DavDialog
          key={dialog === 'new' ? 'new' : dialog.id}
          kind={kind}
          account={dialog === 'new' ? null : dialog}
          ops={ops}
          withInterval={withInterval}
          allowFromMail={allowFromMail}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            void refresh();
          }}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        title={kind.removeTitle(removing?.name ?? '')}
        body={a.dav.removeBody(removing?.name ?? '')}
        confirmLabel={a.dav.remove}
        pending={remove.isPending}
        error={remove.isError ? (scope.why?.(remove.error) ?? a.dav.actionError) : null}
        onConfirm={() => removing && remove.mutate(removing)}
        onCancel={() => {
          remove.reset();
          setRemoving(null);
        }}
      />
    </Group>
  );
}

function DavDialog({
  kind,
  account,
  ops,
  withInterval,
  allowFromMail,
  onClose,
  onSaved,
}: {
  kind: Kind;
  account: DavAccount | null;
  ops: DavOps;
  withInterval: boolean;
  allowFromMail: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [v, setV] = useState<DavValues>({
    name: account?.name ?? '',
    serverUrl: account?.serverUrl ?? '',
    username: account?.username ?? '',
    password: '',
    interval: String(account?.intervalMin ?? 15),
  });
  const set = (key: keyof DavValues) => (value: string) => setV((d) => ({ ...d, [key]: value }));
  const [fromMail, setFromMail] = useState(false);
  const [mailId, setMailId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const scope = useAccountsScope();

  const mailAccounts = useQuery({
    queryKey: scope.dav.mailKey,
    queryFn: ({ signal }) => scope.dav.mailAccounts(signal),
    enabled: allowFromMail && account === null,
  });
  const picked = mailId || mailAccounts.data?.[0]?.id || '';

  const save = useMutation({
    mutationFn: () => {
      if (account) return ops.update(account.id, v);
      if (fromMail)
        return scope.dav.calendarFromMail({
          accountId: picked,
          ...(v.serverUrl.trim() && { serverUrl: v.serverUrl.trim() }),
        });
      return ops.add(v);
    },
    onSuccess: onSaved,
    onError: (err) =>
      setError(
        scope.why?.(err) ?? (statusOf(err) === 400 ? plainError(err, a.dav.actionError) : a.dav.actionError),
      ),
  });

  const valid = account
    ? true
    : fromMail
      ? picked !== ''
      : v.serverUrl.trim() !== '' && v.username.trim() !== '' && v.password !== '';

  return (
    <FormDialog
      open
      title={account ? kind.editTitle(account.name) : kind.addTitle}
      submitLabel={account ? a.dav.save : a.dav.addSubmit}
      pending={save.isPending}
      canSubmit={valid}
      error={error}
      onSubmit={() => {
        setError(null);
        save.mutate();
      }}
      onClose={onClose}
    >
      {allowFromMail && !account && (
        <Check label={scope.words?.fromMail ?? a.dav.fromMail} checked={fromMail} onChange={setFromMail} />
      )}
      {fromMail ? (
        <>
          {mailAccounts.data?.length === 0 ? (
            <p className={s.hintBox}>{a.dav.fromMailNone}</p>
          ) : (
            <div className={s.fieldGroup}>
              <span className={s.fieldLabel}>{a.dav.fromMailPick}</span>
              <Select
                aria-label={a.dav.fromMailPick}
                value={picked}
                options={(mailAccounts.data ?? []).map((m) => ({
                  value: m.id,
                  label: `${m.email}${m.connected ? '' : ` (${a.dav.fromMailOff})`}`,
                }))}
                onChange={setMailId}
              />
            </div>
          )}
          <Field label={a.dav.fromMailUrl} type="url" value={v.serverUrl} onChange={set('serverUrl')} />
        </>
      ) : (
        <>
          {!account && (
            <Field
              label={a.dav.url}
              type="url"
              value={v.serverUrl}
              onChange={set('serverUrl')}
              hint={kind.urlHint}
              autoFocus
            />
          )}
          {account && <p className={s.hintBox}>{`${account.serverUrl} · ${account.username}`}</p>}
          {!account && (
            <Field label={a.dav.user} value={v.username} onChange={set('username')} autoComplete="off" />
          )}
          <Field
            label={a.dav.password}
            type="password"
            value={v.password}
            onChange={set('password')}
            autoComplete="new-password"
            hint={account ? a.dav.passwordKeep : undefined}
          />
          <Field
            label={a.dav.name}
            value={v.name}
            onChange={set('name')}
            hint={account ? undefined : a.dav.nameHint}
          />
          {withInterval && account?.intervalMin !== undefined && (
            <Field label={a.dav.interval} value={v.interval} onChange={set('interval')} inputMode="numeric" />
          )}
        </>
      )}
    </FormDialog>
  );
}
