// What compose needs outside its pane, mounted once by the shell: the `c` shortcut and the bar that
// follows a send ("Envoyé · Annuler" for the undo window).
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useEffectEvent } from 'react';
import { Button } from 'react-aria-components';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { undoHeldSend } from './held.ts';
import { useCompose } from './store.ts';

/** How long a bar without undo stays. */
const TOAST_MS = 5_000;

/** Fields, editors, menus and dialogs keep their keys. */
export function isTyping(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  const el = target as HTMLElement;
  if (el.isContentEditable) return true;
  return !!el.closest(
    'input, textarea, select, [contenteditable], [role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]',
  );
}

function useComposeShortcut() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'c' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing) return;
    if (isTyping(e.target)) return;
    e.preventDefault();
    if (!pathname.startsWith('/mail')) void navigate({ to: '/mail' });
    useCompose.getState().openCompose({ mode: 'new' });
  });
  useEffect(() => {
    const handler = (e: KeyboardEvent) => onKey(e);
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);
}

function SendToast() {
  const toast = useCompose((st) => st.toast);
  const dismiss = useCompose((st) => st.dismissToast);
  useEffect(() => {
    if (!toast) return;
    const ms = toast.undo ? Math.max(0, toast.undo.until - Date.now()) : TOAST_MS;
    const timer = setTimeout(() => dismiss(toast.key), ms);
    return () => clearTimeout(timer);
  }, [toast, dismiss]);
  return (
    <div className={s.toastRegion} role="status">
      {toast && (
        <div className={s.toast}>
          <span>{toast.text}</span>
          {toast.undo && (
            <>
              <span aria-hidden="true" className={s.toastDot}>
                ·
              </span>
              <Button
                className={s.toastAction}
                onPress={() => {
                  const undo = toast.undo;
                  if (undo) void undoHeldSend(undo.pendingId, undo.draft);
                }}
              >
                {t.composer.undo}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function ComposeLayer() {
  useComposeShortcut();
  return <SendToast />;
}
