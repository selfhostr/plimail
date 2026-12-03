// `/register`: open when the server takes new accounts (always for the first one) or with an invitation
// link (`/register?invite=`, whose token the router moves into the history entry).
import { ApiError, route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useMutation } from '@tanstack/react-query';
import { Link, useRouterState } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import s from './Auth.module.css';
import { AuthPage, Field, Form, FormAlert, Links } from './AuthLayout.tsx';
import { passwordProblem, registerError } from './errors.ts';
import { useFinishSignIn, useInvite, useRegistrationStatus } from './queries.ts';
import { stateToken } from './session.ts';
import { a } from './strings.ts';

export function RegisterPage() {
  const invite = useRouterState({ select: (st) => stateToken(st.location.state, 'invite') });
  const status = useRegistrationStatus();
  const inviteInfo = useInvite(invite);

  if (status.isPending || (invite && inviteInfo.isPending))
    return <AuthPage title={a.register.title}>{null}</AuthPage>;

  const badInvite = !!invite && inviteInfo.error instanceof ApiError && inviteInfo.error.status === 404;
  const open = status.data?.open === true && status.data.internalAuthDisabled !== true;
  if (badInvite || (!open && !invite)) {
    return (
      <AuthPage
        title={a.register.closedTitle}
        hint={badInvite ? a.register.badInvite : a.register.closedHint}
      >
        <Links>
          <Link to="/login">{a.backToLogin}</Link>
        </Links>
      </AuthPage>
    );
  }
  return <RegisterForm invite={invite} inviteEmail={inviteInfo.data?.email} />;
}

function RegisterForm({ invite, inviteEmail }: { invite?: string; inviteEmail?: string }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const finish = useFinishSignIn();

  const register = useMutation({
    mutationFn: () =>
      api.call(route('auth.register'), {
        body: { username: username.trim(), password, ...(invite ? { inviteToken: invite } : {}) },
      }),
    onSuccess: () => void finish(),
    onError: (err) => setError(registerError(err)),
  });

  const submit = () => {
    if (username.trim() === '') {
      setError(a.errors.required);
      return;
    }
    const problem = passwordProblem(password, confirm);
    setError(problem);
    if (!problem) register.mutate();
  };

  return (
    <AuthPage
      title={a.register.title}
      hint={inviteEmail ? a.register.inviteFor(inviteEmail) : a.register.hint}
    >
      <Form onSubmit={submit}>
        <Field
          label={a.username}
          name="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          maxLength={120}
        />
        <Field
          label={a.password}
          name="new-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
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
        <Button type="submit" variant="primary" className={s.submit} isDisabled={register.isPending}>
          {a.register.submit}
        </Button>
      </Form>
      <Links>
        {a.register.haveAccount} <Link to="/login">{a.login.submit}</Link>
      </Links>
    </AuthPage>
  );
}
