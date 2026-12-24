// `/login`: password (then the second factor the server asks for) or passkey. After sign-in, the page the
// user was on before the session expired, from `?redirect=`.
import { route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { createError, isUnavailable } from '../../qr/errors.ts';
import { pkceSupported } from '../../qr/pkce.ts';
import { qr } from '../../qr/strings.ts';
import s from './Auth.module.css';
import { AuthPage, Field, Form, FormAlert, Links, Notice } from './AuthLayout.tsx';
import { loginError, passkeyError } from './errors.ts';
import { IconKey, IconPhone } from './icons.tsx';
import { NewPinStep } from './NewPin.tsx';
import { createLoginRequest, type LoginRequest, PhoneSignIn } from './PhoneSignIn.tsx';
import { getAssertion, passkeysSupported } from './passkey.ts';
import { useDeadSession, useFinishSignIn, usePasskeyStatus, useRegistrationStatus } from './queries.ts';
import { type Challenge, SecondFactor } from './SecondFactor.tsx';
import type { LoginSearch } from './session.ts';
import { a } from './strings.ts';

export function LoginPage({ search }: { search: LoginSearch }) {
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phone, setPhone] = useState<LoginRequest | null>(null);
  const [newPin, setNewPin] = useState(false);
  useDeadSession();
  const finish = useFinishSignIn();
  const done = () => void finish(search.redirect);
  // After "Code oublié ?": a sign-in with a credential lets the user choose a new PIN without the old one.
  const signedIn = search.notice === 'pinForgotten' ? () => setNewPin(true) : done;

  if (newPin) return <NewPinStep onDone={done} />;
  // A QR sign-in typed no credential here: the server would ask for the old PIN, so it goes straight in.
  if (phone) return <PhoneSignIn initial={phone} onSignedIn={done} onBack={() => setPhone(null)} />;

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
      onPhone={setPhone}
    />
  );
}

function PasswordStep({
  search,
  error,
  setError,
  onChallenge,
  onSignedIn,
  onPhone,
}: {
  search: LoginSearch;
  error: string | null;
  setError: (message: string | null) => void;
  onChallenge: (c: Challenge) => void;
  onSignedIn: () => void;
  onPhone: (request: LoginRequest) => void;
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

  // The sign-in request is made on click: a server without the routes answers 404, and the link then says so.
  const phone = useMutation({
    mutationFn: createLoginRequest,
    onSuccess: onPhone,
    onError: (err) => {
      if (isUnavailable(err)) setPhoneSoon(true);
      else setError(createError(err));
    },
  });
  const [phoneSoon, setPhoneSoon] = useState(false);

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
  const showPhone = pkceSupported();
  const busy = login.isPending || passkey.isPending || phone.isPending;

  return (
    <AuthPage title={a.login.title} signIn>
      {search.notice ? <Notice>{a.notice[search.notice]}</Notice> : null}
      {passwordOff ? (
        <>
          <Notice>{a.login.passwordOff}</Notice>
          <FormAlert message={error} />
        </>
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
          <FormAlert message={error} />
          <Button type="submit" variant="primary" className={s.submit} isDisabled={busy}>
            {a.login.submit}
          </Button>
        </Form>
      )}
      {showPasskey || showPhone ? (
        <div className={s.others}>
          {showPasskey ? (
            <button type="button" className={s.other} disabled={busy} onClick={() => passkey.mutate()}>
              <IconKey />
              {a.login.passkey}
            </button>
          ) : null}
          {showPhone ? (
            <button
              type="button"
              className={s.other}
              // One word beside the icon; the full name for whoever does not see it.
              aria-label={phoneSoon ? undefined : qr.login.link}
              disabled={busy || phoneSoon}
              onClick={() => {
                setError(null);
                phone.mutate();
              }}
            >
              <IconPhone />
              {phoneSoon ? qr.soon : a.login.phone}
            </button>
          ) : null}
        </div>
      ) : null}
      {passwordOff ? null : (
        <Link to="/forgot" className={s.forgot}>
          {a.login.forgot}
        </Link>
      )}
      {registration.data?.open && !passwordOff ? (
        <Links>
          {a.login.noAccount} <Link to="/register">{a.login.register}</Link>
        </Links>
      ) : null}
    </AuthPage>
  );
}
