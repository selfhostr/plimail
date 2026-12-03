// CalDAV calendars and CardDAV address books: the same list and the same dialogs over two sets of routes.
import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useAnnounce } from '../../a11y/announce.ts';
import { api } from '../../app/api.ts';
import { Select } from '../Controls.tsx';
import { useCarddavAccounts } from '../kit/addressBooks.ts';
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
import { a } from './strings.ts';

type Dav = {
  id: string;
  name: string;
  serverUrl: string;
  username: string;
  lastSyncAt: string | null;
  lastError: string | null;
  /** « 3 agendas », « 2 carnets, 40 contacts ». */
  count: string;
  intervalMin?: number;
};

type Kind = {
  title: string;
  list: string;
  empty: string;
  add: string;
  addTitle: string;
  editTitle: (n: string) => string;
  removeTitle: (n: string) => string;
  urlHint: string;
  key: string;
};

const calText = a.dav.cal;
const cardText = a.dav.card;

function useCaldav() {
  return useQuery({
    queryKey: ['calendar.listAccounts'],
    queryFn: ({ signal }) => api.call(route('calendar.listAccounts'), {}, { signal }),
    select: (rows): Dav[] => rows.map((r) => ({ ...r, count: calText.count(r.calendarCount) })),
  });
}

function useCarddav() {
  const q = useCarddavAccounts();
  return {
    ...q,
    data: q.data?.map((r): Dav => ({ ...r, count: cardText.count(r.bookCount, r.contactCount) })),
  };
}

type Ops = {
  add: (v: Values) => Promise<unknown>;
  update: (id: string, v: Values) => Promise<unknown>;
  sync: (id: string) => Promise<{ ok: boolean; error?: string | undefined }>;
  remove: (id: string) => Promise<unknown>;
};

type Values = { name: string; serverUrl: string; username: string; password: string; interval: string };

const calendarOps: Ops = {
  add: (v) =>
    api.call(route('calendar.addAccount'), {
      body: {
        serverUrl: v.serverUrl.trim(),
        username: v.username.trim(),
        password: v.password,
        ...(v.name.trim() && { name: v.name.trim() }),
      },
    }),
  update: (id, v) =>
    api.call(route('calendar.updateAccount'), {
      params: { id },
      body: {
        ...(v.name.trim() && { name: v.name.trim() }),
        ...(v.password && { password: v.password }),
        ...(/^\d+$/.test(v.interval) && { intervalMin: Number(v.interval) }),
      },
    }),
  sync: (id) => api.call(route('calendar.syncAccount'), { params: { id } }),
  remove: (id) => api.call(route('calendar.removeAccount'), { params: { id } }),
};

const carddavOps: Ops = {
  add: (v) =>
    api.call(route('addressBooks.addAccount'), {
      body: {
        serverUrl: v.serverUrl.trim(),
        username: v.username.trim(),
        password: v.password,
        ...(v.name.trim() && { name: v.name.trim() }),
      },
    }),
  update: (id, v) =>
    api.call(route('addressBooks.updateAccount'), {
      params: { id },
      body: { ...(v.name.trim() && { name: v.name.trim() }), ...(v.password && { password: v.password }) },
    }),
  sync: (id) => api.call(route('addressBooks.syncAccount'), { params: { id } }),
  remove: (id) => api.call(route('addressBooks.removeAccount'), { params: { id } }),
};

export function CaldavGroup() {
  return (
    <DavGroup
      kind={{ ...calText, key: 'calendar.listAccounts' }}
      query={useCaldav()}
      ops={calendarOps}
      withInterval
      allowFromMail
    />
  );
}

export function CarddavGroup() {
  return (
    <DavGroup
      kind={{ ...cardText, key: 'addressBooks.listAccounts' }}
      query={useCarddav()}
      ops={carddavOps}
    />
  );
}

type Query = { data: Dav[] | undefined; isPending: boolean; isError: boolean; error: unknown };

