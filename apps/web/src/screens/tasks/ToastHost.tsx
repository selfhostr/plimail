import { Button } from '@plimail/ui';
import s from './Toast.module.css';
import { holdToast, releaseToast, settleToast, useToast } from './toasts.ts';

/** The notice with its « Annuler », at the bottom of the screen. */
export function ToastHost() {
  const toast = useToast();
  return (
    <div className={s.host} role="status" aria-live="polite">
      {toast && (
        // biome-ignore lint/a11y/noStaticElementInteractions: the pointer and the focus only pause the clock
        <div
          key={toast.id}
          className={s.toast}
          onMouseEnter={holdToast}
          onMouseLeave={releaseToast}
          onFocus={holdToast}
          onBlur={releaseToast}
        >
          <span className={s.message}>{toast.message}</span>
          <Button className={s.undo} onPress={() => settleToast(toast.id, true)}>
            {toast.undoLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
