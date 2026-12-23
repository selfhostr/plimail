// Administration > Organisations: the organisations of the team chat (specs/api/chat.md#instance-admin). An
// instance admin creates them by hand, opens one, and adds existing users, each as an organisation admin, a member or
// an external person (#external-people); the members of an organisation see Discussions and each other.
import { ApiError, route } from '@plimail/client';
import type { ChatAdminMember, ChatAdminOrg, ChatAdminRole } from '@plimail/contract';
import { IconChevronRight } from '@plimail/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { api } from '../app/api.ts';
import { tc } from '../screens/chat/strings.ts';
import { Select } from '../settings/Controls.tsx';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Group,
  List,
  Loading,
  Row,
  TextButton,
} from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import page from '../settings/SettingsPage.module.css';
import s from './Admin.module.css';
import { adx } from './extra.ts';
import { isForbidden, useAdminUsers } from './queries.ts';

/** This page's own address: an organisation is its hash. */
const ORGS = { to: '/settings/admin/$page', params: { page: 'chat' } } as const;

const orgsKey = ['chatAdmin.listOrgs'] as const;
const membersKey = (id: string) => ['chatAdmin.listMembers', { id }] as const;

type Leaving = { userId: string; name: string; bots: boolean; removed?: boolean };

const roleOptions = () =>
  (['member', 'admin', 'external'] as const).map((r) => ({ value: r, label: adx.orgs.roles[r] }));

const roleError = (err: unknown) => {
  const code = err instanceof ApiError ? err.code : undefined;
  if (code === 'chat_other_org') return adx.orgs.otherOrg;
  if (code === 'chat_email_taken') return adx.orgs.emailTaken;
  if (code === 'chat_email_invalid') return adx.orgs.emailInvalid;
  return code === 'chat_last_admin' ? adx.orgs.lastAdmin : adx.orgs.failed;
};

function useOrgs() {
  return useQuery({
    queryKey: orgsKey,
    queryFn: ({ signal }) => api.call(route('chatAdmin.listOrgs'), {}, { signal }),
  });
}

function useOrgMembers(id: string) {
  return useQuery({
    queryKey: membersKey(id),
    queryFn: ({ signal }) => api.call(route('chatAdmin.listMembers'), { params: { id } }, { signal }),
  });
}

/** After any change: the organisations, their members, and the user's own chat (they may be in one). */
function useRefresh() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: orgsKey });
    void qc.invalidateQueries({ queryKey: ['chatAdmin.listMembers'] });
    void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('chat.') });
  };
}

function OrgDialog({ org, onClose }: { org?: ChatAdminOrg; onClose: () => void }) {
  const g = adx.orgs;
  const refresh = useRefresh();
  const [name, setName] = useState(org?.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (value: string) =>
      org
        ? api.call(route('chatAdmin.updateOrg'), { params: { id: org.id }, body: { name: value } })
        : api.call(route('chatAdmin.createOrg'), { body: { name: value } }),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: () => setError(g.failed),
  });
  return (
    <FormDialog
      open
      title={org ? g.rename : g.newOrg}
      submitLabel={org ? tc.save : tc.create}
      pending={save.isPending}
      error={error}
      onClose={onClose}
      onSubmit={() => (name.trim() ? save.mutate(name.trim()) : setError(g.nameRequired))}
    >
      <Field label={g.orgName} value={name} onChange={setName} autoFocus />
    </FormDialog>
  );
}

/** The mail address of a member: how the others' mails tell who is who (specs/api/chat-decorations.md). */
function AddressDialog({
  orgId,
  member,
  onClose,
}: {
  orgId: string;
  member: ChatAdminMember;
  onClose: () => void;
}) {
  const g = adx.orgs;
  const refresh = useRefresh();
  const [email, setEmail] = useState(member.email ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      api.call(route('chatAdmin.setMember'), {
        params: { id: orgId, userId: member.userId },
        body: { role: member.role, email: email.trim() || null },
      }),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (err) => setError(roleError(err)),
  });
  return (
    <FormDialog
      open
      title={g.emailLabel(member.displayName ?? member.username)}
      submitLabel={k.save}
      pending={save.isPending}
      canSubmit
      error={error}
      onClose={onClose}
      onSubmit={() => save.mutate()}
    >
      <Field
        label={g.email}
        type="email"
        value={email}
        onChange={(v) => {
          setEmail(v);
          setError(null);
        }}
        hint={g.emailHint}
        autoFocus
      />
    </FormDialog>
  );
}

