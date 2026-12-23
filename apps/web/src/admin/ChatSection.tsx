// Administration > Organisations: the organisations of the team chat (specs/api/chat.md#instance-admin). An
// instance admin creates them by hand and adds existing users, each as an organisation admin or a member; the
// members of an organisation see Discussions and each other, nobody else does.
import { ApiError, route } from '@plimail/client';
import type { ChatAdminMember, ChatAdminOrg, ChatRole } from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../app/api.ts';
import { tc } from '../screens/chat/strings.ts';
import { KeyRow, TextRow } from '../settings/AiFields.tsx';
import { Select } from '../settings/Controls.tsx';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Grid,
  Group,
  List,
  Loading,
  Row,
  RowMenu,
  TextButton,
} from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import { adx } from './extra.ts';
import { isForbidden, useAdminUsers } from './queries.ts';

const orgsKey = ['chatAdmin.listOrgs'] as const;
const gifsKey = ['chatAdmin.getGifs'] as const;
const transcriptionKey = ['chatAdmin.getTranscription'] as const;
const membersKey = (id: string) => ['chatAdmin.listMembers', { id }] as const;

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

/** The Giphy key of the GIF search: typed, sent, forgotten. The server only says whether one is in force. */
function GifKey() {
  const g = tc.admin;
  const qc = useQueryClient();
  const state = useQuery({
    queryKey: gifsKey,
    queryFn: ({ signal }) => api.call(route('chatAdmin.getGifs'), {}, { signal }),
  });
  const save = useMutation({
    mutationFn: (apiKey: string | null) =>
      apiKey === null
        ? api.call(route('chatAdmin.deleteGifKey'), {})
        : api.call(route('chatAdmin.setGifKey'), { body: { apiKey } }),
    onSuccess: (data) => {
      qc.setQueryData(gifsKey, data);
      // The GIF button of the chat follows `chat.me`.
      void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('chat.') });
    },
  });
  const data = state.data;
  return (
    <Group title={g.gifsTitle} hint={g.gifHelp} wide>
      {state.isPending ? (
        <Loading />
      ) : !data ? (
        isForbidden(state.error) ? null : (
          <ErrorText>{k.loadError}</ErrorText>
        )
      ) : (
        <KeyRow
          label={g.gifKey}
          hint={g.gifHelp}
          hasKey={data.source === 'database'}
          status={data.source === 'database' ? g.gifOn : data.source === 'environment' ? g.gifEnv : g.gifOff}
          onSave={(key) => save.mutate(key)}
        />
      )}
      {save.isError && <ErrorText>{g.gifFailed}</ErrorText>}
    </Group>
  );
}

/**
 * The speech-to-text service of the voice notes (specs/api/chat-voice.md#the-transcription-service): an address, a
 * model and a key, saved when left. The server says which service is in force and whether notes are transcribed.
 */
function TranscriptionModel() {
  const t = adx.transcription;
  const qc = useQueryClient();
  const state = useQuery({
    queryKey: transcriptionKey,
    queryFn: ({ signal }) => api.call(route('chatAdmin.getTranscription'), {}, { signal }),
  });
  const save = useMutation({
    mutationFn: (body: { baseUrl?: string | null; model?: string | null; apiKey?: string | null }) =>
      api.call(route('chatAdmin.updateTranscription'), { body }),
    onSuccess: (data) => {
      qc.setQueryData(transcriptionKey, data);
      // The voice notes follow `chat.me` (`features.voiceTranscription`).
      void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('chat.') });
    },
  });
  const data = state.data;
  const via = data?.via
    ? { own: t.viaOwn, environment: t.viaEnvironment, instance: t.viaInstance }[data.via]
    : t.viaNone;
  return (
    <Group title={t.title} hint={t.hint} wide>
      {state.isPending ? (
        <Loading />
      ) : !data ? (
        isForbidden(state.error) ? null : (
          <ErrorText>{k.loadError}</ErrorText>
        )
      ) : (
        <>
          <Row label={data.ready ? t.ready : t.notReady} hint={via}>
            {null}
          </Row>
          <TextRow
            label={t.baseUrl}
            info={t.baseUrlHint}
            value={data.baseUrl ?? ''}
            placeholder="https://"
            onSave={(v) => save.mutate({ baseUrl: v || null })}
          />
          <TextRow
            label={t.model}
            info={t.modelHint}
            value={data.model ?? ''}
            placeholder={data.defaultModel}
            onSave={(v) => save.mutate({ model: v || null })}
          />
          <KeyRow
            label={t.key}
            hint={t.keyHint}
            hasKey={data.hasKey}
            status={data.hasKey ? undefined : t.keyNone}
            onSave={(key) => save.mutate({ apiKey: key })}
          />
        </>
      )}
      {save.isError && (
        <ErrorText>
          {save.error instanceof ApiError && save.error.code === 'invalid_base_url' ? t.invalidUrl : t.failed}
        </ErrorText>
      )}
    </Group>
  );
}

