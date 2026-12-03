// Locks the session after a stretch with no input, when a lock PIN exists and `autoLockMinutes` is set.
// The lock itself is the server's (`auth.lock`, then 423 on every call): this only decides when to ask for it.
import { route } from '@plimail/client';
import { useEffect } from 'react';
import { forgetUnlockedKeys } from '../pgp/session.ts';
import { api } from './api.ts';

/** `autoLockMinutes` is stored as text by the old backend and sent as a number by newer clients. */
export function autoLockMs(value: unknown): number {
  const minutes = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : 0;
  return Number.isFinite(minutes) && minutes > 0 ? minutes * 60_000 : 0;
}

const ACTIVITY = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'wheel'] as const;

/**
 * Compares timestamps on a timer and on refocus rather than arming one timeout: a timeout is frozen in a
 * background tab, so an idle session might never lock.
 */
export function useAutoLock(opts: { enabled: boolean; ms: number; onLock: () => void }): void {
  const { enabled, ms, onLock } = opts;
  useEffect(() => {
    if (!enabled || ms <= 0) return;
    let last = Date.now();
    const bump = () => {
      last = Date.now();
    };
    const check = () => {
      if (Date.now() - last >= ms) {
        last = Date.now();
        onLock();
      }
    };
    for (const e of ACTIVITY) window.addEventListener(e, bump, { passive: true });
    document.addEventListener('visibilitychange', check);
    const timer = setInterval(check, Math.min(15_000, Math.max(250, ms / 4)));
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
      for (const e of ACTIVITY) window.removeEventListener(e, bump);
    };
  }, [enabled, ms, onLock]);
}

export function lockNow(): Promise<unknown> {
  forgetUnlockedKeys();
  return api.call(route('auth.lock'), {});
}
