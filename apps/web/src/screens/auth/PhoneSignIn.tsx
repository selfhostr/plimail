// Flow B on the login page: a QR code that a signed-in phone scans and approves. The browser keeps the PKCE
// verifier (never in the QR, never in a URL) and long-polls with it until the phone answers.
import { route } from '@plimail/client';
import { Button } from '@plimail/ui';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { codeOf, createError, statusOf } from '../../qr/errors.ts';
import { newPkce, type Pkce } from '../../qr/pkce.ts';
import q from '../../qr/Qr.module.css';
import { QrCode, useSecondsLeft } from '../../qr/QrCode.tsx';
import { qr } from '../../qr/strings.ts';
import { InfoTip } from '../../settings/kit/InfoTip.tsx';
import s from './Auth.module.css';
import { AuthPage, FormAlert, Links } from './AuthLayout.tsx';

const t = qr.login;
/** A poll that answers faster than this is not a long-poll: wait before asking again. */
const MIN_GAP_MS = 300;

export type LoginRequest = { id: string; qrPayload: string; expiresIn: number; verifier: string };

/** Asks for a sign-in request with a fresh verifier; only its challenge leaves the browser. */
export async function createLoginRequest(): Promise<LoginRequest> {
  const pkce: Pkce = await newPkce();
  const r = await api.call(route('auth.qrLoginCreate'), {
    body: { codeChallenge: pkce.challenge, codeChallengeMethod: 'S256' },
  });
  return { id: r.id, qrPayload: r.qrPayload, expiresIn: r.expiresIn, verifier: pkce.verifier };
}

type Phase = 'waiting' | 'scanned' | 'approved' | 'denied' | 'expired' | 'limited' | 'error';

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

export function PhoneSignIn({
  initial,
  onSignedIn,
  onBack,
}: {
  initial: LoginRequest;
  onSignedIn: () => void;
  onBack: () => void;
}) {
  const [req, setReq] = useState(initial);
  const [deadline, setDeadline] = useState(() => Date.now() + initial.expiresIn * 1000);
  const [phase, setPhase] = useState<Phase>('waiting');
  const [renewing, setRenewing] = useState(false);
  const [renewError, setRenewError] = useState<string | null>(null);
  const signedIn = useRef(onSignedIn);
  signedIn.current = onSignedIn;

  const left = useSecondsLeft(phase === 'waiting' ? deadline : null);
  useEffect(() => {
    if (phase === 'waiting' && left === 0) setPhase('expired');
  }, [phase, left]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      let failures = 0;
      while (!signal.aborted) {
        const started = Date.now();
        try {
          const r = await api.call(
            route('auth.qrLoginPoll'),
            { params: { id: req.id }, body: { codeVerifier: req.verifier, wait: 20 } },
            { signal },
          );
          if (signal.aborted) return;
          failures = 0;
          if (r.status === 'approved') {
            setPhase('approved');
            signedIn.current();
            return;
          }
          setPhase(r.status);
        } catch (err) {
          if (signal.aborted) return;
          const status = statusOf(err);
          if (status === 403 && codeOf(err) === 'denied') return setPhase('denied');
          if (status === 404) return setPhase('expired');
          if (status === 429) return setPhase('limited');
          if (status === 403 || status === 400 || ++failures >= 4) return setPhase('error');
          await sleep(1000 * failures, signal);
        }
        await sleep(Math.max(0, MIN_GAP_MS - (Date.now() - started)), signal);
      }
    })();
    return () => controller.abort();
  }, [req]);

  const renew = async () => {
    setRenewing(true);
    setRenewError(null);
    try {
      const next = await createLoginRequest();
      setDeadline(Date.now() + next.expiresIn * 1000);
      setPhase('waiting');
      setReq(next);
    } catch (err) {
      setRenewError(createError(err));
    } finally {
      setRenewing(false);
    }
  };

  const ended = phase === 'denied' || phase === 'expired' || phase === 'limited' || phase === 'error';
  const message =
    phase === 'denied'
      ? t.denied
      : phase === 'expired'
        ? t.expired
        : phase === 'limited'
          ? t.limited
          : t.error;

  return (
    <AuthPage
      title={
        phase === 'scanned'
          ? t.scannedTitle
          : phase === 'denied'
            ? t.deniedTitle
            : phase === 'expired'
              ? t.expiredTitle
              : t.title
      }
      hint={
        phase === 'waiting' ? (
          <>
            {t.hint} <InfoTip>{t.info}</InfoTip>
          </>
        ) : phase === 'scanned' ? (
          t.scanned
        ) : phase === 'approved' ? (
          t.approved
        ) : (
          message
        )
      }
    >
      {phase === 'waiting' && (
        <div className={q.loginStage}>
          <QrCode value={req.qrPayload} label={t.qrLabel} />
          <div className={q.count}>
            <span className={q.bar} aria-hidden="true">
              <span style={{ width: `${Math.min(100, (left / req.expiresIn) * 100)}%` }} />
            </span>
            <span>{qr.expiresIn(left)}</span>
          </div>
        </div>
      )}
      {ended && (
        <>
          <FormAlert message={renewError} />
          <Button variant="primary" className={s.submit} isDisabled={renewing} onPress={() => void renew()}>
            {qr.newCode}
          </Button>
        </>
      )}
      <Links>
        <button type="button" className={`${s.inline} ${s.linkButton}`} onClick={onBack}>
          {t.back}
        </button>
      </Links>
    </AuthPage>
  );
}
