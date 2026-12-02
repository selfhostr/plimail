// What compose needs outside its pane, mounted once by the shell: the `c` shortcut and the palette's
// "Écrire", `mailto:` links (in the app, or `/mail?mailto=…` as a registered handler opens it), and the bar
// that follows a send ("Envoyé · Annuler" for the undo window).
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useRef } from 'react';
import { Button } from 'react-aria-components';
import { useCommand } from '../../palette/bus.ts';
import { shortcutsEnabled } from '../../shortcuts/enabled.ts';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { undoHeldSend } from './held.ts';
import { openMailto } from './mailto.ts';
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
    if (isTyping(e.target) || !shortcutsEnabled()) return;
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

/** The palette's "Écrire", and `mailto:` links anywhere in the app or in the address (`?mailto=`). */
function useComposeEntries() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const mailtoParam = useRouterState({
    select: (st) => new URLSearchParams(st.location.searchStr).get('mailto'),
  });
  const toMail = useEffectEvent(() => {
    if (!pathname.startsWith('/mail')) void navigate({ to: '/mail' });
  });
  useCommand('compose', () => {
    toMail();
    useCompose.getState().openCompose({ mode: 'new' });
  });
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element | null)?.closest?.(
        'a[href^="mailto:" i]',
      ) as HTMLAnchorElement | null;
      if (!link) return;
      e.preventDefault();
      toMail();
      openMailto(link.href);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (!mailtoParam || handled.current === mailtoParam) return;
    handled.current = mailtoParam;
    if (openMailto(mailtoParam)) void navigate({ to: '/mail', replace: true });
  }, [mailtoParam, navigate]);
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
  useComposeEntries();
  return <SendToast />;
}
