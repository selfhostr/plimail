// The lock screen (`locked` in `auth.me`, or a 423 from any call). The app stays mounted behind it, hidden,
// so what was open comes back after the PIN. What shows behind the card is a drawn silhouette, not the app.
// PINs are 4 to 6 digits (`auth.setLockPin`). The server says how many in `lockPinLength`: that many boxes, and
// the last digit unlocks by itself. While it is unknown (a PIN from before it was kept, until the next unlock)
// there are six boxes: the sixth digit unlocks by itself, a shorter PIN is sent with Enter.
import { ApiError, route, SessionExpiredError } from '@plimail/client';
import { Button, cx } from '@plimail/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { api, type Me } from '../../app/api.ts';
import { leave } from '../../app/leave.ts';
import { unfinishedLock } from '../../app/unfinished.ts';
import { IconLock } from './icons.tsx';
import s from './LockScreen.module.css';
import { useSignOut } from './queries.ts';
import { a } from './strings.ts';

const MAX_PIN = 6;
const GHOST_ROWS = [
  ['55%', '85%'],
  ['40%', '70%'],
  ['62%', '90%'],
  ['35%', '75%'],
  ['50%', '80%'],
  ['45%', '65%'],
  ['58%', '88%'],
  ['38%', '72%'],
];

type Wrong = { left: number | null; round: number };

/** A decorative stand-in for the app, blurred; it holds no real content. */
function Silhouette() {
  return (
    <>
      <div className={s.back} aria-hidden="true">
        <div className={s.ghostSide}>
          <div className={s.ghostButton} style={{ width: '70%' }} />
          {['80%', '60%', '72%', '50%'].map((w) => (
            <div key={w} className={s.bar} style={{ width: w }} />
          ))}
        </div>
        <div className={s.ghostList}>
          {GHOST_ROWS.map(([top, bottom]) => (
            <div key={top} className={s.ghostRow}>
              <div className={s.barStrong} style={{ width: top }} />
              <div className={s.bar} style={{ width: bottom, height: 10 }} />
            </div>
          ))}
        </div>
        <div className={s.ghostPane}>
          <div className={s.ghostTitle} style={{ width: '50%' }} />
          <div className={s.ghostBlock} />
        </div>
      </div>
      <div className={s.veil} aria-hidden="true" />
    </>
  );
}

