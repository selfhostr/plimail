// The stand-ins of LeaveDialog.tsx and SignOutWaiting.tsx (surely.tsx): the same words, with what the browser has.
import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { p } from '../pages/strings.ts';
import { t } from '../strings.ts';
import { showSignedOutTheme } from '../theme.ts';
import s from './SignOutPlain.module.css';

export function PlainLeaveDialog({ onAnswer }: { onAnswer: (go: boolean) => void }) {
  const box = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = box.current;
    const before = document.activeElement;
    // Over everything, the lock screen included, and holding the focus.
    if (dialog && !dialog.open) dialog.showModal?.();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);
  const { title, body, go } = p.signOut.lost;
  return createPortal(
    <div>
      {/* Inside the box, not on it: Gate.module.css draws over the lock the box of <body> that has one. */}
      <span hidden data-over-lock="" />
      <dialog
        ref={box}
        role="alertdialog"
        className={s.question}
        aria-labelledby="leave-title"
        aria-describedby="leave-body"
        onCancel={(e) => {
          e.preventDefault();
          onAnswer(false);
        }}
      >
        <h2 id="leave-title">{title}</h2>
        <p id="leave-body">{body}</p>
        <div className={s.answers}>
          {/* biome-ignore lint/a11y/noAutofocus: the answer that loses nothing has the focus, as in every such question */}
          <button type="button" autoFocus onClick={() => onAnswer(false)}>
            {t.messages.cancel}
          </button>
          <button type="button" className={s.go} onClick={() => onAnswer(true)}>
            {go}
          </button>
        </div>
      </dialog>
    </div>,
    document.body,
  );
}

export function PlainSignOutWaiting() {
  useLayoutEffect(showSignedOutTheme, []);
  return (
    <main id="main" className={s.waiting}>
      <h1>{p.signOut.waiting.title}</h1>
      <p role="status">{p.signOut.waiting.body}</p>
    </main>
  );
}
