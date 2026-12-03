// The lock screen (`locked` in `auth.me`, or a 423 from any call). The app stays mounted behind it, hidden,
// so what was open comes back after the PIN.
import { ApiError, route, SessionExpiredError } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { api, type Me } from '../../app/api.ts';
import s from './Auth.module.css';
import { AuthPage, Field, Form, FormAlert } from './AuthLayout.tsx';
import { useSignOut } from './queries.ts';
import { a } from './strings.ts';

export function LockScreen({ user }: { user: Me | undefined }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const router = useRouter();
  const signOut = useSignOut();
  const hasPin = user?.hasLockPin !== false;

  const unlock = useMutation({
    mutationFn: () => api.call(route('auth.unlock'), { body: { pin } }),
    onSuccess: () => {
      queryClient.setQueryData<{ user: Me }>(['auth.me'], (old) =>
        old ? { user: { ...old.user, locked: false } } : old,
      );
      // Everything that failed with 423 behind the lock loads again.
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth.me' });
    },
    onError: async (err) => {
      setPin('');
      const body = err instanceof ApiError ? (err.body as { signedOut?: unknown } | undefined) : undefined;
      // The fifth wrong PIN ends the session; a 401 that is not about the PIN means it was already gone.
      if (err instanceof SessionExpiredError && (body?.signedOut === true || !/pin/i.test(err.message))) {
        const redirect = router.state.location.href;
        queryClient.clear();
        await router.navigate({
          to: '/login',
          search: { notice: body?.signedOut === true ? 'lockedOut' : 'expired', redirect },
          replace: true,
        });
        return;
      }
      setError(
        err instanceof ApiError && err.status === 401
          ? a.errors.pin
          : err instanceof ApiError && err.status === 400
            ? a.errors.required
            : a.errors.server,
      );
    },
  });

  const submit = () => {
    if (pin === '') {
      setError(a.errors.required);
      return;
    }
    setError(null);
    unlock.mutate();
  };

  const name = user ? (user.displayName ?? user.username) : null;
  return (
    <AuthPage title={a.lock.title} hint={hasPin ? a.lock.hint : a.lock.noPin}>
      {name ? <p className={s.secret}>{a.lock.who(name)}</p> : null}
      {hasPin ? (
        <Form onSubmit={submit}>
          <Field
            label={a.lock.pin}
            name="pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            autoFocus
            invalid={!!error}
            className={s.code}
          />
          <FormAlert message={error} />
          <Button type="submit" variant="primary" className={s.submit} isDisabled={unlock.isPending}>
            {a.lock.submit}
          </Button>
        </Form>
      ) : null}
      <div className={s.actions}>
        <Button className={s.wide} onPress={() => void signOut()}>
          {a.lock.signOut}
        </Button>
      </div>
    </AuthPage>
  );
}
