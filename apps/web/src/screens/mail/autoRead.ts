// Opening a message marks it read as the user's `markReadBehavior` says: at once (`immediate`), after
// `markReadDelay` seconds (`delay`), or never by itself (`manual`). Once per message: marking it unread
// again from the menu sticks.
import { useEffect, useEffectEvent, useRef } from 'react';
import { markReadDelayOf, usePreferencesQuery } from '../../settings/prefs.ts';

export function useAutoRead(
  detail: { id: string; is_read: boolean } | undefined,
  setRead: (id: string, read: boolean) => void,
) {
  const prefs = usePreferencesQuery();
  // Until the preferences answer, nothing is marked: `manual` must not be overtaken. If they fail, the default holds.
  const mode = prefs.data
    ? (prefs.data.markReadBehavior ?? 'immediate')
    : prefs.isPending
      ? null
      : 'immediate';
  const delayMs = markReadDelayOf(prefs.data) * 1000;
  const handled = useRef<string | null>(null);
  const isRead = useRef(false);
  isRead.current = detail?.is_read ?? false;
  const mark = useEffectEvent((id: string) => setRead(id, true));
  const id = detail?.id;
  useEffect(() => {
    if (id === undefined || mode === null || handled.current === id) return;
    if (mode === 'manual' || isRead.current) {
      handled.current = id;
      return;
    }
    const run = () => {
      handled.current = id;
      if (!isRead.current) mark(id);
    };
    if (mode === 'immediate') {
      run();
      return;
    }
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  }, [id, mode, delayMs]);
}
