// The identities (aliases) of an account, in its edit dialog: a list, add, edit, delete after confirmation.
import { type CallResult, type RouteById, route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { defaultIdentity, identitiesOf } from '../../accounts/identities.ts';
import { aliasIdentity } from '../../accounts/reply.ts';
import { api, useAccounts } from '../../app/api.ts';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  IconButton,
  List,
  Loading,
  Row,
  Status,
  TextButton,
} from '../kit/Kit.tsx';
import { usePatchPreferences, usePreferencesQuery } from '../prefs.ts';
import s from './Accounts.module.css';
import { a } from './strings.ts';

type Alias = CallResult<RouteById<'accounts.listAliases'>>[number];

const pencil = (
  <svg
    viewBox="0 0 24 24"
    width={16}
    height={16}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M4 20h4L19 9l-4-4L4 16z" />
  </svg>
);
const trash = (
  <svg
    viewBox="0 0 24 24"
    width={16}
    height={16}
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" />
  </svg>
);

export function AliasList({ accountId }: { accountId: string }) {
  const qc = useQueryClient();
  const key = ['accounts.listAliases', { id: accountId }];
  const list = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      api.call(route('accounts.listAliases'), { params: { id: accountId } }, { signal }),
  });
  const accounts = useAccounts();
  const prefs = usePreferencesQuery();
  const setDefault = usePatchPreferences();
  const account = accounts.data?.find((x) => x.id === accountId);
  const current = defaultIdentity(identitiesOf(accounts.data ?? []), prefs.data?.defaultSender)?.value;
  const [editing, setEditing] = useState<Alias | 'new' | null>(null);
  const [removing, setRemoving] = useState<Alias | null>(null);

  const done = () => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['accounts.list'] });
  };
  const remove = useMutation({
    mutationFn: (alias: Alias) =>
      api.call(route('accounts.deleteAlias'), { params: { id: accountId, aliasId: alias.id } }),
    onSuccess: () => {
      setRemoving(null);
      done();
    },
  });

  return (
    <div className={s.sub}>
      <div className={s.subHead}>
        <span>{a.aliases.title}</span>
        <TextButton onPress={() => setEditing('new')}>{a.aliases.add}</TextButton>
      </div>
      <p className={s.hintBox}>{a.aliases.hint}</p>
      {list.isPending && <Loading />}
      {list.isError && <ErrorText>{a.aliases.error}</ErrorText>}
      {list.data && list.data.length === 0 && <Empty>{a.aliases.empty}</Empty>}
      {setDefault.isError && <ErrorText>{a.aliases.defaultError}</ErrorText>}
      {list.data && account && (
        <List label={a.aliases.list}>
          <li key="primary">
            <Row
              label={account.sender_name?.trim() || account.name}
              hint={`${account.email_address} · ${a.aliases.primary}`}
            >
              <DefaultControl
                email={account.email_address}
                isDefault={current === `account:${account.id}`}
                onSet={() => setDefault.mutate({ defaultSender: `account:${account.id}` })}
              />
            </Row>
          </li>
          {list.data.map((al) => (
            <li key={al.id}>
              <Row
                label={al.name}
                hint={al.reply_to ? `${al.email} · ${a.aliases.replyToLine(al.reply_to)}` : al.email}
              >
                <DefaultControl
                  email={al.email}
                  isDefault={current === aliasIdentity(al.id, accountId)}
                  onSet={() => setDefault.mutate({ defaultSender: aliasIdentity(al.id, accountId) })}
                />
                <IconButton
                  aria-label={a.aliases.edit(al.email)}
                  icon={pencil}
                  onPress={() => setEditing(al)}
                />
                <IconButton
                  aria-label={a.aliases.remove(al.email)}
                  icon={trash}
                  onPress={() => setRemoving(al)}
                />
              </Row>
            </li>
          ))}
        </List>
      )}
      {/* The dialog is a portal inside the account form: its submit must not reach that form's handler. */}
      {editing && (
        <div onSubmit={(e) => e.stopPropagation()}>
          <AliasDialog
            key={editing === 'new' ? 'new' : editing.id}
            accountId={accountId}
            alias={editing === 'new' ? null : editing}
            onClose={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              done();
            }}
          />
        </div>
      )}
      <ConfirmDialog
        open={removing !== null}
        title={a.aliases.removeTitle(removing?.email ?? '')}
        body={a.aliases.removeBody}
        confirmLabel={a.aliases.removeConfirm}
        pending={remove.isPending}
        error={remove.isError ? a.aliases.error : null}
        onConfirm={() => removing && remove.mutate(removing)}
        onCancel={() => {
          remove.reset();
          setRemoving(null);
        }}
      />
    </div>
  );
}

function DefaultControl({
  email,
  isDefault,
  onSet,
}: {
  email: string;
  isDefault: boolean;
  onSet: () => void;
}) {
  return isDefault ? (
    <Status tone="ok">{a.aliases.isDefault}</Status>
  ) : (
    <TextButton aria-label={a.aliases.makeDefaultFor(email)} onPress={onSet}>
      {a.aliases.makeDefault}
    </TextButton>
  );
}

function AliasDialog({
  accountId,
  alias,
  onClose,
  onSaved,
}: {
  accountId: string;
  alias: Alias | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(alias?.name ?? '');
  const [email, setEmail] = useState(alias?.email ?? '');
  const [replyTo, setReplyTo] = useState(alias?.reply_to ?? '');
  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), email: email.trim(), reply_to: replyTo.trim() || null };
      return alias
        ? api.call(route('accounts.updateAlias'), { params: { id: accountId, aliasId: alias.id }, body })
        : api.call(route('accounts.createAlias'), { params: { id: accountId }, body });
    },
    onSuccess: onSaved,
  });
  const valid = name.trim() !== '' && email.trim() !== '';
  return (
    <FormDialog
      open
      title={alias ? a.aliases.edit(alias.email) : a.aliases.add}
      submitLabel={a.aliases.save}
      pending={save.isPending}
      canSubmit={valid}
      error={save.isError ? a.aliases.error : null}
      onSubmit={() => save.mutate()}
      onClose={onClose}
    >
      <Field label={a.aliases.name} value={name} onChange={setName} autoFocus />
      <Field label={a.aliases.email} type="email" value={email} onChange={setEmail} />
      <Field
        label={a.aliases.replyTo}
        hint={a.aliases.replyToHint}
        type="email"
        value={replyTo}
        onChange={setReplyTo}
      />
    </FormDialog>
  );
}