function AddMemberDialog({
  orgId,
  taken,
  onClose,
}: {
  orgId: string;
  taken: ReadonlySet<string>;
  onClose: () => void;
}) {
  const g = adx.orgs;
  const refresh = useRefresh();
  const users = useAdminUsers('');
  const all = users.data?.pages.flatMap((p) => p.users) ?? [];
  const free = all.filter((u) => !taken.has(u.id));
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<ChatAdminRole>('member');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const picked = userId || free[0]?.id || '';
  const add = useMutation({
    mutationFn: () =>
      api.call(route('chatAdmin.setMember'), {
        params: { id: orgId, userId: picked },
        body: { role, ...(email.trim() ? { email: email.trim() } : {}) },
      }),
    onSuccess: () => {
      refresh();
      onClose();
    },
    onError: (err) => setError(roleError(err)),
  });
  return (
    <FormDialog
      open
      title={g.addMember}
      submitLabel={g.add}
      pending={add.isPending}
      canSubmit={!!picked}
      error={error}
      onClose={onClose}
      onSubmit={() => add.mutate()}
    >
      {users.isPending ? (
        <Loading />
      ) : (
        <>
          <Row label={g.pickUser}>
            <span className={s.pick}>
              <Select
                aria-label={g.pickUser}
                value={picked}
                options={free.map((u) => ({ value: u.id, label: u.username }))}
                onChange={(v) => {
                  setUserId(v);
                  setError(null);
                }}
              />
            </span>
          </Row>
          <Row label={g.role}>
            <span className={s.pick}>
              <Select aria-label={g.role} value={role} options={roleOptions()} onChange={setRole} />
            </span>
          </Row>
          <Field label={g.email} type="email" value={email} onChange={setEmail} hint={g.emailHint} />
        </>
      )}
    </FormDialog>
  );
}

/** An organisation's own page: who is in it, with which role, and what can be done with it. */
function OrgPage({ org }: { org: ChatAdminOrg }) {
  const g = adx.orgs;
  const navigate = useNavigate();
  const members = useOrgMembers(org.id);
  const refresh = useRefresh();
  const title = useRef<HTMLHeadingElement>(null);
  const [adding, setAdding] = useState(false);
  const [addressOf, setAddressOf] = useState<ChatAdminMember | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  /** The member about to become external, or to be removed with bots of theirs. */
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Another page: the reader starts at its title, as after any navigation.
  useEffect(() => title.current?.focus(), []);
  const change = {
    onMutate: () => setError(null),
    onSuccess: refresh,
    onError: (err: unknown) => setError(roleError(err)),
  };
  const setRole = useMutation({
    mutationFn: (v: { userId: string; role: ChatAdminRole }) =>
      api.call(route('chatAdmin.setMember'), {
        params: { id: org.id, userId: v.userId },
        body: { role: v.role },
      }),
    ...change,
  });
  const remove = useMutation({
    mutationFn: (userId: string) =>
      api.call(route('chatAdmin.removeMember'), { params: { id: org.id, userId } }),
    ...change,
  });
  const del = useMutation({
    mutationFn: () => api.call(route('chatAdmin.deleteOrg'), { params: { id: org.id } }),
    onSuccess: async () => {
      await navigate({ ...ORGS, hash: '' });
      refresh();
    },
  });
  const rows = members.data?.members ?? [];
  return (
    <>
      <Link {...ORGS} className={page.back}>
        <span aria-hidden="true">‹</span> {g.orgs}
      </Link>
      <div className={s.orgHead}>
        <h2 ref={title} tabIndex={-1} className={s.orgTitle}>
          {org.name}
        </h2>
        <TextButton onPress={() => setRenaming(true)}>{g.rename}</TextButton>
        <TextButton danger aria-label={g.delete} onPress={() => setDeleting(true)}>
          {k.remove}
        </TextButton>
      </div>
      <Group
        title={g.memberCount(members.data ? rows.length : org.memberCount)}
        action={<TextButton onPress={() => setAdding(true)}>{g.addMember}</TextButton>}
        wide
      >
        {error && <ErrorText>{error}</ErrorText>}
        {members.isPending ? (
          <Loading />
        ) : members.isError ? (
          <ErrorText>{k.loadError}</ErrorText>
        ) : rows.length === 0 ? (
          <Empty>{g.noMembers}</Empty>
        ) : (
          <List label={g.members}>
            {rows.map((m) => {
              const name = m.displayName ?? m.username;
              return (
                <li key={m.userId}>
                  <Row label={name} hint={m.email ? `@${m.username} · ${m.email}` : `@${m.username}`}>
                    <span className={s.pick}>
                      <Select
                        aria-label={g.roleLabel(name)}
                        value={m.role}
                        options={roleOptions()}
                        onChange={(role) => {
                          if (role === m.role) return;
                          if (role === 'external') setLeaving({ userId: m.userId, name, bots: !!m.bots });
                          else setRole.mutate({ userId: m.userId, role });
                        }}
                      />
                    </span>
                    <TextButton aria-label={g.emailLabel(name)} onPress={() => setAddressOf(m)}>
                      {g.email}
                    </TextButton>
                    <TextButton
                      danger
                      aria-label={g.removeLabel(name)}
                      onPress={() =>
                        m.bots
                          ? setLeaving({ userId: m.userId, name, bots: true, removed: true })
                          : remove.mutate(m.userId)
                      }
                    >
                      {g.remove}
                    </TextButton>
                  </Row>
                </li>
              );
            })}
          </List>
        )}
      </Group>
      {addressOf && <AddressDialog orgId={org.id} member={addressOf} onClose={() => setAddressOf(null)} />}
      {adding && (
        <AddMemberDialog
          orgId={org.id}
          taken={new Set(rows.map((m) => m.userId))}
          onClose={() => setAdding(false)}
        />
      )}
      {renaming && <OrgDialog org={org} onClose={() => setRenaming(false)} />}
      <ConfirmDialog
        open={!!leaving}
        title={(leaving?.removed ? g.removeTitle : g.externalTitle)(leaving?.name ?? '')}
        body={[!leaving?.removed && g.externalText, leaving?.bots && g.botsText].filter(Boolean).join(' ')}
        confirmLabel={leaving?.removed ? g.remove : g.externalAction}
        pending={setRole.isPending || remove.isPending}
        onCancel={() => setLeaving(null)}
        onConfirm={() => {
          if (!leaving) return;
          const done = { onSettled: () => setLeaving(null) };
          if (leaving.removed) remove.mutate(leaving.userId, done);
          else setRole.mutate({ userId: leaving.userId, role: 'external' }, done);
        }}
      />
      <ConfirmDialog
        open={deleting}
        title={g.delete}
        body={g.deleteConfirm(org.name)}
        confirmLabel={tc.delete}
        pending={del.isPending}
        error={del.error ? g.failed : null}
        onCancel={() => setDeleting(false)}
        onConfirm={() => del.mutate()}
      />
    </>
  );
}

