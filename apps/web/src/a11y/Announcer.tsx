import { useEffect, useRef } from 'react';
import { useUnreadCounts } from '../app/api.ts';
import { announce, useAnnouncement } from './announce.ts';
import { ta11y } from './strings.ts';

/**
 * The page's polite live region, always present and visually hidden, and what it says on its own: new mail.
 * The text is keyed by its id so that the same message twice in a row is still a change.
 */
export function Announcer() {
  useNewMailAnnouncement();
  const message = useAnnouncement();
  return (
    <div className="sr-only" aria-live="polite" aria-atomic="true" data-announcer="">
      {message.text ? <span key={message.id}>{message.text}</span> : null}
    </div>
  );
}

/** The unread count going up, on any screen; not the first count, nor mail being read. */
function useNewMailAnnouncement() {
  const total = useUnreadCounts().data?.total;
  const previous = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (total === undefined) return;
    const before = previous.current;
    previous.current = total;
    if (before !== undefined && total > before) announce(ta11y.newMail(total - before, total));
  }, [total]);
}
