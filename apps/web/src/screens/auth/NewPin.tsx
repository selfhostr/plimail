// After "Code oublié ?" on the lock screen: the user signed out, signed in again, and now chooses a new PIN
// without the old one. The server allows that only in the 10 minutes after a full sign-in (`auth.setLockPin`
// without `currentPin`), so it is offered here, right after the sign-in, before the app opens.
import { ApiError, route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import s from './Auth.module.css';
import { AuthPage, Field, Form, FormAlert } from './AuthLayout.tsx';
import { a } from './strings.ts';

const PIN_RE = /^\d{4,6}$/;

function pinError(err: unknown): string {
  if (err instanceof ApiError && err.status === 403) return a.newPin.expired;
  if (err instanceof ApiError && err.status === 400) return a.newPin.format;
  return a.errors.server;
}

export function NewPinStep({ onDone }: { onDone: () => void }) {
  const queryClient = useQueryClient();
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (next: string) => api.call(route('auth.setLockPin'), { body: { pin: next } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['auth.me'] });
      onDone();
    },
    onError: (err) => setError(pinError(err)),
  });

  const submit = () => {
    if (!PIN_RE.test(pin)) {
      setError(a.newPin.format);
      return;
    }
    if (again !== pin) {
      setError(a.newPin.mismatch);
      return;
    }
    setError(null);
    save.mutate(pin);
  };

  return (
    <AuthPage title={a.newPin.title} hint={a.newPin.hint}>
      <Form onSubmit={submit}>
        <Field
          label={a.newPin.pin}
          name="pin"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          autoFocus
          invalid={!!error && error !== a.newPin.mismatch}
        />
        <Field
          label={a.newPin.confirm}
          name="pin-again"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          value={again}
          onChange={(e) => setAgain(e.target.value.replace(/\D/g, ''))}
          invalid={error === a.newPin.mismatch}
        />
        <FormAlert message={error} />
        <Button type="submit" variant="primary" className={s.submit} isDisabled={save.isPending}>
          {a.newPin.submit}
        </Button>
      </Form>
      <div className={s.actions}>
        <button type="button" className={s.linkButton} onClick={onDone}>
          {a.newPin.later}
        </button>
      </div>
    </AuthPage>
  );
}
