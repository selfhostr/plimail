// Account recovery: `/forgot` asks for a reset link at the recovery address, `/reset` sets the new password
// from that link (`/?reset_token=`, moved by the router into the history entry, out of the address bar).
import { route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useMutation } from '@tanstack/react-query';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import s from './Auth.module.css';
import { AuthPage, Field, Form, FormAlert, Links, Notice } from './AuthLayout.tsx';
import { forgotError, passwordProblem, resetError } from './errors.ts';
import { stateToken } from './session.ts';
import { a } from './strings.ts';

export function ForgotPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const forgot = useMutation({
    mutationFn: () => api.call(route('auth.forgotPassword'), { body: { email: email.trim() } }),
    onError: (err) => setError(forgotError(err)),
  });

  const submit = () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setError(a.errors.email);
      return;
    }
    setError(null);
    forgot.mutate();
  };

  return (
    <AuthPage title={a.forgot.title} hint={a.forgot.hint}>
      {forgot.isSuccess ? (
        <Notice>{a.forgot.sent}</Notice>
      ) : (
        <Form onSubmit={submit}>
          <Field
            label={a.forgot.email}
            name="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            autoFocus
            invalid={!!error}
          />
          <FormAlert message={error} />
          <Button type="submit" variant="primary" className={s.submit} isDisabled={forgot.isPending}>
            {a.forgot.submit}
          </Button>
        </Form>
      )}
      <Links>
        <span>{a.forgot.noEmail}</span>
        <Link to="/login">{a.backToLogin}</Link>
      </Links>
    </AuthPage>
  );
}

export function ResetPage() {
  const token = useRouterState({ select: (st) => stateToken(st.location.state, 'resetToken') });
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [dead, setDead] = useState(false);

  const reset = useMutation({
    mutationFn: () => api.call(route('auth.resetPassword'), { body: { token: token ?? '', password } }),
    // `replace`: the history entry that holds the token is dropped.
    onSuccess: () => void router.navigate({ to: '/login', search: { notice: 'reset' }, replace: true }),
    onError: (err) => {
      const message = resetError(err);
      setError(message);
      setDead(message === a.errors.resetLink);
    },
  });

  if (!token || dead) {
    return (
      <AuthPage title={a.reset.title} hint={dead ? a.errors.resetLink : a.reset.missing}>
        <Links>
          <Link to="/forgot">{a.reset.askAgain}</Link>
          <Link to="/login">{a.backToLogin}</Link>
        </Links>
      </AuthPage>
    );
  }

  const submit = () => {
    const problem = passwordProblem(password, confirm);
    setError(problem);
    if (!problem) reset.mutate();
  };

  return (
    <AuthPage title={a.reset.title} hint={a.reset.hint}>
      <Form onSubmit={submit}>
        <Field
          label={a.newPassword}
          name="new-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          autoFocus
          hint={a.passwordHint}
        />
        <Field
          label={a.confirmPassword}
          name="confirm-password"
          type="password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          autoComplete="new-password"
        />
        <FormAlert message={error} />
        <Button type="submit" variant="primary" className={s.submit} isDisabled={reset.isPending}>
          {a.reset.submit}
        </Button>
      </Form>
    </AuthPage>
  );
}
