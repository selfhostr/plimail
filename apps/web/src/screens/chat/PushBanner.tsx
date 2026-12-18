// « Recevoir les notifications de la messagerie sur cet ordinateur »: the one discreet bar that offers Web Push in
// the chat. Until now the only way to subscribe a browser was Réglages > Notifications, which nothing pointed to,
// so no browser ever got the chat's pushes. It shows while this browser is neither subscribed nor blocked, and
// goes away for good on « Pas maintenant » (the avatar menu still offers it, and Réglages shows the state).
import { Button } from '@plimail/ui';
import { useMutation } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import {
  type BrowserPushState,
  enableBrowserPush,
  pushFailure,
  readBrowserPush,
} from '../../settings/notifications/browserPush.ts';
import s from './Chat.module.css';
import { tc } from './strings.ts';

const DISMISSED = 'plimail.chat.pushBanner';

function dismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED) === 'dismissed';
  } catch {
    return false;
  }
}

/** This browser's push state, read again after each change; `enable` asks the permission and subscribes. */
export function useChatPush() {
  const [state, setState] = useState<BrowserPushState>({ kind: 'loading' });
  const refresh = useCallback(async () => {
    try {
      setState(await readBrowserPush());
    } catch {
      setState({ kind: 'off' });
    }
  }, []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const enable = useMutation({ mutationFn: enableBrowserPush, onSettled: refresh });
  const error = enable.isError
    ? pushFailure(enable.error) === 'not_configured'
      ? tc.push.notConfigured
      : tc.push.failed
    : null;
  const canEnable = state.kind === 'ask' || state.kind === 'off';
  return { state, canEnable, enable: () => enable.mutate(), pending: enable.isPending, error };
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
