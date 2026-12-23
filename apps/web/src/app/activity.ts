// Tells the server what this tab shows, so a chat push is held back only while the user can see the message
// (specs/ws.md#activity): `{"type":"activity","visible","conversationId"}` right after `connected` (also after a
// reconnection), whenever the page is shown or hidden (visibilitychange, focus, blur), when the open conversation
// changes (null outside the chat), and at most every 30 s while the user touches a visible page. `notify` goes with it
// while this page shows the notifications of the computer itself (specs/ws.md#push).
import type { WsActivity } from '@plimail/contract';
import { activeConversation, onActiveConversation } from './activeConversation.ts';

/** The least time between two signals sent only because the user interacts. */
export const ACTIVITY_INTERVAL_MS = 30_000;

type Target = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

export type ActivityReporter = {
  /** The socket was accepted (`connected`): say where we are now, whatever was sent on the previous socket. */
  connected(): void;
  stop(): void;
};

export function createActivityReporter(options: {
  /** Sends one frame; false when no accepted socket could take it (the next `connected` says it again). */
  send: (message: WsActivity) => boolean;
  doc?: Target & Pick<Document, 'visibilityState' | 'hasFocus'>;
  win?: Target;
  now?: () => number;
  /** Whether this page shows the notifications itself, and who tells when that changes. */
  notify?: { now(): boolean; onChange(listener: () => void): () => void };
}): ActivityReporter {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const now = options.now ?? Date.now;
  let lastSentAt = Number.NEGATIVE_INFINITY;
  let lastVisible: boolean | null = null;
  let lastConversation: string | null | undefined;
  let lastNotify = false;

  // A window that lost the focus is not being looked at, even when the browser still draws it.
  const visible = () => doc.visibilityState === 'visible' && doc.hasFocus();

  function emit() {
    const message: WsActivity = {
      type: 'activity',
      visible: visible(),
      conversationId: activeConversation(),
      ...(options.notify?.now() ? { notify: true } : {}),
    };
    if (!options.send(message)) return;
    lastSentAt = now();
    lastVisible = message.visible;
    lastConversation = message.conversationId;
    lastNotify = message.notify === true;
  }
  /** A change of state (shown or hidden, another conversation) goes out at once; nothing new is not repeated. */
  function onChange() {
    if (
      visible() === lastVisible &&
      activeConversation() === lastConversation &&
      (options.notify?.now() ?? false) === lastNotify
    )
      return;
    emit();
  }
  function onInteraction() {
    if (!visible() || now() - lastSentAt < ACTIVITY_INTERVAL_MS) return;
    emit();
  }

  doc.addEventListener('visibilitychange', onChange);
  win.addEventListener('focus', onChange);
  win.addEventListener('blur', onChange);
  const touches = ['keydown', 'pointerdown', 'pointermove', 'touchstart', 'wheel'] as const;
  for (const t of touches) win.addEventListener(t, onInteraction, { passive: true });
  // `scroll` does not bubble: only the capture phase of the window sees the scroll of an inner list.
  win.addEventListener('scroll', onInteraction, { capture: true, passive: true });
  const unsubscribe = onActiveConversation(onChange);
  const unwatch = options.notify?.onChange(onChange);

  return {
    connected() {
      lastVisible = null;
      emit();
    },
    stop() {
      doc.removeEventListener('visibilitychange', onChange);
      win.removeEventListener('focus', onChange);
      win.removeEventListener('blur', onChange);
      for (const t of touches) win.removeEventListener(t, onInteraction);
      win.removeEventListener('scroll', onInteraction, { capture: true });
      unsubscribe();
      unwatch?.();
    },
  };
}
