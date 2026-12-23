import { useEffect, useMemo, useState } from 'react';
import { useMe } from '../app/api.ts';
import { avatarStyle } from '../avatarStyle.ts';
import { Frame } from '../screens/chat/decorations/Decoration.tsx';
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
  type MenuAction,
  PrimaryButton,
  Row,
  RowMenu,
  Status,
  TextButton,
} from '../settings/kit/Kit.tsx';
import { ago, k } from '../settings/kit/strings.ts';
import s from './Admin.module.css';
import { InviteDialog } from './InviteDialog.tsx';
import type { AdminUserX } from './proposedRoutes.ts';
import {
  errorText,
  isForbidden,
  matchesUser,
  type UserAction,
  useAdminUsers,
  useCreateUser,
  useUserAction,
} from './queries.ts';
import { TextInput } from './Setting.tsx';
import { ad, day } from './strings.ts';

type Confirmable = Exclude<UserAction['kind'], 'password' | 'remove' | 'enable'>;

function useDebounced(value: string, ms = 250): string {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

function UserRow({
  user,
  self,
  onAction,
}: {
  user: AdminUserX;
  self: boolean;
  onAction: (a: string) => void;
}) {
  const u = ad.users;
  const disabled = !!user.disabledAt;
  const actions: MenuAction[] = [
    user.isAdmin
      ? {
          id: 'adminOff',
          label: u.removeAdmin,
          disabled: self,
          onAction: () => onAction('adminOff'),
        }
      : { id: 'adminOn', label: u.makeAdmin, onAction: () => onAction('adminOn') },
    { id: 'password', label: u.setPassword, onAction: () => onAction('password') },
    {
      id: 'totp',
      label: u.resetTotp,
      disabled: self || !user.totpEnabled,
      onAction: () => onAction('totp'),
    },
    {
      id: 'logout',
      label: u.logout,
      disabled: self,
      onAction: () => onAction('logout'),
    },
    disabled
      ? { id: 'enable', label: u.enable, onAction: () => onAction('enable') }
      : {
          id: 'disable',
          label: u.disable,
          disabled: self,
          onAction: () => onAction('disable'),
        },
    {
      id: 'remove',
      label: u.remove,
      danger: true,
      disabled: self,
      onAction: () => onAction('remove'),
    },
  ];
  const seen = ago(user.lastSeenAt);
  const hint = [
    user.recoveryEmail,
    u.lastSeen(seen),
    user.totpEnabled ? u.totp : u.noTotp,
    u.created(day(user.created_at)),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li>
      <Row
        lead={
          <Frame userId={user.id} size={28}>
            <span aria-hidden="true" className={s.avatar} style={avatarStyle(user.avatarColor)}>
              {user.username.charAt(0).toUpperCase()}
            </span>
          </Frame>
        }
        label={
          <>
            {user.username}
            {self && <span className={s.tag}>{u.you}</span>}
            {user.isAdmin && <span className={s.tag}>{u.admin}</span>}
          </>
        }
        hint={hint}
      >
        <Status tone={disabled ? 'muted' : 'ok'} text={disabled}>
          {disabled ? u.disabled : u.active}
        </Status>
        <RowMenu label={u.actions(user.username)} actions={actions} />
      </Row>
    </li>
  );
}

function CreateUserDialog({
  open,
  onClose,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const c = ad.createDialog;
  const create = useCreateUser();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const close = () => {
    setUsername('');
    setPassword('');
    setIsAdmin(false);
    create.reset();
    onClose();
  };
  return (
    <FormDialog
      open={open}
      title={c.title}
      intro={c.intro}
      submitLabel={c.submit}
      pending={create.isPending}
      canSubmit={username.trim() !== '' && password.length >= 8}
      error={create.error ? errorText(create.error, true) : null}
      onClose={close}
      onSubmit={() =>
        create.mutate(
          { username: username.trim().toLowerCase(), password, isAdmin },
          {
            onSuccess: (r) => {
              onDone(c.done(r.user.username));
              close();
            },
          },
        )
      }
    >
      <Field
        label={c.username}
        value={username}
        onChange={setUsername}
        autoComplete="off"
        autoFocus
        isRequired
      />
      <Field
        label={c.password}
        hint={c.passwordHint}
        type="password"
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        isRequired
      />
      <Check label={c.admin} checked={isAdmin} onChange={setIsAdmin} />
    </FormDialog>
  );
}

function PasswordDialog({
  user,
  onClose,
  onDone,
}: {
  user: AdminUserX | null;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const p = ad.passwordDialog;
  const action = useUserAction();
  const [password, setPassword] = useState('');
  const close = () => {
    setPassword('');
    action.reset();
    onClose();
  };
  const name = user?.username ?? '';
  return (
    <FormDialog
      open={!!user}
      title={p.title(name)}
      intro={p.intro}
      submitLabel={p.submit}
      pending={action.isPending}
      canSubmit={password.length >= 8}
      error={action.error ? errorText(action.error) : null}
      onClose={close}
      onSubmit={() => {
        if (!user) return;
        action.mutate(
          { kind: 'password', user, password },
          {
            onSuccess: () => {
              onDone(p.done(name));
              close();
            },
          },
        );
      }}
    >
      <Field
        label={p.password}
        hint={ad.createDialog.passwordHint}
        type="password"
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        autoFocus
        isRequired
      />
    </FormDialog>
  );
}

/** Deleting a user asks for their name, typed: one slip on a menu must never cost an account. */
function RemoveDialog({
  user,
  onClose,
  onDone,
}: {
  user: AdminUserX | null;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const action = useUserAction();
  const [typed, setTyped] = useState('');
  const name = user?.username ?? '';
  const c = ad.confirm.remove(name);
  const close = () => {
    setTyped('');
    action.reset();
    onClose();
  };
  return (
    <ConfirmDialog
      open={!!user}
      title={c.title}
      body={c.body}
      confirmLabel={c.action}
      pending={action.isPending}
      canConfirm={typed === name}
      error={action.error ? errorText(action.error) : null}
      onCancel={close}
      onConfirm={() => {
        if (!user || typed !== name) return;
        action.mutate(
          { kind: 'remove', user },
          {
            onSuccess: () => {
              onDone(ad.done.remove(name));
              close();
            },
          },
        );
      }}
    >
      <Field label={c.typeLabel} value={typed} onChange={setTyped} autoComplete="off" name="confirm-name" />
    </ConfirmDialog>
  );
}

function ConfirmAction({
  pending,
  onClose,
  onDone,
}: {
  pending: { kind: Confirmable; user: AdminUserX } | null;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const action = useUserAction();
  const name = pending?.user.username ?? '';
  const c = pending ? ad.confirm[pending.kind](name) : { title: '', body: '', action: '' };
  const close = () => {
    action.reset();
    onClose();
  };
  return (
    <ConfirmDialog
      open={!!pending}
      title={c.title}
      body={c.body}
      confirmLabel={c.action}
      pending={action.isPending}
      error={
        action.error
          ? errorText(action.error, pending?.kind === 'logout' || pending?.kind === 'disable')
          : null
      }
      onCancel={close}
      onConfirm={() => {
        if (!pending) return;
        action.mutate(pending, {
          onSuccess: (revoked) => {
            onDone(
              pending.kind === 'logout' ? ad.done.logout(name, revoked ?? 0) : ad.done[pending.kind](name),
            );
            close();
          },
        });
      }}
    />
  );
}

export function UsersSection({ onForbidden }: { onForbidden: () => void }) {
  const u = ad.users;
  const me = useMe().data?.user;
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const list = useAdminUsers(q);
  const enable = useUserAction();
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: Confirmable; user: AdminUserX } | null>(null);
  const [removing, setRemoving] = useState<AdminUserX | null>(null);
  const [passwordFor, setPasswordFor] = useState<AdminUserX | null>(null);

  useEffect(() => {
    if (isForbidden(list.error)) onForbidden();
  }, [list.error, onForbidden]);

  const total = list.data?.pages.at(-1)?.total ?? 0;
  // A server that ignores `?q=` sends everyone: the page narrows what it loaded.
  const users = useMemo(
    () => (list.data?.pages.flatMap((p) => p.users) ?? []).filter((x) => !q || matchesUser(x, q)),
    [list.data, q],
  );

  const act = (user: AdminUserX) => (kind: string) => {
    setNotice(null);
    if (kind === 'password') setPasswordFor(user);
    else if (kind === 'remove') setRemoving(user);
    else if (kind === 'enable')
      enable.mutate({ kind: 'enable', user }, { onSuccess: () => setNotice(ad.done.enable(user.username)) });
    else setConfirm({ kind: kind as Confirmable, user });
  };

  return (
    <>
      <div className={s.toolbar}>
        <div className={s.search}>
          <TextInput
            type="search"
            aria-label={u.search}
            value={search}
            onChange={setSearch}
            placeholder={u.search}
            autoComplete="off"
          />
        </div>
        <TextButton onPress={() => setInviting(true)}>{u.invite}</TextButton>
        <PrimaryButton onPress={() => setCreating(true)}>{u.create}</PrimaryButton>
      </div>
      <p role="status" className={s.notice}>
        {notice}
      </p>
      {enable.error && <ErrorText>{errorText(enable.error, true)}</ErrorText>}
      <Group title={list.data ? u.count(users.length, q ? users.length : total) : u.list} wide>
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          isForbidden(list.error) ? null : (
            <ErrorText>{k.loadError}</ErrorText>
          )
        ) : users.length === 0 ? (
          <Empty>{u.none}</Empty>
        ) : (
          <List label={u.list}>
            {users.map((user) => (
              <UserRow key={user.id} user={user} self={user.id === me?.id} onAction={act(user)} />
            ))}
          </List>
        )}
        {list.hasNextPage && (
          <div className={s.more}>
            <TextButton onPress={() => void list.fetchNextPage()} isDisabled={list.isFetchingNextPage}>
              {list.isFetchingNextPage ? k.pending : u.more}
            </TextButton>
          </div>
        )}
      </Group>
      <CreateUserDialog open={creating} onClose={() => setCreating(false)} onDone={setNotice} />
      <InviteDialog open={inviting} onClose={() => setInviting(false)} />
      <PasswordDialog user={passwordFor} onClose={() => setPasswordFor(null)} onDone={setNotice} />
      <RemoveDialog user={removing} onClose={() => setRemoving(null)} onDone={setNotice} />
      <ConfirmAction pending={confirm} onClose={() => setConfirm(null)} onDone={setNotice} />
    </>
  );
}