function DavGroup({
  kind,
  query,
  ops,
  withInterval = false,
  allowFromMail = false,
}: {
  kind: Kind;
  query: Query;
  ops: Ops;
  withInterval?: boolean;
  allowFromMail?: boolean;
}) {
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<Dav | 'new' | null>(null);
  const [removing, setRemoving] = useState<Dav | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  // An error is an alert where it shows; the rest is read out by the page's live region.
  useAnnounce(notice && !notice.error ? notice.text : null);
  const refresh = () => qc.invalidateQueries({ queryKey: [kind.key] });

  const sync = useMutation({
    mutationFn: async (acc: Dav) => ({ acc, r: await ops.sync(acc.id) }),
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
          status === 409 ? a.dav.syncRunning(acc.name) : status === 429 ? a.dav.syncRate : a.dav.actionError,
        error: status !== 409,
      });
    },
  });
  const remove = useMutation({
    mutationFn: (acc: Dav) => ops.remove(acc.id),
    onSuccess: () => {
      setRemoving(null);
      void refresh();
    },
  });

  // The route is not served: say so here, the rest of the page stays.
  const unavailable = query.isError && statusOf(query.error) === 404;

  return (
    <Group
      wide
      title={kind.title}
      action={unavailable ? undefined : <TextButton onPress={() => setDialog('new')}>{kind.add}</TextButton>}
    >
      {query.isPending && <Loading />}
      {unavailable && <Empty>{a.dav.unavailable}</Empty>}
      {query.isError && !unavailable && <ErrorText>{a.dav.loadError}</ErrorText>}
      {query.data?.length === 0 && <Empty>{kind.empty}</Empty>}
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
                      {acc.serverUrl} · {acc.username} · {acc.count}
                      {acc.lastError && <span className={s.errLine}>{a.dav.error(acc.lastError)}</span>}
                    </>
                  }
                >
                  {acc.lastError ? (
                    <Status tone="bad">{a.mail.syncError}</Status>
                  ) : (
                    <Status tone={when ? 'ok' : 'muted'}>{when ? a.dav.syncedAt(when) : a.dav.never}</Status>
                  )}
                  <RowMenu
                    label={a.mail.more(acc.name)}
                    actions={[
                      { id: 'sync', label: a.dav.sync, onAction: () => sync.mutate(acc) },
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
        error={remove.isError ? a.dav.actionError : null}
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
  account: Dav | null;
  ops: Ops;
  withInterval: boolean;
  allowFromMail: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [v, setV] = useState<Values>({
    name: account?.name ?? '',
    serverUrl: account?.serverUrl ?? '',
    username: account?.username ?? '',
    password: '',
    interval: String(account?.intervalMin ?? 15),
  });
  const set = (key: keyof Values) => (value: string) => setV((d) => ({ ...d, [key]: value }));
  const [fromMail, setFromMail] = useState(false);
  const [mailId, setMailId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const mailAccounts = useQuery({
    queryKey: ['calendar.listMailAccounts'],
    queryFn: ({ signal }) => api.call(route('calendar.listMailAccounts'), {}, { signal }),
    enabled: allowFromMail && account === null,
  });
  const picked = mailId || mailAccounts.data?.[0]?.id || '';

  const save = useMutation({
    mutationFn: () => {
      if (account) return ops.update(account.id, v);
      if (fromMail)
        return api.call(route('calendar.addAccountFromMail'), {
          body: { accountId: picked, ...(v.serverUrl.trim() && { serverUrl: v.serverUrl.trim() }) },
        });
      return ops.add(v);
    },
    onSuccess: onSaved,
    onError: (err) =>
      setError(err instanceof Error && statusOf(err) === 400 ? err.message : a.dav.actionError),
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
        <Check label={a.dav.fromMail} checked={fromMail} onChange={setFromMail} />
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
          {withInterval && account && (
            <Field label={a.dav.interval} value={v.interval} onChange={set('interval')} inputMode="numeric" />
          )}
        </>
      )}
    </FormDialog>
  );
}
