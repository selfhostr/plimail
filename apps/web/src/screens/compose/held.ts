// A held send (undo send): the server keeps the message for the undo window, then delivers it. After the
// window the outcome is polled (`mailSend.sendStatus`, every 2 s for up to 5 min, spec "Undo send"),
// because a delivery that fails after the bar is gone must not go unnoticed: `failed` and `lost` bring
// the message back in the composer, `unknown` asks the user to check Sent.
import { route } from '@plimail/client';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import type { ComposeDraft } from './draft.ts';
import { useCompose } from './store.ts';

const POLL_MS = 2_000;
const POLL_FOR_MS = 5 * 60_000;

type Status = 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled' | 'lost' | 'unknown';

/** What to do with a final status; `null` while it is not final. */
export function outcomeOf(status: Status): 'done' | 'reopen' | 'check' | null {
  switch (status) {
    case 'sent':
    case 'cancelled':
      return 'done';
    case 'failed':
    case 'lost':
      return 'reopen';
    case 'unknown':
      return 'check';
    default:
      return null;
  }
}

const watched = new Set<string>();

export function watchHeldSend(pendingId: string, untilMs: number, draft: ComposeDraft) {
  if (watched.has(pendingId)) return;
  watched.add(pendingId);
  const giveUpAt = untilMs + POLL_FOR_MS;
  const tick = async () => {
    try {
      const res = await api.call(route('mailSend.sendStatus'), { params: { id: pendingId } });
      const outcome = outcomeOf(res.status);
      if (outcome === 'reopen') {
        useCompose
          .getState()
          .reopen(draft, res.error ? `${t.composer.sendFailed} ${res.error}` : t.composer.sendFailed);
      } else if (outcome === 'check') {
        useCompose.getState().showToast({ text: t.composer.sendUnknown });
      }
      if (outcome) {
        watched.delete(pendingId);
        return;
      }
    } catch {
      // A failed poll is retried until the deadline.
    }
    if (Date.now() < giveUpAt) setTimeout(tick, POLL_MS);
    else {
      watched.delete(pendingId);
      useCompose.getState().showToast({ text: t.composer.sendUnknown });
    }
  };
  setTimeout(tick, Math.max(0, untilMs - Date.now()) + 1_000);
}

/** Undo: cancels the held send and reopens the message as it was. */
export async function undoHeldSend(pendingId: string, draft: ComposeDraft) {
  const store = useCompose.getState();
  store.dismissToast();
  try {
    const res = await api.call(route('mailSend.cancelSend'), { params: { id: pendingId } });
    if (res.cancelled) {
      watched.delete(pendingId);
      store.reopen(draft);
    } else {
      store.showToast({ text: t.composer.undoTooLate });
    }
  } catch {
    store.showToast({ text: t.composer.undoFailed });
  }
}

/** « Envoyer » on the notice: the server delivers the held message now instead of at the end of the window. */
export async function sendHeldNow(pendingId: string) {
  try {
    await api.call(route('mailSend.sendHeldNow'), { params: { id: pendingId } });
  } catch {
    // The message is still held and goes out when its window ends: say so rather than leave it unexplained.
    useCompose.getState().showToast({ text: t.composer.sendNowFailed });
  }
}
