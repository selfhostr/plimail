// The step after a right password: an authenticator code, a code sent by e-mail, or the forced setup of an
// authenticator when the server requires a second factor and the account has none.
import { route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../../app/api.ts';
import { RecoveryCodesView } from '../../settings/security/RecoveryCodes.tsx';
import s from './Auth.module.css';
import { AuthPage, Field, Form, FormAlert, Notice } from './AuthLayout.tsx';
import { type FormError, resendError, secondFactorError } from './errors.ts';
import { a } from './strings.ts';

export type Challenge =
  | { kind: 'totp'; deviceTrust: boolean }
  | { kind: 'email'; emailHint: string; deviceTrust: boolean }
  | { kind: 'enroll' };

type Props = {
  challenge: Challenge;
  onSignedIn: () => void;
  /** The pending sign-in is over (timed out, too many codes): back to the password, with this message. */
  onRestart: (message: string) => void;
};

/** Spaces and dashes typed or pasted with the code are not part of it. */
const clean = (code: string) => code.replace(/[\s-]/g, '');

export function SecondFactor({ challenge, onSignedIn, onRestart }: Props) {
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  // The codes of a forced enrollment: the user is signed in, and sees them once before the app opens.
  const [codes, setCodes] = useState<readonly string[] | null>(null);

  const fail = (err: FormError) => {
    if (err.restart) onRestart(err.message);
    else {
      setError(err.message);
      setCode('');
    }
  };

  const verify = useMutation({
    mutationFn: async (value: string) => {
      if (challenge.kind === 'totp') {
        return api.call(route('auth.totpChallenge'), { body: { code: value, rememberDevice: remember } });
      }
      if (challenge.kind === 'email') {
        return api.call(route('auth.verifyEmailOtp'), { body: { code: value, rememberDevice: remember } });
      }
      return api.call(route('auth.enrollmentEnable'), { body: { code: value } });
    },
    onSuccess: (r) => {
      const list = (r as { recoveryCodes?: readonly string[] }).recoveryCodes;
      if (list && list.length > 0) setCodes(list);
      else onSignedIn();
    },
    onError: (err) => fail(secondFactorError(err, challenge.kind)),
  });

  const resend = useMutation({
    mutationFn: () => api.call(route('auth.sendEmailOtp')),
    onSuccess: (r) => {
      setError(null);
      setInfo(a.second.resent(r.emailHint));
    },
    onError: (err) => setError(resendError(err)),
  });

  const submit = () => {
    const value = clean(code);
    setInfo(null);
    if (value === '') {
      setError(a.errors.required);
      return;
    }
    setError(null);
    verify.mutate(value);
  };

  const enroll = challenge.kind === 'enroll';
  if (codes) {
    return (
      <AuthPage title={a.second.codesTitle} hint={a.second.codesHint}>
        <div className={s.form}>
          <RecoveryCodesView codes={codes} />
          <Button variant="primary" className={s.submit} onPress={onSignedIn}>
            {a.second.codesDone}
          </Button>
        </div>
      </AuthPage>
    );
  }
  const hint =
    challenge.kind === 'totp'
      ? a.second.totpHint
      : challenge.kind === 'email'
        ? a.second.emailHint(challenge.emailHint)
        : a.second.enrollHint;

  return (
    <AuthPage title={enroll ? a.second.enrollTitle : a.second.title} hint={hint}>
      {enroll ? <EnrollmentCode onExpired={onRestart} /> : null}
      {info ? <Notice>{info}</Notice> : null}
      <Form onSubmit={submit}>
        <Field
          label={a.second.code}
          name="code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoComplete="one-time-code"
          inputMode="numeric"
          autoFocus
          maxLength={12}
          spellCheck={false}
          invalid={!!error}
          className={s.code}
        />
        {challenge.kind !== 'enroll' && challenge.deviceTrust ? (
          <label className={s.check}>
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            {a.second.remember}
          </label>
        ) : null}
        <FormAlert message={error} />
        <Button type="submit" variant="primary" className={s.submit} isDisabled={verify.isPending}>
          {enroll ? a.second.enrollSubmit : a.second.submit}
        </Button>
      </Form>
      <div className={s.actions}>
        {challenge.kind === 'email' ? (
          <button
            type="button"
            className={s.linkButton}
            disabled={resend.isPending}
            onClick={() => resend.mutate()}
          >
            {a.second.resend}
          </button>
        ) : null}
        <button type="button" className={s.linkButton} onClick={() => onRestart('')}>
          {a.second.back}
        </button>
      </div>
    </AuthPage>
  );
}

/** The QR code and the secret of the authenticator to set up. Each load makes a new secret. */
function EnrollmentCode({ onExpired }: { onExpired: (message: string) => void }) {
  const setup = useQuery({
    queryKey: ['auth.enrollmentSetup'],
    queryFn: ({ signal }) => api.call(route('auth.enrollmentSetup'), {}, { signal }),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  });
  const failure = setup.error ? secondFactorError(setup.error, 'enroll') : null;
  useEffect(() => {
    if (failure?.restart) onExpired(failure.message);
  }, [failure?.restart, failure?.message, onExpired]);
  if (failure) return <FormAlert message={failure.message} />;
  if (!setup.data) return <p className={s.hint}>{a.second.enrollLoading}</p>;
  return (
    <>
      <img className={s.qr} src={setup.data.qrCode} alt={a.second.qr} width={168} height={168} />
      <p className={s.secret}>
        {a.second.secret}
        <code>{setup.data.secret.match(/.{1,4}/g)?.join(' ')}</code>
      </p>
    </>
  );
}
