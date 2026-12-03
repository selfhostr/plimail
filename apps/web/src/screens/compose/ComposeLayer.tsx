// What compose needs outside its pane, mounted once by the shell: the `compose` command (the palette's
// "Écrire", and `c` in the mail through shortcuts/GlobalKeys.tsx), `mailto:` links (in the app, or `/mail?mailto=…` as a registered handler opens it), and the bar
// that follows a send ("Envoyé · Annuler" for the undo window).
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useEffectEvent, useRef } from 'react';
import { Button } from 'react-aria-components';
import { useCommand } from '../../palette/bus.ts';
import { t } from '../../strings.ts';
import s from './Compose.module.css';
import { undoHeldSend } from './held.ts';
import { openMailto } from './mailto.ts';
import { useCompose } from './store.ts';

// The window and the editor behind it (Tiptap) load when the first message is opened, not with the page.
const ComposeWindow = lazy(() => import('./ComposeWindow.tsx').then((m) => ({ default: m.ComposeWindow })));

/** How long a bar without undo stays. */
const TOAST_MS = 5_000;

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

export function SendToast() {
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
  useComposeEntries();
  const open = useCompose((st) => st.session !== null);
  return (
    <>
      {open ? (
        <Suspense fallback={null}>
          <ComposeWindow />
        </Suspense>
      ) : null}
      <SendToast />
    </>
  );
}
