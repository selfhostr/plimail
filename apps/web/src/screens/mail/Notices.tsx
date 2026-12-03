import { IconButton, IconClose } from '@plimail/ui';
import { useSyncExternalStore } from 'react';
import { useLingering } from '../../motion/useLingering.ts';
import { t } from '../../strings.ts';
import s from './MailScreen.module.css';
import { dismissUndo, UNDO_MS, undoLast, useUndoOffer } from './undo.ts';

export type Notice = { id: number; text: string; tone: 'error' | 'info' };

let nextId = 1;
let notices: Notice[] = [];
const listeners = new Set<() => void>();

function set(next: Notice[]) {
  notices = next;
  for (const l of listeners) l();
}

/**
 * Says something about an action. Errors stay until closed: a failure that fades away unread is a silent
 * one. Kept outside React so that an action that fails after the screen changed folder still says so.
 */
export function notify(text: string, tone: Notice['tone'] = 'error') {
  set([...notices.filter((n) => n.text !== text), { id: nextId++, text, tone }].slice(-3));
}

export function dismissNotice(id: number) {
  set(notices.filter((n) => n.id !== id));
}

export function resetNotices() {
  set([]);
}

export function useNotices() {
  const list = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => notices,
    () => notices,
  );
  return { notices: list, notify, dismiss: dismissNotice };
}

/** The bar reaching its end closes the notice (a native listener: React does not map the event everywhere). */
function endWhenBarEnds(el: HTMLElement | null) {
  el?.addEventListener('animationend', () => dismissUndo(), { once: true });
}

/** The screen's errors, and the bar that takes the last action back. */
export function Notices() {
  const { notices, dismiss } = useNotices();
  const { value: offer, leaving } = useLingering(useUndoOffer());
  return (
    <div className={s.notices}>
      {notices.map((n) => (
        <div key={n.id} role={n.tone === 'error' ? 'alert' : 'status'} className={s.notice}>
          <span className={s.noticeText}>{n.text}</span>
          <IconButton
            size="sm"
            aria-label={t.messages.dismiss}
            icon={<IconClose size="sm" />}
            onPress={() => dismiss(n.id)}
          />
        </div>
      ))}
      <div role="status" className={s.undoSlot}>
        {offer ? (
          <div key={offer.id} className={s.notice} data-undo-notice data-leaving={leaving || undefined}>
            <span className={s.noticeText}>{offer.label}</span>
            <button type="button" className={s.undo} onClick={() => undoLast()}>
              {t.messages.undo}
            </button>
            <IconButton
              size="sm"
              aria-label={t.messages.dismiss}
              icon={<IconClose size="sm" />}
              onPress={() => dismissUndo()}
            />
            <span
              aria-hidden="true"
              className={s.undoProgress}
              data-undo-progress
              ref={leaving ? undefined : endWhenBarEnds}
              style={{ animationDuration: `${UNDO_MS}ms` }}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
