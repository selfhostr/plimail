// Starts the `/ws` connection once signed in. Each event goes through `applyEvent` into the query cache and
// into the sync state, in batches (eventBatch.ts); every reconnect invalidates the whole cache, since missed
// events are not replayed.
import { createWsManager, type WsManager } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { closeForEvent } from '../pwa/closeRead.ts';
import { isOwnFlagEcho } from '../screens/mail/ownFlags.ts';
import { soundForEvent } from '../sounds/useSound.ts';
import { createActivityReporter } from './activity.ts';
import { createEventBatcher } from './eventBatch.ts';
import { whenFirstScreenReady } from './firstScreen.ts';
import { desktopPush, reminderNotify } from './lazy.ts';
import { liveTap } from './liveTap.ts';
import { shortenLists } from './longLists.ts';
import { setPushUp } from './push.ts';
import { syncStoreFor } from './sync.ts';

/** `uid`: the user the page shows; the server refuses the socket of another user's session. */
export function wsUrl(location: Pick<Location, 'protocol' | 'host'>, uid?: string): string {
  const base = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
  return uid ? `${base}?uid=${encodeURIComponent(uid)}` : base;
}

/** One socket per signed-in user: a switch to another user closes it and opens the new user's. */
export function useLiveUpdates(enabled: boolean, userId?: string) {
  const queryClient = useQueryClient();
  const router = useRouter();
  // A click on a reminder's notification opens the agenda on its event, through the router (no reload).
  const open = useRef<(url: string) => void>(() => {});
  open.current = (url) => void router.navigate({ href: url });
  useEffect(() => {
    if (!enabled) return;
    const sync = syncStoreFor(queryClient);
    const batcher = createEventBatcher(
      queryClient,
      (event) => sync.dispatch(event),
      undefined,
      isOwnFlagEcho,
    );
    // The server holds a chat push back only while it knows the user looks at the message (specs/ws.md#activity).
    let activity: ReturnType<typeof createActivityReporter> | null = null;
    const manager: WsManager = createWsManager({
      url: wsUrl(window.location, userId),
      onEvent: (event) => {
        if (event.type === 'connected') activity?.connected();
        if (event.type === 'calendar_reminder') {
          // Its strings are the agenda's: fetched when the first reminder comes due, not with the first screen.
          void reminderNotify()
            .then((m) => m.notifyReminder(event, (url) => open.current(url)))
            .catch((err) => console.warn('reminder: not shown', err));
        }
        if (event.type === 'push') {
          void desktopPush()
            .then((m) => m.showPush(event, (url) => open.current(url)))
            .catch((err) => console.warn('push: not shown', err));
          return;
        }
        closeForEvent(event);
        soundForEvent(queryClient, event);
        liveTap.onEvent?.(event);
        batcher.push(event);
      },
      invalidateAll: () => {
        batcher.flush();
        shortenLists(queryClient, () => true);
        void queryClient.invalidateQueries();
      },
      // Ended or locked elsewhere: the gate shows the sign-in page or the lock at once.
      onSessionRefused: () => void queryClient.invalidateQueries({ queryKey: ['auth.me'] }),
      onStatus: (status) => {
        sync.setStatus(status);
        setPushUp(status === 'open');
      },
      // As the answers (api.ts): strict in dev and tests, tolerant of a later server in the shipped app.
      unknownValues: import.meta.env.PROD ? 'apply' : 'refuse',
      onInvalidFrame: (raw, reason) => console.warn(`ws: ignored frame (${reason})`, raw),
    });
    const revive = () => {
      if (document.visibilityState === 'visible') manager.revive();
    };
    activity = createActivityReporter({ send: (message) => manager.send(message) });
    liveTap.send = manager.send;
    // The notifications of this browser are looked after once the first screen is drawn, not with it.
    let stopped = false;
    let unwatch: (() => void) | undefined;
    if (userId)
      void whenFirstScreenReady()
        .then(desktopPush)
        .then((m) => {
          if (!stopped) unwatch = m.watchPush(userId, (own) => activity?.setNotify(own));
        })
        .catch((err) => console.warn('push: not checked', err));
    manager.start();
    document.addEventListener('visibilitychange', revive);
    window.addEventListener('online', revive);
    return () => {
      stopped = true;
      unwatch?.();
      document.removeEventListener('visibilitychange', revive);
      window.removeEventListener('online', revive);
      activity?.stop();
      liveTap.send = undefined;
      liveTap.onEvent?.(null);
      manager.stop();
      batcher.stop();
      setPushUp(false);
    };
  }, [enabled, userId, queryClient]);
}
