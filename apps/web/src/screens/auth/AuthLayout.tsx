// The frame of every signed-out page: the logo and the name, a heading, a short line, the form, and the licence at
// the very foot of the window.
import { cx } from '@plimail/ui';
import { type InputHTMLAttributes, type ReactNode, type Ref, useId } from 'react';
import s from './Auth.module.css';
import { IconAlert } from './icons.tsx';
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

export function AuthPage({
  title,
  hint,
  signIn = false,
  children,
}: {
  title: string;
  hint?: ReactNode;
  /** The sign-in page itself: the name is large and stands for the title. */
  signIn?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={s.page}>
      <main id="main" className={cx(s.main, signIn && s.signIn)}>
        <div className={s.column}>
          <p className={s.brand}>
            <Logo />
            {a.brand}
          </p>
          <h1 className={signIn ? 'sr-only' : s.title}>{title}</h1>
          {hint ? <p className={s.hint}>{hint}</p> : null}
          {children}
        </div>
      </main>
      <footer className={s.license}>{a.license}</footer>
    </div>
  );
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> & {
  label: string;
  hint?: string;
  invalid?: boolean;
  ref?: Ref<HTMLInputElement>;
};

export function Field({ label, hint, invalid, className, ...input }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className={s.field}>
      <label htmlFor={id} className={s.label}>
        {label}
      </label>
      <input
        id={id}
        className={cx(s.input, className, invalid && s.invalid)}
        aria-invalid={invalid || undefined}
        aria-describedby={hint ? hintId : undefined}
        {...input}
      />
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
