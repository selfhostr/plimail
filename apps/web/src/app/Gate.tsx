import { LockedError, SessionExpiredError } from '@plimail/client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { type ReactNode, Suspense, useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useOfflineMode } from '../offline/offline.ts';
import { sessionIsOver } from '../screens/auth/session.ts';
import { usePreferencesQuery } from '../settings/prefs.ts';
import { showChosenTheme } from '../theme.ts';
import { type Me, useMe } from './api.ts';
import { autoLockMs, lockNow, useAutoLock } from './autoLock.ts';
import s from './Gate.module.css';
import { LockScreen } from './lazy.ts';
import { leave, leftElsewhere, noteShown, shownUser, watchOtherTabs } from './leave.ts';
import { useLiveUpdates } from './live.ts';
import { unfinishedLock, useMark, useRetry } from './unfinished.ts';
import { watchAway } from './unsaved.ts';

/** Locks the session after the idle time of Réglages > Sécurité; mounted only while unlocked and a PIN exists. */
function AutoLock() {
  const prefs = usePreferencesQuery();
  const ms = autoLockMs(prefs.data?.autoLockMinutes);
  useAutoLock({
    enabled: true,
    ms,
    // Here first, at once: on waking up there is often no network yet. `useUnfinishedLock` tells the server.
    onLock: () => unfinishedLock.set('1'),
  });
  return null;
}

/** Whether this browser is locked while the server may not know yet; sends the lock until it does. */
function useUnfinishedLock(): boolean {
  const queryClient = useQueryClient();
  const waiting = useMark(unfinishedLock) !== null;
  const attempt = useCallback(
    async (signal: AbortSignal, current: () => boolean) => {
      try {
        await lockNow(signal);
      } catch (err) {
        if (err instanceof SessionExpiredError) {
          if (!current()) return;
          // Over: the gate leaves, which clears the mark. The app stays mounted until then, with what it holds.
          await queryClient.refetchQueries({ queryKey: ['auth.me'] });
          if (queryClient.getQueryState(['auth.me'])?.status === 'success') unfinishedLock.clear();
          return;
        }
        if (!(err instanceof LockedError)) throw err;
      }
      // The PIN was typed meanwhile (LockScreen.tsx): the server has the last word at the next call.
      if (!current()) return;
      queryClient.setQueryData<{ user: Me }>(['auth.me'], (old) =>
        old ? { user: { ...old.user, locked: true } } : old,
      );
      unfinishedLock.clear();
    },
    [queryClient],
  );
  useRetry(waiting, attempt);
  return waiting;
}

/** Remembers the focused element and the place of the caret in it; the function returned gives them back. */
function keepFocus(): () => void {
  const focused = document.activeElement;
  const selection = document.getSelection();
  const range =
    selection?.rangeCount && focused?.contains(selection.getRangeAt(0).startContainer)
      ? selection.getRangeAt(0).cloneRange()
      : null;
  return () => {
    // Once the app is drawn again: a hidden element cannot take the focus.
    requestAnimationFrame(() => {
      if (!(focused instanceof HTMLElement) || !focused.isConnected) return;
      // An open window may have taken it first, for itself: what it holds still gets it back.
      const now = document.activeElement;
      if (now && now !== focused && !now.contains(focused)) return;
      focused.focus({ preventScroll: true });
      if (range && document.activeElement === focused) {
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    });
  };
}

/**
 * The lock screen, over everything. A window of the app (attachment viewer, Réglages, a menu) is not inside the app's
 * element but beside it, in <body>: hiding the app alone left it readable over the lock. So the lock stands in <body>
 * too, and nothing else of <body> is drawn meanwhile (Gate.module.css). `data-react-aria-top-layer`: an open window makes
 * the rest of the page inert and keeps the focus to itself, except for an element that says this.
 */
function Lock({ user }: { user: Me | undefined }) {
  // Where the keyboard was, read before the lock takes it. A window that had it (compose, the viewer) hears no key
  // until it has it again, and the letters typed would be shortcuts of the list behind.
  const [giveBack] = useState(keepFocus);
  useEffect(() => giveBack, [giveBack]);
  useLayoutEffect(() => {
    document.documentElement.dataset.locked = '';
    return () => {
      delete document.documentElement.dataset.locked;
    };
  }, []);
  return createPortal(
    <div className={s.lock} data-react-aria-top-layer="true">
      {/* A chunk of its own: only a locked session needs it. The app stays hidden meanwhile. */}
      <Suspense fallback={null}>
        <LockScreen user={user} />
      </Suspense>
    </div>,
    document.body,
  );
}

/**
 * Shows the app once `auth.me` answers. No session: the sign-in page, which comes back here. A locked
 * session: the lock screen, with the app kept mounted (hidden) once it has been shown.
 */
export function Gate({ children }: { children: ReactNode }) {
  const me = useMe();
  const router = useRouter();
  const queryClient = useQueryClient();
  const lockWaiting = useUnfinishedLock();
  const locked = lockWaiting || me.data?.user.locked === true || me.error instanceof LockedError;
  const ready = me.isSuccess && !locked;
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (ready) setOpened(true);
  }, [ready]);
  const userId = me.data?.user.id;
  useLiveUpdates(ready, userId);
  useOfflineMode(queryClient, userId);
  useEffect(
    () => (userId ? watchOtherTabs(router, queryClient, userId) : undefined),
    [router, queryClient, userId],
  );
  useEffect(() => (userId ? watchAway(userId) : undefined), [userId]);
  const expired = sessionIsOver(me.error);
  // A dead session leaves nothing behind in the browser. Opening the app signed out is not an expiry: no notice.
  // Before the paint: `leave` hides the windows of the app too.
  useLayoutEffect(() => {
    if (!expired) return;
    void leave(router, queryClient, {
      redirect: router.state.location.href,
      notice: shownUser() ? 'expired' : undefined,
      unsaved: 'keep',
    });
  }, [expired, router, queryClient]);

  // Expired, an app that was open stays mounted, hidden, until `leave` has taken what it was writing.
  const blank = me.isPending || (expired && !opened);
  // Any other failure of `auth.me` (offline, server error) leaves the app to show its own errors.
  const showApp = ready || opened || (me.isError && !locked);
  // The page's memory belongs to the first user it shows: for anyone else it is loaded again, before the paint.
  useLayoutEffect(() => {
    if (!ready || !userId) return;
    const before = shownUser();
    if (before !== null && before !== userId) void leftElsewhere(router, queryClient, before);
    else noteShown(userId);
  }, [ready, userId, router, queryClient]);
  // Before the paint that shows the app or its lock screen, never on the empty page before it: a visitor without a
  // session goes from here to the sign-in page, which follows the computer.
  useLayoutEffect(() => {
    if (!blank) showChosenTheme();
  }, [blank]);

  if (blank) return null;
  return (
    <>
      {ready && me.data?.user.hasLockPin ? <AutoLock /> : null}
      {locked ? <Lock user={me.data?.user} /> : null}
      {showApp ? (
        // Keyed by user: another user signing in mounts the app afresh, with no state of the previous one.
        <div className={s.app} hidden={locked || expired} key={userId}>
          {children}
        </div>
      ) : null}
    </>
  );
}
