import { IconButton, IconClose } from '@plimail/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../strings.ts';
import s from './Dialogs.module.css';

export type Toast = {
  id: number;
  text: string;
  /** A failure stays until closed: one that fades away unread is a silent one. */
  error?: boolean;
  action?: { label: string; run: () => void };
};

let nextId = 1;
/** How long a notice with an "Annuler" stays: long enough to notice a slip, short enough to leave. */
export const TOAST_MS = 8000;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const dismiss = useCallback((id: number) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((list) => list.filter((x) => x.id !== id));
  }, []);
  const push = useCallback(
    (toast: Omit<Toast, 'id'>) => {
      const id = nextId++;
      setToasts((list) => [...list, { ...toast, id }].slice(-4));
      if (!toast.error)
        timers.current.set(
          id,
          setTimeout(() => dismiss(id), TOAST_MS),
        );
    },
    [dismiss],
  );
  useEffect(() => {
    const live = timers.current;
    return () => {
      for (const timer of live.values()) clearTimeout(timer);
    };
  }, []);
  return { toasts, push, dismiss };
}

export function Toasts({ toasts, dismiss }: { toasts: Toast[]; dismiss: (id: number) => void }) {
  return (
    <div className={s.toasts}>
      {toasts.map((x) => (
        <div key={x.id} role={x.error ? 'alert' : 'status'} className={s.toast}>
          <span className={s.toastText}>{x.text}</span>
          {x.action && (
            <button
              type="button"
              className={s.toastAction}
              onClick={() => {
                x.action?.run();
                dismiss(x.id);
              }}
            >
              {x.action.label}
            </button>
          )}
          <IconButton
            size="sm"
            aria-label={t.contactsPage.dismiss}
            icon={<IconClose size="sm" />}
            onPress={() => dismiss(x.id)}
          />
        </div>
      ))}
    </div>
  );
}
