import type { ReactNode } from 'react';
import type { FailureView } from '../onboarding/errors.ts';
import s from './Status.module.css';

/** What went wrong (title), why and what to do (hint), then the buttons that do it. */
export function FailureNotice({ view, children }: { view: FailureView; children?: ReactNode }) {
  return (
    <div role="alert" className={s.failure}>
      <span className={s.failureDot} aria-hidden="true" />
      <div className={s.failureText}>
        <strong className={s.failureTitle}>{view.title}</strong>
        <span className={s.failureHint}>{view.hint}</span>
      </div>
      {children ? <div className={s.failureActions}>{children}</div> : null}
    </div>
  );
}
