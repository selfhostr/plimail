import { Link } from '@tanstack/react-router';
import { type Ref, useEffect, useMemo, useRef, useState } from 'react';
import { useMe } from '../app/api.ts';
import {
  Check,
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Group,
  kit,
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
import { type Guard, useIdentity } from './person/identity.tsx';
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

/** This page's own address: a person is its hash. */
export const USERS = { to: '/settings/admin/$page', params: { page: 'users' } } as const;

type Confirmable = Exclude<UserAction['kind'], 'password' | 'remove' | 'enable'>;

function useDebounced(value: string, ms = 250): string {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** What can be done with a person, from their line or their page. */
export function UserMenu({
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
  // A server that cannot suspend an account does not send the field: the action is not offered.
  const suspend: MenuAction[] =
    user.disabledAt === undefined
      ? []
      : [
          disabled
            ? { id: 'enable', label: u.enable, onAction: () => onAction('enable') }
            : { id: 'disable', label: u.disable, disabled: self, onAction: () => onAction('disable') },
        ];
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
    ...suspend,
    {
      id: 'remove',
      label: u.remove,
      danger: true,
      disabled: self,
      onAction: () => onAction('remove'),
    },
  ];
  return <RowMenu label={u.actions(user.username)} actions={actions} />;
}

export function UserAvatar({ user }: { user: AdminUserX }) {
  return (
    <span aria-hidden="true" className={s.avatar}>
      {user.username.charAt(0).toUpperCase()}
    </span>
  );
}

export function UserTags({ user, self }: { user: AdminUserX; self: boolean }) {
  return (
    <>
      {self && <span className={s.tag}>{ad.users.you}</span>}
      {user.isAdmin && <span className={s.tag}>{ad.users.admin}</span>}
    </>
  );
}

export function UserStatus({ user }: { user: AdminUserX }) {
  const disabled = !!user.disabledAt;
  return (
    <Status tone={disabled ? 'muted' : 'ok'} text={disabled}>
      {disabled ? ad.users.disabled : ad.users.active}
    </Status>
  );
}

/** Who someone is, for the head of their page. */
export function userFacts(user: AdminUserX): string {
  const u = ad.users;
  return [
    user.recoveryEmail,
    u.lastSeen(ago(user.lastSeenAt)),
    user.totpEnabled ? null : u.noTotp,
    u.created(day(user.created_at)),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** « il y a 3 h » under « Dernière visite ». */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What the list says of someone, in the order of its columns. */
const userCells = (user: AdminUserX) => {
  const u = ad.users;
  return [
    user.recoveryEmail,
    user.disabledAt ? u.disabled : user.isAdmin ? u.admin : u.member,
    capital(ago(user.lastSeenAt) ?? u.never),
    <>
      <span className={kit.column}>{`${u.totp} : `}</span>
      <span className={user.totpEnabled ? undefined : s.missing}>
        {user.totpEnabled ? u.totpOn : u.totpOff}
      </span>
    </>,
  ];
};

function UserRow({
  user,
  self,
  link,
  onAction,
}: {
  user: AdminUserX;
  self: boolean;
  /** Where the focus comes back to, from their page. */
  link?: Ref<HTMLAnchorElement> | undefined;
  onAction: (a: string) => void;
}) {
  return (
    <li className={s.userItem}>
      <Row
        label={
          <>
            <Link ref={link} {...USERS} hash={user.id} className={s.userLink}>
              {user.username}
            </Link>
            {self && <span className={s.tag}>{ad.users.you}</span>}
          </>
        }
        cells={userCells(user)}
      >
        <UserMenu user={user} self={self} onAction={onAction} />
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
  const { guard, dialog } = useIdentity();
  const create = useCreateUser(guard);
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
      {dialog}
    </FormDialog>
  );
}

function PasswordDialog({
  guard,
  user,
  onClose,
  onDone,
}: {
  guard: Guard;
  user: AdminUserX | null;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const p = ad.passwordDialog;
  const action = useUserAction(guard);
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
  guard,
  user,
  onClose,
  onDone,
}: {
  guard: Guard;
  user: AdminUserX | null;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const action = useUserAction(guard);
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
  guard,
  pending,
  onClose,
  onDone,
}: {
  guard: Guard;
  pending: { kind: Confirmable; user: AdminUserX } | null;
  onClose: () => void;
  onDone: (m: string) => void;
}) {
  const action = useUserAction(guard);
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

/** The actions of `UserMenu` and their dialogs. `onRemoved`: the person is gone. */
export function useUserActions(onRemoved?: () => void) {
  const { guard, dialog } = useIdentity();
  const enable = useUserAction(guard);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ kind: Confirmable; user: AdminUserX } | null>(null);
  const [removing, setRemoving] = useState<AdminUserX | null>(null);
  const [passwordFor, setPasswordFor] = useState<AdminUserX | null>(null);
  const act = (user: AdminUserX) => (kind: string) => {
    setNotice(null);
    if (kind === 'password') setPasswordFor(user);
    else if (kind === 'remove') setRemoving(user);
    else if (kind === 'enable')
      enable.mutate({ kind: 'enable', user }, { onSuccess: () => setNotice(ad.done.enable(user.username)) });
    else setConfirm({ kind: kind as Confirmable, user });
  };
  return {
    act,
    setNotice,
    said: (
      <>
        <p role="status" className={s.notice}>
          {notice}
        </p>
        {enable.error && <ErrorText>{errorText(enable.error, true)}</ErrorText>}
      </>
    ),
    dialogs: (
      <>
        <PasswordDialog
          guard={guard}
          user={passwordFor}
          onClose={() => setPasswordFor(null)}
          onDone={setNotice}
        />
        <RemoveDialog
          guard={guard}
          user={removing}
          onClose={() => setRemoving(null)}
          onDone={(m) => {
            setNotice(m);
            onRemoved?.();
          }}
        />
        <ConfirmAction guard={guard} pending={confirm} onClose={() => setConfirm(null)} onDone={setNotice} />
        {dialog}
      </>
    ),
  };
}

export function UsersSection({
  onForbidden,
  cameFrom = null,
}: {
  onForbidden: () => void;
  /** The person whose page was just left. */
  cameFrom?: string | null;
}) {
  const u = ad.users;
  const me = useMe().data?.user;
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const list = useAdminUsers(q);
  const { act, setNotice, said, dialogs } = useUserActions();
  const last = useRef<HTMLAnchorElement>(null);
  const loaded = list.isSuccess;
  // Back from someone's page: on their line again.
  useEffect(() => {
    if (loaded) last.current?.focus();
  }, [loaded]);
  const [creating, setCreating] = useState(false);
  const [inviting, setInviting] = useState(false);

  useEffect(() => {
    if (isForbidden(list.error)) onForbidden();
  }, [list.error, onForbidden]);

  const total = list.data?.pages.at(-1)?.total ?? 0;
  // A server that ignores `?q=` sends everyone: the page narrows what it loaded.
  const users = useMemo(
    () => (list.data?.pages.flatMap((p) => p.users) ?? []).filter((x) => !q || matchesUser(x, q)),
    [list.data, q],
  );

  return (
    <>
      <div className={s.toolbar}>
        <div className={s.search}>
          <TextInput
            type="search"
            aria-label={u.search(null)}
            value={search}
            onChange={setSearch}
            placeholder={u.search(q ? null : total)}
            autoComplete="off"
          />
        </div>
        <TextButton onPress={() => setInviting(true)}>{u.invite}</TextButton>
        <PrimaryButton onPress={() => setCreating(true)}>{u.create}</PrimaryButton>
      </div>
      {said}
      <Group title={u.list} bare wide>
        {list.isPending ? (
          <Loading />
        ) : list.isError ? (
          isForbidden(list.error) ? null : (
            <ErrorText>{k.loadError}</ErrorText>
          )
        ) : users.length === 0 ? (
          <Empty>{u.none}</Empty>
        ) : (
          <List
            label={u.list}
            columns="minmax(160px, 18fr) minmax(0, 26fr) minmax(0, 18fr) minmax(0, 18fr) minmax(0, 20fr) auto"
            head={u.columns}
          >
            {users.map((user) => (
              <UserRow
                key={user.id}
                user={user}
                self={user.id === me?.id}
                link={user.id === cameFrom ? last : undefined}
                onAction={act(user)}
              />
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
      {dialogs}
    </>
  );
}
