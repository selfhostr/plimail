// The frame of every signed-out page: the name, a heading, a short line, the form. No illustration.
import { cx } from '@plimail/ui';
import { type InputHTMLAttributes, type ReactNode, type Ref, useId } from 'react';
import s from './Auth.module.css';
import { IconAlert } from './icons.tsx';
import { a } from './strings.ts';

export function AuthPage({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <main id="main" className={s.page}>
      <div className={s.column}>
        <p className={s.brand}>{a.brand}</p>
        <h1 className={s.title}>{title}</h1>
        {hint ? <p className={s.hint}>{hint}</p> : null}
        {children}
      </div>
    </main>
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
