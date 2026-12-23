import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { type Account, api, useAccounts } from '../../app/api.ts';
import { Select, Toggle } from '../Controls.tsx';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Grid,
  Group,
  kit,
  List,
  Loading,
  Note,
  Row,
  RowMenu,
  Status,
  Swatch,
  TextButton,
} from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { shownImages } from './images.ts';
import { hasUneditableContent, plainPreview } from './preview.ts';
import { SignatureEditor } from './SignatureEditor.tsx';
import s from './Signatures.module.css';
import { sg } from './strings.ts';
import { TemplatesGroup } from './TemplatesGroup.tsx';
import { SignatureThumbs } from './Thumbs.tsx';

type Sig = { id: string; name: string; html: string };
type Dialog =
  | { kind: 'new' }
  | { kind: 'edit'; sig: Sig }
  | { kind: 'rename'; sig: Sig }
  | { kind: 'delete'; sig: Sig }
  | null;

function useSignatures() {
  return useQuery({
    queryKey: ['signatures.list'],
    queryFn: ({ signal }) => api.call(route('signatures.list'), {}, { signal }),
  });
}

/** Who uses a signature: the accounts, then the identities, as « Perso » and « moi@perso.test ». */
function usersOf(id: string, accounts: readonly Account[]): string[] {
  const out: string[] = [];
  for (const a of accounts) {
    if (a.signature_id === id) out.push(a.name);
    for (const al of a.aliases) if (al.signature_id === id) out.push(al.email);
  }
  return out;
}

function errorText(err: unknown): string {
  return (err as { status?: number })?.status === 409 ? sg.limit : k.saveError;
}

export function SignaturesSection() {
  const sigs = useSignatures();
  const accounts = useAccounts();
  const [dialog, setDialog] = useState<Dialog>(null);
  const close = () => setDialog(null);

  return (
    <>
      <Grid>
        <Group
          title={sg.library}
          action={<TextButton onPress={() => setDialog({ kind: 'new' })}>{sg.newSignature}</TextButton>}
        >
          {sigs.isPending ? (
            <Loading />
          ) : sigs.isError ? (
            <ErrorText>{k.loadError}</ErrorText>
          ) : sigs.data.length === 0 ? (
            <Empty>{sg.empty}</Empty>
          ) : (
            <List label={sg.listLabel}>
              {sigs.data.map((sig) => {
                const users = usersOf(sig.id, accounts.data ?? []);
                return (
                  <li key={sig.id}>
                    <Row
                      label={sig.name}
                      hint={
                        <>
                          {plainPreview(sig.html) || (shownImages(sig.html).length ? '' : sg.emptyPreview)}{' '}
                          <SignatureThumbs html={sig.html} />
                        </>
                      }
                    >
                      <Status tone="muted" text>
                        {users.length ? sg.usedBy(users.length) : sg.unused}
                      </Status>
                      <RowMenu
                        label={sg.menu(sig.name)}
                        actions={[
                          { id: 'edit', label: sg.edit, onAction: () => setDialog({ kind: 'edit', sig }) },
                          {
                            id: 'rename',
                            label: sg.rename,
                            onAction: () => setDialog({ kind: 'rename', sig }),
                          },
                          {
                            id: 'remove',
                            label: sg.remove,
                            danger: true,
                            onAction: () => setDialog({ kind: 'delete', sig }),
                          },
                        ]}
                      />
                    </Row>
                  </li>
                );
              })}
            </List>
          )}
        </Group>
        <Assignments accounts={accounts} sigs={sigs.data ?? []} />
        <TemplatesGroup />
      </Grid>
      {dialog?.kind === 'new' && <SignatureForm key="new" mode="new" onClose={close} />}
      {dialog?.kind === 'edit' && (
        <SignatureForm key={dialog.sig.id} mode="edit" sig={dialog.sig} onClose={close} />
      )}
      {dialog?.kind === 'rename' && (
        <SignatureForm key={dialog.sig.id} mode="rename" sig={dialog.sig} onClose={close} />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteDialog sig={dialog.sig} users={usersOf(dialog.sig.id, accounts.data ?? [])} onClose={close} />
      )}
    </>
  );
}