function Orgs({ orgs, cameFrom }: { orgs: readonly ChatAdminOrg[]; cameFrom: string | null }) {
  const g = adx.orgs;
  const [creating, setCreating] = useState(false);
  const last = useRef<HTMLAnchorElement>(null);
  // Back from an organisation: on its line again.
  useEffect(() => last.current?.focus(), []);
  return (
    <Group
      title={g.orgCount(orgs.length)}
      action={<TextButton onPress={() => setCreating(true)}>{g.newOrg}</TextButton>}
      wide
    >
      {orgs.length === 0 ? (
        <Empty>{g.noOrgs}</Empty>
      ) : (
        <List label={g.orgs}>
          {orgs.map((o) => (
            <li key={o.id}>
              <Link ref={o.id === cameFrom ? last : undefined} {...ORGS} hash={o.id} className={s.orgLink}>
                <span className={s.orgName}>{o.name}</span>
                <span className={s.orgCount}>{g.memberCount(o.memberCount)}</span>
                <IconChevronRight width={16} height={16} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </List>
      )}
      {creating && <OrgDialog onClose={() => setCreating(false)} />}
    </Group>
  );
}

/** The list, or the organisation the address names (`/settings/admin/chat#<id>`), so that Back works. */
export function ChatSection({ onForbidden }: { onForbidden: () => void }) {
  const orgs = useOrgs();
  const hash = useRouterState({ select: (state) => state.location.hash });
  const [cameFrom, setCameFrom] = useState<string | null>(null);
  useEffect(() => {
    if (isForbidden(orgs.error)) onForbidden();
  }, [orgs.error, onForbidden]);
  useEffect(() => {
    if (hash) setCameFrom(hash);
  }, [hash]);
  if (orgs.isPending) return <Loading />;
  if (orgs.isError) return isForbidden(orgs.error) ? null : <ErrorText>{k.loadError}</ErrorText>;
  const open = orgs.data.orgs.find((o) => o.id === hash);
  return open ? <OrgPage key={open.id} org={open} /> : <Orgs orgs={orgs.data.orgs} cameFrom={cameFrom} />;
}