function OrgDialog({ org, onClose }: { org?: ChatAdminOrg; onClose: () => void }) {
  const g = tc.admin;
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

/** What a refused `chatAdmin.setMember` says. */
function addressError(err: unknown): string {
  const g = tc.admin;
  if (err instanceof ApiError) {
    if (err.code === 'chat_other_org') return g.otherOrg;
    if (err.code === 'chat_email_taken') return g.emailTaken;
    if (err.code === 'chat_email_invalid') return g.emailInvalid;
  }
  return g.failed;
}

/** The mail address of a member: the one the others' mails are told by (specs/api/chat-decorations.md). */
function AddressDialog({
  orgId,
  member,
  onClose,
}: {
  orgId: string;
  member: ChatAdminMember;
  onClose: () => void;
}) {
  const g = tc.admin;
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
    onError: (err) => setError(addressError(err)),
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
  const g = tc.admin;
  const refresh = useRefresh();
  const users = useAdminUsers('');
  const all = users.data?.pages.flatMap((p) => p.users) ?? [];
  const free = all.filter((u) => !taken.has(u.id));
  const [userId, setUserId] = useState('');
  const [role, setRole] = useState<ChatRole>('member');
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
    onError: (err) => setError(addressError(err)),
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
            <Select
              aria-label={g.pickUser}
              value={picked}
              options={free.map((u) => ({ value: u.id, label: u.username }))}
              onChange={(v) => {
                setUserId(v);
                setError(null);
              }}
            />
          </Row>
          <Row label={g.role}>
            <Select
              aria-label={g.role}
              value={role}
              options={(['member', 'admin'] as const).map((r) => ({ value: r, label: g.roles[r] }))}
              onChange={setRole}
            />
          </Row>
          <Field label={g.email} type="email" value={email} onChange={setEmail} hint={g.emailHint} />
        </>
      )}
    </FormDialog>
  );
}