export function LockScreen({ user }: { user: Me | undefined }) {
  const [pin, setPin] = useState('');
  const [wrong, setWrong] = useState<Wrong | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const router = useRouter();
  const signOut = useSignOut();
  // Both ways out of the lock end the session: each is asked about first, in the card.
  const [asking, setAsking] = useState<'signOut' | 'forgot' | null>(null);
  const [leaving, setLeaving] = useState(false);
  const pinRef = useRef<HTMLInputElement>(null);
  const askRef = useRef<HTMLDivElement>(null);
  const forgotRef = useRef<HTMLButtonElement>(null);
  const signOutRef = useRef<HTMLButtonElement>(null);
  const asked = useRef<'signOut' | 'forgot' | null>(null);
  useEffect(() => {
    const was = asked.current;
    asked.current = asking;
    // « Annuler » is the first button: an Enter pressed too soon signs nobody out.
    if (asking) askRef.current?.querySelector('button')?.focus();
    // Back to the PIN field; without one, to the link that asked.
    else if (was) (pinRef.current ?? (was === 'forgot' ? forgotRef : signOutRef).current)?.focus();
  }, [asking]);
  const confirm = async () => {
    setLeaving(true);
    // Resolves too when the question about unsent text is answered « no ».
    await signOut(asking === 'forgot' ? 'pinForgotten' : undefined);
    setLeaving(false);
    setAsking(null);
  };
  const hasPin = user?.hasLockPin !== false;
  const length = user?.lockPinLength ?? MAX_PIN;
  const boxes = Array.from({ length }, (_, i) => i);

  const unlock = useMutation({
    mutationFn: (code: string) => api.call(route('auth.unlock'), { body: { pin: code } }),
    onSuccess: (_, code) => {
      unfinishedLock.clear();
      // The server learns the length of an older PIN from this unlock; the cache does too.
      queryClient.setQueryData<{ user: Me }>(['auth.me'], (old) =>
        old ? { user: { ...old.user, locked: false, lockPinLength: code.length } } : old,
      );
      // Everything that failed with 423 behind the lock loads again.
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth.me' });
    },
    onError: async (err) => {
      setPin('');
      const body =
        err instanceof ApiError
          ? (err.body as { signedOut?: unknown; attemptsLeft?: unknown } | undefined)
          : undefined;
      // The fifth wrong PIN ends the session; a 401 that is not about the PIN means it was already gone.
      if (err instanceof SessionExpiredError && (body?.signedOut === true || !/pin/i.test(err.message))) {
        const wrongPins = body?.signedOut === true;
        if (!wrongPins) {
          // The gate asks who is there, and leaves if nobody is.
          await queryClient.invalidateQueries({ queryKey: ['auth.me'] });
          return;
        }
        await leave(router, queryClient, {
          redirect: router.state.location.href,
          notice: 'lockedOut',
          // Whoever typed five wrong PINs may not be the author of what is open behind.
          unsaved: 'drop',
        });
        return;
      }
      if (err instanceof SessionExpiredError) {
        setFailure(null);
        // The PIN may have been changed on another device: the length shown is read again.
        void queryClient.invalidateQueries({ queryKey: ['auth.me'] });
        const left = typeof body?.attemptsLeft === 'number' ? body.attemptsLeft : null;
        setWrong((w) => ({ left, round: (w?.round ?? 0) + 1 }));
        return;
      }
      setWrong(null);
      setFailure(err instanceof ApiError && err.status === 400 ? a.errors.required : a.errors.server);
    },
  });

  const send = (code: string) => {
    if (unlock.isPending) return;
    setWrong(null);
    setFailure(null);
    unlock.mutate(code);
  };

  const onChange = (value: string) => {
    if (unlock.isPending) return;
    const digits = value.replace(/\D/g, '').slice(0, length);
    setPin(digits);
    if (wrong) setWrong(null);
    if (digits.length === length) send(digits);
  };

  const name = user ? (user.displayName ?? user.username) : null;
  const error = wrong ? (wrong.left === null ? a.lock.wrong : a.lock.triesLeft(wrong.left)) : failure;
  const done = unlock.isPending && pin.length === length;
  const errorId = 'lock-error';

  return (
    <main id="main" className={s.lock}>
      <Silhouette />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape, from the question or from the PIN field */}
      <section
        className={s.card}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !asking || leaving) return;
          e.preventDefault();
          e.stopPropagation();
          setAsking(null);
        }}
      >
        <div className={s.avatarWrap}>
          <div className={s.avatar} aria-hidden="true">
            {(name ?? '?').trim().charAt(0).toUpperCase()}
          </div>
          <div className={s.badge} aria-hidden="true">
            <IconLock />
          </div>
        </div>
        <div className={s.who}>
          <h1 className={s.name}>{a.lock.title}</h1>
        </div>
        {hasPin ? (
          <form
            className={s.form}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (pin !== '') send(pin);
            }}
          >
            <label className={s.pinField}>
              <input
                ref={pinRef}
                aria-label={a.lock.pin}
                className={s.pinInput}
                name="pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={length}
                value={pin}
                onChange={(e) => onChange(e.target.value)}
                // biome-ignore lint/a11y/noAutofocus: the PIN is the only thing this screen asks for
                autoFocus
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
              />
              <span key={wrong?.round ?? 0} className={cx(s.pinRow, !!wrong && s.shake)} aria-hidden="true">
                {boxes.map((i) => (
                  <span
                    key={i}
                    className={cx(s.box, i === pin.length && s.next, done && s.done, !!wrong && s.wrong)}
                  >
                    {i < pin.length ? <span className={s.dot} /> : null}
                  </span>
                ))}
              </span>
            </label>
            {error ? (
              <p id={errorId} role="alert" className={s.message} data-tone="error">
                {error}
              </p>
            ) : (
              <p role="status" className={s.message} data-tone={done ? 'ok' : undefined}>
                {done ? a.lock.unlocking : null}
              </p>
            )}
          </form>
        ) : (
          <p role="status" className={s.message}>
            {a.lock.noPin}
          </p>
        )}
        <div className={s.rule} aria-hidden="true" />
        {asking ? (
          <div
            ref={askRef}
            role="alertdialog"
            aria-labelledby="lock-ask-title"
            aria-describedby="lock-ask-text"
            className={s.ask}
          >
            <h2 id="lock-ask-title" className={s.askTitle}>
              {asking === 'forgot' ? a.lock.forgotTitle : a.lock.signOutTitle}
            </h2>
            <p id="lock-ask-text" className={s.askText}>
              {asking === 'forgot' ? a.lock.forgotText : a.lock.signOutText}
            </p>
            <div className={s.askActions}>
              <Button isDisabled={leaving} onPress={() => setAsking(null)}>
                {a.lock.cancel}
              </Button>
              <Button variant="primary" isDisabled={leaving} onPress={() => void confirm()}>
                {a.lock.signOut}
              </Button>
            </div>
          </div>
        ) : (
          <div className={cx(s.links, !hasPin && s.linksSolo)}>
            {hasPin ? (
              <button ref={forgotRef} type="button" className={s.link} onClick={() => setAsking('forgot')}>
                {a.lock.forgot}
              </button>
            ) : null}
            <button ref={signOutRef} type="button" className={s.link} onClick={() => setAsking('signOut')}>
              {a.lock.signOut}
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