/** Create, edit (name and content) or rename (name only). Closed from outside, so it remounts per open. */
function SignatureForm({
  mode,
  sig,
  onClose,
}: {
  mode: 'new' | 'edit' | 'rename';
  sig?: Sig;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(sig?.name ?? '');
  const [html, setHtml] = useState(sig?.html ?? '');
  const save = useMutation({
    mutationFn: () => {
      const body = mode === 'rename' ? { name: name.trim() } : { name: name.trim(), html };
      return sig
        ? api.call(route('signatures.update'), { params: { id: sig.id }, body })
        : api.call(route('signatures.create'), { body });
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['signatures.list'] });
      // An edit of the content rewrites the copy kept on each account and identity.
      await qc.invalidateQueries({ queryKey: ['accounts.list'] });
      onClose();
    },
  });
  const title = mode === 'new' ? sg.createTitle : mode === 'edit' ? sg.editTitle : sg.renameTitle;
  return (
    <FormDialog
      open
      title={title}
      submitLabel={mode === 'new' ? sg.create : k.save}
      pending={save.isPending}
      canSubmit={name.trim() !== ''}
      error={save.isError ? errorText(save.error) : null}
      onSubmit={() => save.mutate()}
      onClose={onClose}
    >
      <Field label={sg.name} value={name} onChange={setName} placeholder={sg.namePlaceholder} autoFocus />
      {mode !== 'rename' && (
        <div className={s.editor}>
          <span className={s.editorLabel}>{sg.contentLabel}</span>
          {mode === 'edit' && hasUneditableContent(sig?.html ?? '') && <Note>{sg.lossy}</Note>}
          <SignatureEditor html={html} onChange={setHtml} />
        </div>
      )}
    </FormDialog>
  );
}

function DeleteDialog({ sig, users, onClose }: { sig: Sig; users: string[]; onClose: () => void }) {
  const qc = useQueryClient();
  const del = useMutation({
    mutationFn: () => api.call(route('signatures.delete'), { params: { id: sig.id } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['signatures.list'] });
      await qc.invalidateQueries({ queryKey: ['accounts.list'] });
      onClose();
    },
  });
  return (
    <ConfirmDialog
      open
      title={sg.deleteTitle(sig.name)}
      body={sg.deleteBody(users)}
      confirmLabel={sg.deleteConfirm}
      pending={del.isPending}
      error={del.isError ? k.saveError : null}
      onConfirm={() => del.mutate()}
      onCancel={onClose}
    />
  );
}

const hasSignature = (a: Account) => !!a.signature_id || a.aliases.some((al) => al.signature_id);

function Assignments({ accounts, sigs }: { accounts: ReturnType<typeof useAccounts>; sigs: readonly Sig[] }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const toggle = useMutation({
    mutationFn: (v: { id: string; enabled: boolean }) =>
      api.call(route('accounts.update'), { params: { id: v.id }, body: { signature_enabled: v.enabled } }),
    onMutate: () => setError(null),
    onError: () => setError(sg.toggleError),
    onSettled: () => qc.invalidateQueries({ queryKey: ['accounts.list'] }),
  });
  const assign = useMutation({
    mutationFn: (v: { accountId: string; aliasId?: string; signatureId: string | null }) =>
      api.call(route('signatures.assign'), { body: v }),
    onMutate: () => setError(null),
    onError: () => setError(sg.assignError),
    onSettled: () => qc.invalidateQueries({ queryKey: ['accounts.list'] }),
  });
  /** The first signature of an account is chosen to be used: its switch, until then out of sight, comes on with it. */
  const choose = (a: Account, signatureId: string | null, aliasId?: string) =>
    assign.mutate(
      { accountId: a.id, ...(aliasId && { aliasId }), signatureId },
      {
        onSuccess: () => {
          if (signatureId && !hasSignature(a) && a.signature_enabled === false)
            toggle.mutate({ id: a.id, enabled: true });
        },
      },
    );
  const options = (none: string) => [
    { value: '', label: none },
    ...sigs.map((x) => ({ value: x.id, label: x.name })),
  ];

  return (
    <Group title={sg.assignments}>
      {accounts.isPending ? (
        <Loading />
      ) : accounts.isError ? (
        <ErrorText>{k.loadError}</ErrorText>
      ) : accounts.data.length === 0 ? (
        <Empty>{sg.noAccounts}</Empty>
      ) : (
        accounts.data.map((a) => (
          <fieldset key={a.id} aria-label={a.name} className={`${kit.flush} ${s.account}`}>
            <Row label={a.name} hint={a.email_address} lead={<Swatch color={a.color} />}>
              <Select
                aria-label={sg.accountSignature(a.name)}
                value={a.signature_id ?? ''}
                options={options(sg.none)}
                onChange={(v) => choose(a, v || null)}
              />
            </Row>
            {/* Nothing to switch while the account has no signature. */}
            {hasSignature(a) && (
              <Row label={sg.addSignature}>
                <Toggle
                  aria-label={sg.addSignatureLabel(a.name)}
                  checked={a.signature_enabled}
                  onChange={(enabled) => toggle.mutate({ id: a.id, enabled })}
                />
              </Row>
            )}
            {a.aliases.map((al) => (
              <div key={al.id} className={s.alias}>
                <Row label={al.email} hint={sg.identity}>
                  <Select
                    aria-label={sg.aliasSignature(al.email)}
                    value={al.signature_id ?? ''}
                    options={options(sg.likeAccount)}
                    onChange={(v) => choose(a, v || null, al.id)}
                  />
                </Row>
              </div>
            ))}
          </fieldset>
        ))
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </Group>
  );
}
