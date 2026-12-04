// `/login`: password (then the second factor the server asks for) or passkey. After sign-in, the page the
// user was on before the session expired, from `?redirect=`.
import { route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { SignedInUsers } from '../../shell/AccountSwitcher.tsx';
import s from './Auth.module.css';
import { AuthPage, Field, Form, FormAlert, Links, Notice } from './AuthLayout.tsx';
import { loginError, passkeyError } from './errors.ts';
import { IconKey } from './icons.tsx';
import { getAssertion, passkeysSupported } from './passkey.ts';
import { useFinishSignIn, usePasskeyStatus, useRegistrationStatus } from './queries.ts';
import { type Challenge, SecondFactor } from './SecondFactor.tsx';
import type { LoginSearch } from './session.ts';
import { a } from './strings.ts';

export function LoginPage({ search }: { search: LoginSearch }) {
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const finish = useFinishSignIn();
  const signedIn = () => void finish(search.redirect);

  if (challenge) {
    return (
      <SecondFactor
        challenge={challenge}
        onSignedIn={signedIn}
        onRestart={(message) => {
          setChallenge(null);
          setError(message || null);
        }}
      />
    );
  }
  return (
    <PasswordStep
      search={search}
      error={error}
      setError={setError}
      onChallenge={setChallenge}
      onSignedIn={signedIn}
    />
  );
}

function PasswordStep({
  search,
  error,
  setError,
  onChallenge,
  onSignedIn,
}: {
  search: LoginSearch;
  error: string | null;
  setError: (message: string | null) => void;
  onChallenge: (c: Challenge) => void;
  onSignedIn: () => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [invalid, setInvalid] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const registration = useRegistrationStatus();
  const passkeys = usePasskeyStatus();

  const login = useMutation({
    mutationFn: () => api.call(route('auth.login'), { body: { username: username.trim(), password } }),
    onSuccess: (r) => {
      setPassword('');
      if ('user' in r) onSignedIn();
      else if ('requiresTOTP' in r) onChallenge({ kind: 'totp', deviceTrust: r.deviceTrustAvailable });
      else if ('requiresEmailOTP' in r) {
        onChallenge({ kind: 'email', emailHint: r.emailHint, deviceTrust: r.deviceTrustAvailable });
      } else onChallenge({ kind: 'enroll' });
    },
    onError: (err) => {
      const e = loginError(err);
      setError(e.message);
      setInvalid(e.message === a.errors.credentials);
      setPassword('');
      passwordRef.current?.focus();
    },
  });

  const passkey = useMutation({
    mutationFn: async () => {
      const { options } = await api.call(route('passkeys.loginOptions'));
      const response = await getAssertion(options);
      return api.call(route('passkeys.loginVerify'), { body: { response } });
    },
    onSuccess: () => onSignedIn(),
    onError: (err) => setError(passkeyError(err)),
  });

  const submit = () => {
    if (username.trim() === '' || password === '') {
      setInvalid(true);
      setError(a.errors.required);
      return;
    }
    setError(null);
    setInvalid(false);
    login.mutate();
  };

  const passwordOff = registration.data?.internalAuthDisabled === true;
  const showPasskey = !passwordOff && passkeys.data?.available === true && passkeysSupported();
  const busy = login.isPending || passkey.isPending;

  return (
    <AuthPage title={a.login.title} hint={a.login.hint}>
      {search.notice ? <Notice>{a.notice[search.notice]}</Notice> : null}
      <SignedInUsers />
      {passwordOff ? (
        <Notice>{a.login.passwordOff}</Notice>
      ) : (
        <Form onSubmit={submit}>
          <Field
            label={a.username}
            name="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username webauthn"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            invalid={invalid}
          />
          <Field
            ref={passwordRef}
            label={a.password}
            name="password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            invalid={invalid}
          />
          <Link to="/forgot" className={`${s.inline} ${s.forgot}`}>
            {a.login.forgot}
          </Link>
          <FormAlert message={error} />
          <Button type="submit" variant="primary" className={s.submit} isDisabled={busy}>
            {a.login.submit}
          </Button>
        </Form>
      )}
      {showPasskey ? (
        <>
          <p className={s.divider}>{a.login.or}</p>
          <Button className={s.wide} icon={<IconKey />} isDisabled={busy} onPress={() => passkey.mutate()}>
            {a.login.passkey}
          </Button>
        </>
      ) : null}
      {registration.data?.open && !passwordOff ? (
        <Links>
          {a.login.noAccount} <Link to="/register">{a.login.register}</Link>
        </Links>
      ) : null}
    </AuthPage>
  );
}