function Members({ org }: { org: ChatAdminOrg }) {
  const g = tc.admin;
  const members = useOrgMembers(org.id);
  const refresh = useRefresh();
  const [adding, setAdding] = useState(false);
  const [addressOf, setAddressOf] = useState<ChatAdminMember | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setRole = useMutation({
    mutationFn: (v: { userId: string; role: ChatRole }) =>
      api.call(route('chatAdmin.setMember'), {
        params: { id: org.id, userId: v.userId },
        body: { role: v.role },
      }),
    onSuccess: refresh,
    onError: () => setError(g.failed),
  });
  const remove = useMutation({
    mutationFn: (userId: string) =>
      api.call(route('chatAdmin.removeMember'), { params: { id: org.id, userId } }),
    onSuccess: refresh,
    onError: () => setError(g.failed),
  });
  const rows = members.data?.members ?? [];
  return (
    <Group
      title={`${g.members} · ${org.name}`}
      action={<TextButton onPress={() => setAdding(true)}>{g.addMember}</TextButton>}
      wide
    >
      {error && <ErrorText>{error}</ErrorText>}
      {members.isPending ? (
        <Loading />
      ) : rows.length === 0 ? (
        <Empty>{g.noMembers}</Empty>
      ) : (
        <List label={g.members}>
          {rows.map((m) => {
            const name = m.displayName ?? m.username;
            return (
              <li key={m.userId}>
                <Row label={name} hint={m.email ? `@${m.username} · ${m.email}` : `@${m.username}`}>
                  <Select
                    aria-label={g.roleLabel(name)}
                    value={m.role}
                    options={(['member', 'admin'] as const).map((r) => ({ value: r, label: g.roles[r] }))}
                    onChange={(role) => setRole.mutate({ userId: m.userId, role })}
                  />
                  <TextButton aria-label={g.emailLabel(name)} onPress={() => setAddressOf(m)}>
                    {g.email}
                  </TextButton>
                  <TextButton danger aria-label={g.removeLabel(name)} onPress={() => remove.mutate(m.userId)}>
                    {g.remove}
                  </TextButton>
                </Row>
              </li>
            );
          })}
        </List>
      )}
      {addressOf && <AddressDialog orgId={org.id} member={addressOf} onClose={() => setAddressOf(null)} />}
      {adding && (
        <AddMemberDialog
          orgId={org.id}
          taken={new Set(rows.map((m) => m.userId))}
          onClose={() => setAdding(false)}
        />
      )}
    </Group>
  );
}

export function ChatSection({ onForbidden }: { onForbidden: () => void }) {
  const g = tc.admin;
  const orgs = useOrgs();
  const refresh = useRefresh();
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<ChatAdminOrg | null>(null);
  const [deleting, setDeleting] = useState<ChatAdminOrg | null>(null);
  const del = useMutation({
    mutationFn: (id: string) => api.call(route('chatAdmin.deleteOrg'), { params: { id } }),
    onSuccess: () => {
      refresh();
      setDeleting(null);
    },
  });
  useEffect(() => {
    if (isForbidden(orgs.error)) onForbidden();
  }, [orgs.error, onForbidden]);
  const list = orgs.data?.orgs ?? [];
  const current = list.find((o) => o.id === selected) ?? list[0];
  return (
    <Grid>
      <Group
        title={g.orgs}
        action={<TextButton onPress={() => setCreating(true)}>{g.newOrg}</TextButton>}
        wide
      >
        {orgs.isPending ? (
          <Loading />
        ) : orgs.isError ? (
          isForbidden(orgs.error) ? null : (
            <ErrorText>{k.loadError}</ErrorText>
          )
        ) : list.length === 0 ? (
          <Empty>{g.noOrgs}</Empty>
        ) : (
          <List label={g.orgs}>
            {list.map((o) => (
              <li key={o.id}>
                <Row label={o.name} hint={g.memberCount(o.memberCount)}>
                  <TextButton
                    aria-pressed={current?.id === o.id}
                    aria-label={`${g.members} · ${o.name}`}
                    onPress={() => setSelected(o.id)}
                  >
                    {g.members}
                  </TextButton>
                  <RowMenu
                    label={k.more(o.name)}
                    actions={[
                      { id: 'rename', label: g.rename, onAction: () => setRenaming(o) },
                      { id: 'delete', label: g.delete, danger: true, onAction: () => setDeleting(o) },
                    ]}
                  />
                </Row>
              </li>
            ))}
          </List>
        )}
      </Group>
      {current && <Members key={current.id} org={current} />}
      <GifKey />
      <TranscriptionModel />
      {creating && <OrgDialog onClose={() => setCreating(false)} />}
      {renaming && <OrgDialog org={renaming} onClose={() => setRenaming(null)} />}
      <ConfirmDialog
        open={!!deleting}
        title={g.delete}
        body={g.deleteConfirm(deleting?.name ?? '')}
        confirmLabel={tc.delete}
        pending={del.isPending}
        error={del.error ? g.failed : null}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && del.mutate(deleting.id)}
      />
    </Grid>
  );
}
