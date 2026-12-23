// « Recevoir les notifications de la messagerie sur cet ordinateur »: the one discreet bar that offers Web Push in
// the chat. Until now the only way to subscribe a browser was Réglages > Notifications, which nothing pointed to,
// so no browser ever got the chat's pushes. It shows while this browser is neither subscribed nor blocked, and
// goes away for good on « Pas maintenant » (the avatar menu still offers it, and Réglages shows the state).
import { Button } from '@plimail/ui';
import { useState } from 'react';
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
export function useChatPush() {
  const push = usePushState(useChatMe().data?.userId);
  const error = push.error
    ? {
        blocked: tc.push.blocked,
        not_configured: tc.push.notConfigured,
        other: tc.push.failed,
        disable: tc.push.disableFailed,
      }[push.error]
    : null;
  return { ...push, error };
}

/** The bar is up: it carries the push error itself; otherwise the profile menu's area does. */
export function bannerOpen(canEnable: boolean): boolean {
  return canEnable && !dismissed();
}

export function PushBanner() {
  const push = useChatPush();
  const [hidden, setHidden] = useState(dismissed);
  if (hidden || !push.canEnable) return null;
  return (
    <section className={s.pushBar} aria-label={tc.push.title}>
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
      {push.error && (
        <p className={s.pushError} role="alert">
          {push.error}
        </p>
      )}
    </section>
  );
}
