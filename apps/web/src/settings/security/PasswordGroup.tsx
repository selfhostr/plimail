import { route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { plainMessage } from '../../app/plain/plain.ts';
import { ConfirmDialog, Field, FormDialog, Note, Row, TextButton } from '../kit/Kit.tsx';
import { codeOf, statusOf } from './errors.ts';
import { sec } from './strings.ts';

const p = sec.password;

function passwordError(err: unknown): string {
  const code = codeOf(err);
  if (code === 'wrong_password') return p.errors.wrong_password;
  if (code === 'password_changed') return p.errors.password_changed;
  if (code === 'no_password') return p.errors.no_password;
  if (code === 'rate_limited' || statusOf(err) === 429) return p.errors.rate_limited;
  return (statusOf(err) === 400 && err instanceof Error ? plainMessage(err.message) : null) ?? p.errors.other;
}

type Passkey = { id: string; name: string };

/** After the change: a passkey opens the account without the password, so the person sees theirs and may drop them. */
function PasskeysDialog({
  passkeys,
  password,
  onClose,
}: {
  passkeys: Passkey[];
  password: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: async () => {
      for (const { id } of passkeys) {
        await api.call(route('passkeys.remove'), { params: { id }, body: { password } }).catch((err) => {
          // Already gone: from an earlier try, or from another device.
          if (statusOf(err) !== 404) throw err;
        });
      }
    },
    onSuccess: onClose,
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['passkeys.list'] }),
  });
  return (
    <ConfirmDialog
      open
      title={p.passkeysTitle}
      body={p.passkeysBody}
      confirmLabel={p.passkeysRemove}
      cancelLabel={p.passkeysKeep}
      pending={remove.isPending}
      error={remove.isError ? p.passkeysError : null}
      onConfirm={() => remove.mutate()}
      onCancel={onClose}
    >
      <ul>
        {passkeys.map(({ id, name }) => (
          <li key={id}>{name}</li>
        ))}
      </ul>
    </ConfirmDialog>
  );
}

function ChangePasswordDialog({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (password: string) => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const change = useMutation({
    mutationFn: () =>
      api.call(route('auth.changePassword'), { body: { currentPassword: current, newPassword: next } }),
    onSuccess: () => onDone(next),
  });
  const mismatch = again !== '' && again !== next;
  return (
    <FormDialog
      open
      title={p.dialog}
      intro={p.hint}
      submitLabel={p.submit}
      pending={change.isPending}
      canSubmit={current !== '' && next !== '' && again === next}
      error={change.isError ? passwordError(change.error) : null}
      onSubmit={() => change.mutate()}
      onClose={onClose}
    >
      <Field
        label={p.current}
        type="password"
        autoComplete="current-password"
        value={current}
        onChange={setCurrent}
        autoFocus
      />
      <Field label={p.next} type="password" autoComplete="new-password" value={next} onChange={setNext} />
      <Field
        label={p.confirm}
        type="password"
        autoComplete="new-password"
        value={again}
        onChange={setAgain}
        error={mismatch ? p.mismatch : null}
      />
    </FormDialog>
  );
}

export function PasswordRows({ hasPassword }: { hasPassword: boolean }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  const [keys, setKeys] = useState<{ passkeys: Passkey[]; password: string } | null>(null);
  const queryClient = useQueryClient();
  const showPasskeys = (password: string) =>
    queryClient
      .fetchQuery({
        queryKey: ['passkeys.list'],
        queryFn: ({ signal }) => api.call(route('passkeys.list'), {}, { signal }),
        staleTime: 0,
      })
      .then(
        ({ passkeys }) => passkeys.length > 0 && setKeys({ passkeys, password }),
        // The list is on the same page, with its own error.
        () => undefined,
      );
  return (
    <>
      <Row label={p.label} hint={hasPassword ? undefined : p.none}>
        {hasPassword && (
          <TextButton
            onPress={() => {
              setDone(false);
              setOpen(true);
            }}
          >
            {p.change}
          </TextButton>
        )}
      </Row>
      <div role="status" className={done ? undefined : 'sr-only'}>
        {done && <Note>{p.done}</Note>}
      </div>
      {open && (
        <ChangePasswordDialog
          onClose={() => setOpen(false)}
          onDone={(password) => {
            setOpen(false);
            setDone(true);
            void showPasskeys(password);
          }}
        />
      )}
      {keys && <PasskeysDialog {...keys} onClose={() => setKeys(null)} />}
    </>
  );
}
