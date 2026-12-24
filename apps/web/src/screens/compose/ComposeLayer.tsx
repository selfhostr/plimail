// What compose needs outside its pane, mounted once by the shell: the `compose` command (the palette's
// "Écrire", and `c` in the mail through shortcuts/GlobalKeys.tsx), `mailto:` links (in the app, or `/mail?mailto=…` as a registered handler opens it), and the bar
// that follows a send ("Envoyé · Annuler" for the undo window).
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { Suspense, useEffect, useEffectEvent, useRef } from 'react';
import { useMe } from '../../app/api.ts';
import { ComposeWindow } from '../../app/lazy.ts';
import { useCommand } from '../../palette/bus.ts';
import { t } from '../../strings.ts';
import { closeSlot, showToast } from '../../toast/store.ts';
import { sendHeldNow, undoHeldSend } from './held.ts';
import { listLocal, openElsewhere } from './localDraft.ts';
import { openMailto } from './mailto.ts';
import { useCompose } from './store.ts';

// The window and the editor behind it (Tiptap) load when the first message is opened, not with the page.
/** How long a notice without undo stays. */
const TOAST_MS = 5_000;
const SLOT = 'compose';

/** The palette's "Écrire", and `mailto:` links anywhere in the app or in the address (`?mailto=`). */
function useComposeEntries() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (st) => st.location.pathname });
  const mailtoParam = useRouterState({
    select: (st) => new URLSearchParams(st.location.searchStr).get('mailto'),
  });
  // Which mailbox is on screen: a new message is written from it (sender.ts).
  useEffect(() => useCompose.getState().setHere(pathname), [pathname]);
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

/**
 * The notice after a send, scheduling or a failed undo, shown by the app's one notice (`toast/`). While the
 * undo window runs it offers « Envoyer », which sends the held message at once, and the cross, which cancels
 * the send and brings the message back. Renders nothing itself: it keeps the notice in step with the store.
 */
export function SendToast() {
  const live = useCompose((st) => st.toast);
  const dismiss = useCompose((st) => st.dismissToast);
  useEffect(() => {
    if (!live) {
      closeSlot(SLOT);
      return;
    }
    const undo = live.undo;
    showToast({
      slot: SLOT,
      text: live.text,
      ms: undo ? Math.max(0, undo.until - Date.now()) : live.stays ? null : TOAST_MS,
      progress: undo !== undefined,
      ...(undo ? { actions: [{ label: t.composer.send, run: () => void sendHeldNow(undo.pendingId) }] } : {}),
      close: undo
        ? { label: t.composer.cancelSend, run: () => void undoHeldSend(undo.pendingId, undo.draft) }
        : { label: t.messages.dismiss },
      onEnd: () => dismiss(live.key),
    });
  }, [live, dismiss]);
  return null;
}

/**
 * Messages left open when the page went away (a reload, a crash, an expired session) open again from the
 * copy this browser kept (localDraft.ts), unless a window of this or another tab still has them.
 */
function useRestoreLocal() {
  const user = useMe().data?.user.id;
  useEffect(() => {
    if (!user) return;
    let live = true;
    void openElsewhere().then((held) => {
      if (!live) return;
      const store = useCompose.getState();
      const here = new Set(store.sessions.map((x) => x.localId));
      for (const { id, entry } of listLocal(user)) {
        if (!here.has(id) && !held.has(id)) store.reopen(entry.draft, undefined, id);
      }
    });
    return () => {
      live = false;
    };
  }, [user]);
}

export function ComposeLayer() {
  useComposeEntries();
  useRestoreLocal();
  const open = useCompose((st) => st.sessions.length > 0);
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
