// A held send (undo send): the server keeps the message for the undo window, then delivers it. After the
// window the outcome is polled (`mailSend.sendStatus`, spec "Undo send"), as long as the server may wait for the mail
// server's answer: some take minutes to check a message. It is said once at 20 s and once at a minute. Polled
// because a delivery that fails after the bar is gone must not go unnoticed: `failed` and `lost` bring
// the message back in the composer, `unknown` and `failed` with `check_sent` ask the user to check Sent.
import { route } from '@plimail/client';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import type { ComposeDraft } from './draft.ts';
import { useCompose } from './store.ts';

const POLL_MS = 2_000;
/** The longest a send can last on the server (SEND_MAX_MS of packages/smtp), and a margin. */
const POLL_FOR_MS = 30 * 60_000;

/** Fast while the answer usually comes, then slower: a send can wait for minutes. */
export const pollDelay = (elapsedMs: number): number =>
  elapsedMs < 60_000 ? POLL_MS : elapsedMs < 5 * 60_000 ? 5_000 : 15_000;

/** What to say of a send still going on, or null: nothing new to say. `said`: how many were said. */
export function waitingNotice(elapsedMs: number, said: number): { text: string; said: number } | null {
  if (elapsedMs >= 60_000 && said < 2) return { text: t.composer.sendWaitingLong, said: 2 };
  if (elapsedMs >= 20_000 && said < 1) return { text: t.composer.sendWaiting, said: 1 };
  return null;
}

type Status = 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled' | 'lost' | 'unknown';

/** The server's code for a message that may have left: the connection ended before the mail server's last word. */
export const CHECK_SENT = 'check_sent';

/** What to do with a final status; `null` while it is not final. */
export function outcomeOf(status: Status, code?: string): 'done' | 'reopen' | 'check' | null {
  // Said as a failure, but opening it again would invite to send it twice.
  if (status === 'failed' && code === CHECK_SENT) return 'check';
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
  let said = 0;
  const tick = async () => {
    try {
      const res = await api.call(route('mailSend.sendStatus'), { params: { id: pendingId } });
      const outcome = outcomeOf(res.status, res.code);
      if (outcome === 'reopen') {
        useCompose
          .getState()
          .reopen(draft, res.error ? `${t.composer.sendFailed} ${res.error}` : t.composer.sendFailed);
      } else if (outcome === 'check') {
        useCompose.getState().showToast({ text: t.composer.sendUnknown, stays: true });
      }
      if (outcome) {
        watched.delete(pendingId);
        // « Le serveur vérifie » must not stay after the answer.
        if (outcome === 'done' && said > 0) useCompose.getState().showToast({ text: t.composer.sent });
        return;
      }
      const notice = res.awaitingServer ? waitingNotice(Date.now() - untilMs, said) : null;
      if (notice) {
        said = notice.said;
        useCompose.getState().showToast({ text: notice.text });
      }
    } catch {
      // A failed poll is retried until the deadline.
    }
    if (Date.now() < giveUpAt) setTimeout(tick, pollDelay(Date.now() - untilMs));
    else {
      watched.delete(pendingId);
      useCompose.getState().showToast({ text: t.composer.sendUnknown, stays: true });
    }
  };
  setTimeout(tick, Math.max(0, untilMs - Date.now()) + 1_000);
}

/** Undo: cancels the held send and reopens the message as it was. */
export async function undoHeldSend(pendingId: string, draft: ComposeDraft) {
  const store = useCompose.getState();
  useCompose.setState((st) => ({ undoing: st.undoing + 1 }));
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
  } finally {
    // After the message or the notice is there: a window of its own closes once it has neither.
    useCompose.setState((st) => ({ undoing: st.undoing - 1 }));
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
