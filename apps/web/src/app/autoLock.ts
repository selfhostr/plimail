// Locks the session after a stretch with no input, when a lock PIN exists and `autoLockMinutes` is set.
// The lock itself is the server's (`auth.lock`, then 423 on every call): this only decides when to ask for it.
import { route } from '@plimail/client';
import { useEffect } from 'react';
import { forgetUnlockedKeys } from '../pgp/session.ts';
import { useCallLive } from '../rooms/callStore.ts';
import { api } from './api.ts';
import { saveUnsaved } from './unsaved.ts';

/** `autoLockMinutes` is stored as text by the old backend and sent as a number by newer clients. */
export function autoLockMs(value: unknown): number {
  const minutes = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : 0;
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : 0;
}

/** The idle delay during a call, when the user's own is shorter. */
export const CALL_IDLE_MS = 2 * 60 * 60_000;

const ACTIVITY = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'] as const;

/**
 * Compares timestamps on a timer and on refocus rather than arming one timeout: a timeout is frozen in a
 * background tab, so an idle session might never lock.
 */
export function useAutoLock(opts: { enabled: boolean; ms: number; onLock: () => void }): void {
  const { enabled, ms, onLock } = opts;
  // A call is not keyboard or mouse input, so a long listen would lock the person out of their own call: while one
  // runs the idle delay is the longer of the user's and CALL_IDLE_MS, counted from the start of the call, and the
  // full delay starts again when it ends. Never held for good: a call left open and forgotten still locks, and a
  // lock ends the call. A manual lock ends it too, on the server.
  const inCall = useCallLive();
  useEffect(() => {
    if (!enabled || ms <= 0) return;
    const limit = inCall ? Math.max(ms, CALL_IDLE_MS) : ms;
    let last = Date.now();
    const check = () => {
      if (Date.now() - last < limit) return false;
      last = Date.now();
      onLock();
      return true;
    };
    // The time already passed is looked at first: on waking up, a move of the mouse can come before any timer.
    const bump = () => {
      if (!check()) last = Date.now();
    };
    for (const e of ACTIVITY) window.addEventListener(e, bump, { passive: true });
    document.addEventListener('visibilitychange', check);
    const timer = setInterval(check, Math.min(15_000, Math.max(250, limit / 4)));
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      for (const e of ACTIVITY) window.removeEventListener(e, bump);
    };
  }, [enabled, ms, onLock, inCall]);
}

/** What the lock leaves for a message to reach the server first: nothing is saved behind it. */
const SAVE_MS = 2_000;

export async function lockNow(signal?: AbortSignal): Promise<unknown> {
  forgetUnlockedKeys();
  await saveUnsaved(SAVE_MS);
  return api.call(route('auth.lock'), {}, signal ? { signal } : undefined);
}
