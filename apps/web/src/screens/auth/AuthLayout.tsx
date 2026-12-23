// The frame of every signed-out page: at the left (above, on a small screen) a sheet of folded paper with the name of
// the app and what it holds; at the right a heading, a short line, the form, and the licence at the very foot.
import { cx } from '@plimail/ui';
import { type InputHTMLAttributes, type ReactNode, type Ref, useId, useState } from 'react';
import s from './Auth.module.css';
import { IconAlert, IconEye } from './icons.tsx';
import { a } from './strings.ts';

/** The tray of the app icon (pwa-public/favicon.svg), in the colours of the theme. */
function Logo() {
  return (
    <svg className={s.logo} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect className={s.logoTile} x="0.5" y="0.5" width="63" height="63" rx="15" />
      <path d="M11 35 19 17H45L53 35V47H11Z" />
      <path d="M11 35H23L27 41H37L41 35H53" />
      <path d="M25 26H39" />
    </svg>
  );
}

/** The folds of the paper: the two ends of each gradient are colours of the stylesheet, one set per theme. */
const FOLDS = [
  { id: 'auth-fold-1', at: [190, 60, 190, 470], d: 'M250 0 200 236 118 452 0 560V0Z', opacity: 0.55 },
  { id: 'auth-fold-2', at: [240, 0, 420, 230], d: 'M250 0H556L200 236Z' },
  { id: 'auth-fold-3', at: [300, 120, 560, 330], d: 'M556 0V470L200 236Z' },
  { id: 'auth-fold-4', at: [200, 250, 420, 560], d: 'M200 236 556 470 404 640 118 452Z' },
  { id: 'auth-fold-5', at: [556, 440, 430, 660], d: 'M556 470V768H470L404 640Z' },
  { id: 'auth-fold-6', at: [130, 420, 330, 640], d: 'M118 452 404 640 470 768H0V560Z', opacity: 0.5 },
] as const;

function Paper() {
  return (
    <svg
      className={s.paper}
      viewBox="0 0 556 768"
      preserveAspectRatio="xMaxYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        {FOLDS.map(({ id, at: [x1, y1, x2, y2] }, i) => (
          <linearGradient key={id} id={id} gradientUnits="userSpaceOnUse" x1={x1} y1={y1} x2={x2} y2={y2}>
            <stop offset="0" style={{ stopColor: `var(--fold-${i + 1}a)` }} />
            <stop offset="1" style={{ stopColor: `var(--fold-${i + 1}b)` }} />
          </linearGradient>
        ))}
      </defs>
      {FOLDS.map((fold) => (
        <path
          key={fold.id}
          d={fold.d}
          fill={`url(#${fold.id})`}
          opacity={'opacity' in fold ? fold.opacity : undefined}
        />
      ))}
    </svg>
  );
}

export function AuthPage({
  title,
  hint,
  signIn = false,
  children,
}: {
  title: string;
  hint?: ReactNode;
  /** The sign-in page itself: one word for a title, so a larger one, and its links in the middle. */
  signIn?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={s.page}>
      <header className={s.panel}>
        <Paper />
        <p className={s.brand}>
          <Logo />
          {a.brand}
        </p>
        <p className={s.tagline}>{a.tagline}</p>
      </header>
      <div className={s.side}>
        <main id="main" className={cx(s.main, signIn && s.signIn)}>
          <h1 className={cx(s.title, !!hint && s.withHint)}>{title}</h1>
          {hint ? <p className={s.hint}>{hint}</p> : null}
          {children}
        </main>
        <footer className={s.license}>{a.license}</footer>
      </div>
    </div>
  );
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'placeholder'> & {
  label: string;
  hint?: string;
  invalid?: boolean;
  ref?: Ref<HTMLInputElement>;
};

/** A filled field with its name inside. A password (not a PIN, which is short and typed twice) can be shown. */
export function Field({ label, hint, invalid, className, type, ...input }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const [shown, setShown] = useState(false);
  const password = type === 'password' && input.inputMode !== 'numeric';
  return (
    <div className={s.field}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className={s.box}>
        <input
          id={id}
          placeholder={label}
          type={password && shown ? 'text' : type}
          className={cx(s.input, password && s.withEye, className, invalid && s.invalid)}
          aria-invalid={invalid || undefined}
          aria-describedby={hint ? hintId : undefined}
          // A password shown is text for the browser: nothing of it goes to a spell checker.
          {...(password ? { autoCapitalize: 'none', spellCheck: false } : {})}
          {...input}
        />
        {password ? (
          <button
            type="button"
            className={s.eye}
            aria-label={shown ? a.hidePassword : a.showPassword}
            aria-controls={id}
            onClick={() => setShown(!shown)}
          >
            <IconEye crossed={shown} />
          </button>
        ) : null}
      </div>
      {hint ? (
        <span id={hintId} className={s.fieldHint}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}

/** The error of a form, read out as soon as it shows. */
export function FormAlert({ message }: { message: string | null }) {
  return (
    <div role="alert" className={s.alertSlot}>
      {message ? (
        <p className={s.alert}>
          <IconAlert />
          <span>{message}</span>
        </p>
      ) : null}
    </div>
  );
}

/** Information that is not an error (session expired, password changed, link sent). */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <p role="status" className={s.notice}>
      {children}
    </p>
  );
}

export function Form({ children, onSubmit }: { children: ReactNode; onSubmit: () => void }) {
  return (
    // `method="post"`: a form sent before the script runs must never put a password in the URL.
    <form
      method="post"
      className={s.form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
    </form>
  );
}

export function Links({ children }: { children: ReactNode }) {
  return <p className={s.links}>{children}</p>;
}
