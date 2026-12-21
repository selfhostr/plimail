import { route } from '@plimail/client';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { Field, FormDialog, Note, Row, TextButton } from '../kit/Kit.tsx';
import { StateDot } from './StateDot.tsx';
import { codeOf, statusOf } from './errors.ts';
import { sec } from './strings.ts';

const p = sec.password;

function passwordError(err: unknown): string {
  const code = codeOf(err);
  if (code === 'wrong_password') return p.errors.wrong_password;
  if (code === 'password_changed') return p.errors.password_changed;
  if (code === 'no_password') return p.errors.no_password;
  if (code === 'rate_limited' || statusOf(err) === 429) return p.errors.rate_limited;
  if (statusOf(err) === 400 && err instanceof Error) return p.errors.policy(err.message);
  return p.errors.other;
}

function ChangePasswordDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const change = useMutation({
    mutationFn: () =>
      api.call(route('auth.changePassword'), { body: { currentPassword: current, newPassword: next } }),
    onSuccess: onDone,
  });
  const mismatch = again !== '' && again !== next;
  return (
    <FormDialog
      open
      title={p.dialog}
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
  return (
    <>
      <Row label={p.label} info={hasPassword ? p.hint : undefined}>
        {hasPassword ? (
          <TextButton
            onPress={() => {
              setDone(false);
              setOpen(true);
            }}
          >
            {p.change}
          </TextButton>
        ) : (
          <StateDot tone="muted" label={p.none} />
        )}
      </Row>
      <div role="status">{done && <Note>{p.done}</Note>}</div>
      {open && (
        <ChangePasswordDialog
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            setDone(true);
          }}
        />
      )}
    </>
  );
}
