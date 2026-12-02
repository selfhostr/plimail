import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Group,
  List,
  Loading,
  Note,
  Row,
  RowMenu,
  TextButton,
} from '../kit/Kit.tsx';
import { ago, k } from '../kit/strings.ts';
import { codeOf, isReauth, statusOf } from './errors.ts';
import { fullPasskeyOptionsRoute } from './proposedRoutes.ts';
import { sec } from './strings.ts';
import { webAuthn } from './webauthn.ts';

const t = sec.passkeys;
const e = t.errors;

type PasskeyItem = {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  backedUp: boolean;
};

/** What went wrong in the browser's ceremony, kept apart from the server's answers. */
class CeremonyError extends Error {
  readonly cancelled: boolean;
  constructor(cause: unknown) {
    super('webauthn');
    const name = (cause as { name?: string } | null)?.name;
    this.cancelled = name === 'NotAllowedError' || name === 'AbortError';
  }
}

function addError(err: unknown): string {
  if (err instanceof CeremonyError) return err.cancelled ? e.cancelled : e.browser;
  const status = statusOf(err);
  const code = codeOf(err);
  if (status === 429) return e.tooMany;
  if (status === 400 && isReauth(err)) return e.wrongPassword;
  if (code === 'noPassword') return e.noPassword;
  if (code === 'passwordLoginOff') return e.passwordLoginOff;
  if (code === 'unavailable') return e.unavailable;
  if (code === 'tooMany') return e.tooManyKeys;
  if (code === 'challenge') return e.challenge;
  if (code === 'rejected') return e.rejected;
  if (code === 'notAdded') return e.notAdded;
  return e.add;
}

function AddDialog({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const add = useMutation({
    mutationFn: async () => {
      const { options } = await api.call(fullPasskeyOptionsRoute, { body: { password } });
      let response: unknown;
      try {
        response = await webAuthn().create(options);
      } catch (cause) {
        throw new CeremonyError(cause);
      }
      return api.call(route('passkeys.registrationVerify'), {
        body: { response: response as Record<string, never>, name: name.trim() || t.defaultName },
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['passkeys.list'] });
      onClose();
    },
  });
  return (
    <FormDialog
      open
      title={t.addTitle}
      intro={t.addIntro}
      submitLabel={t.addSubmit}
      pending={add.isPending}
      canSubmit={password !== ''}
      error={add.isError ? addError(add.error) : null}
      onSubmit={() => add.mutate()}
      onClose={onClose}
    >
      <Field
        label={t.password}
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        autoFocus
      />
      <Field label={t.name} value={name} onChange={setName} placeholder={t.namePlaceholder} />
    </FormDialog>
  );
}

function RenameDialog({ passkey, onClose }: { passkey: PasskeyItem; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(passkey.name);
  const rename = useMutation({
    mutationFn: () =>
      api.call(route('passkeys.rename'), { params: { id: passkey.id }, body: { name: name.trim() } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['passkeys.list'] });
      onClose();
    },
  });
  return (
    <FormDialog
      open
      title={t.renameTitle}
      submitLabel={k.save}
      pending={rename.isPending}
      canSubmit={name.trim() !== ''}
      error={rename.isError ? (statusOf(rename.error) === 404 ? e.notFound : e.rename) : null}
      onSubmit={() => rename.mutate()}
      onClose={onClose}
    >
      <Field label={t.name} value={name} onChange={setName} autoFocus />
    </FormDialog>
  );
}

function RemoveDialog({ passkey, onClose }: { passkey: PasskeyItem; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const remove = useMutation({
    mutationFn: () => api.call(route('passkeys.remove'), { params: { id: passkey.id }, body: { password } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['passkeys.list'] });
      onClose();
    },
  });
  const status = statusOf(remove.error);
  return (
    <ConfirmDialog
      open
      title={t.removeTitle(passkey.name)}
      body={t.removeBody}
      confirmLabel={k.remove}
      pending={remove.isPending}
      canConfirm={password !== ''}
      error={
        !remove.isError
          ? null
          : status === 404
            ? e.notFound
            : status === 429
              ? e.tooMany
              : status === 400 && isReauth(remove.error)
                ? e.wrongPassword
                : codeOf(remove.error) === 'noPassword'
                  ? e.noPassword
                  : e.remove
      }
      onConfirm={() => remove.mutate()}
      onCancel={onClose}
    >
      <Field
        label={t.password}
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        autoFocus
      />
    </ConfirmDialog>
  );
}

function details(p: PasskeyItem): string {
  return [
    t.created(ago(p.createdAt) ?? ''),
    p.lastUsedAt ? t.lastUsed(ago(p.lastUsedAt) ?? '') : t.neverUsed,
    p.backedUp ? t.backedUp : t.notBackedUp,
  ].join(' · ');
}

export function PasskeysGroup({ hasPassword }: { hasPassword: boolean }) {
  const status = useQuery({
    queryKey: ['passkeys.status'],
    queryFn: ({ signal }) => api.call(route('passkeys.status'), {}, { signal }),
  });
  const list = useQuery({
    queryKey: ['passkeys.list'],
    queryFn: ({ signal }) => api.call(route('passkeys.list'), {}, { signal }),
  });
  const [dialog, setDialog] = useState<
    { kind: 'add' } | { kind: 'rename' | 'remove'; passkey: PasskeyItem } | null
  >(null);
  const close = () => setDialog(null);
  const available = status.data?.available === true;
  const browserOk = webAuthn().supported();
  const blocker =
    status.data && !status.data.available
      ? t.unavailable[status.data.reason]
      : !browserOk
        ? t.noBrowser
        : !hasPassword
          ? t.noPassword
          : null;
  return (
    <Group
      title={t.title}
      hint={t.hint}
      action={
        <TextButton
          isDisabled={!available || !browserOk || !hasPassword}
          onPress={() => setDialog({ kind: 'add' })}
        >
          {t.add}
        </TextButton>
      }
    >
      {blocker && <Note>{blocker}</Note>}
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : list.data.passkeys.length === 0 ? (
        <Empty>{t.empty}</Empty>
      ) : (
        <List label={t.listLabel}>
          {list.data.passkeys.map((p) => (
            <li key={p.id}>
              <Row label={p.name} hint={details(p)}>
                <RowMenu
                  label={k.more(p.name)}
                  actions={[
                    {
                      id: 'rename',
                      label: k.rename,
                      onAction: () => setDialog({ kind: 'rename', passkey: p }),
                    },
                    {
                      id: 'remove',
                      label: k.remove,
                      danger: true,
                      onAction: () => setDialog({ kind: 'remove', passkey: p }),
                    },
                  ]}
                />
              </Row>
            </li>
          ))}
        </List>
      )}
      {dialog?.kind === 'add' && <AddDialog onClose={close} />}
      {dialog?.kind === 'rename' && <RenameDialog passkey={dialog.passkey} onClose={close} />}
      {dialog?.kind === 'remove' && <RemoveDialog passkey={dialog.passkey} onClose={close} />}
    </Group>
  );
}
