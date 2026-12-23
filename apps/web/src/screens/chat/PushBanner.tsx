// « Recevoir les notifications de la messagerie sur cet ordinateur »: the one discreet bar that offers Web Push in
// the chat. Until now the only way to subscribe a browser was Réglages > Notifications, which nothing pointed to,
// so no browser ever got the chat's pushes. It shows while this browser is neither subscribed nor blocked, and
// goes away for good on « Pas maintenant » (the avatar menu still offers it, and Réglages shows the state).
import { Button } from '@plimail/ui';
import { useState } from 'react';
import { pt } from '../../settings/notifications/copy.ts';
import { CopyBraveAddress, PushProblem } from '../../settings/notifications/PushProblem.tsx';
import { usePushState } from '../../settings/notifications/pushStore.ts';
import s from './Chat.module.css';
import { useChatMe } from './me.ts';
import { tc } from './strings.ts';

const DISMISSED = 'plimail.chat.pushBanner';

function dismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED) === 'dismissed';
  } catch {
    return false;
  }
}

/** This browser's push state, the same object everywhere on the page (`pushStore.ts`). */
export const useChatPush = () => usePushState(useChatMe().data?.userId);

type Push = ReturnType<typeof useChatPush>;

/**
 * The bar is up: it offers the notifications while nobody answered and nothing is known to fail in this browser, and
 * says what a click just met. A known failure is not said again at the next visit: Réglages keeps it, with « Réessayer ».
 */
export function bannerOpen(push: Pick<Push, 'canEnable' | 'error' | 'known'>): boolean {
  return !dismissed() && (push.error !== null || (push.canEnable && push.known === null));
}

/** What the last click met, in the bar or under the profile. */
export function PushAnswer({ push }: { push: Push }) {
  if (!push.error) return null;
  return (
    <>
      <PushProblem failure={push.error} open={push.state.kind === 'open'} alert />
      <span className={s.pushActions}>
        {push.error.cause === 'brave' && <CopyBraveAddress />}
        <Button onPress={push.dismissError}>{pt.close}</Button>
        {push.error.cause !== 'blocked' && push.error.cause !== 'disable' && (
          <Button variant="primary" isDisabled={push.pending} onPress={push.enable}>
            {pt.retry}
          </Button>
        )}
      </span>
    </>
  );
}

export function PushBanner() {
  const push = useChatPush();
  const [hidden, setHidden] = useState(dismissed);
  if (hidden || !bannerOpen(push)) return null;
  return (
    <section className={s.pushBar} aria-label={tc.push.title}>
      {push.error ? (
        <PushAnswer push={push} />
      ) : (
        <>
          <p className={s.pushText}>{tc.push.banner}</p>
          <span className={s.pushActions}>
            <Button
              onPress={() => {
                try {
                  window.localStorage.setItem(DISMISSED, 'dismissed');
                } catch {
                  // Private mode: it comes back next time.
                }
                setHidden(true);
              }}
            >
              {tc.push.later}
            </Button>
            <Button variant="primary" isDisabled={push.pending} onPress={push.enable}>
              {tc.push.enable}
            </Button>
          </span>
        </>
      )}
    </section>
  );
}
