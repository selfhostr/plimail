// What went wrong with this browser's notifications, in one sentence, and what is left meanwhile.
import { type ReactNode, useState } from 'react';
import { TextButton } from '../kit/Kit.tsx';
import { pt } from './copy.ts';
import s from './PushProblem.module.css';
import type { PushFailure } from './pushFailure.ts';

/** A page cannot open a `brave://` address: it can only be pasted. */
const BRAVE_SETTINGS = 'brave://settings/privacy';

export function CopyBraveAddress() {
  const [copied, setCopied] = useState(false);
  return (
    <TextButton
      onPress={() =>
        // No clipboard at all on http.
        void Promise.resolve()
          .then(() => navigator.clipboard.writeText(BRAVE_SETTINGS))
          .then(() => setCopied(true))
          .catch(() => setCopied(false))
      }
    >
      <span aria-live="polite">{copied ? pt.copied : pt.copy}</span>
    </TextButton>
  );
}

/** `alert`: it just happened, after a click. `open`: Plimail notifies by itself meanwhile. */
export function PushProblem({
  failure,
  open,
  alert,
  children,
}: {
  failure: PushFailure;
  open: boolean;
  alert: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={s.problem} role={alert ? 'alert' : undefined}>
      <p>{pt.causes[failure.cause]}</p>
      {open && <p className={s.meanwhile}>{pt.whileOpen}</p>}
      {children && <div className={s.actions}>{children}</div>}
      {failure.detail && <p className={s.detail}>{pt.detail(failure.detail)}</p>}
    </div>
  );
}
