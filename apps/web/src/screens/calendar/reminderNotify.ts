// A reminder that comes due while a page is open (the `calendar_reminder` WebSocket event, specs/ws.md): a desktop
// notification when the user is not looking at the page and has allowed them. Its tag is the one of the service
// worker's Web Push (`reminder:<key>`), so a browser that gets both shows one. The page's toast (ReminderToasts)
// shows the reminder in any case, the only sign when notifications are refused.
import type { WsServerEvent } from '@plimail/contract';
import { keepNote } from '../../app/pageNotes.ts';
import { readPrefs } from '../../pwa/prefs.ts';
import { tr } from './moreStrings.ts';
import { reminderWhen } from './reminderText.ts';

export type WsReminder = Extract<WsServerEvent, { type: 'calendar_reminder' }>;

export type NotifyEnv = {
  supported(): boolean;
  permission(): NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  /** The user is looking at this page: visible and focused. */
  watching(): boolean;
  /** "Hide content" of Réglages › Notifications: the title and the place stay off the screen. */
  hideContent(): Promise<boolean>;
  show(title: string, options: NotificationOptions & { data: { path: string } }, onClick: () => void): void;
};

export const browserNotifyEnv: NotifyEnv = {
  supported: () => typeof window !== 'undefined' && 'Notification' in window,
  permission: () => Notification.permission,
  requestPermission: () => Notification.requestPermission(),
  watching: () => document.visibilityState === 'visible' && document.hasFocus(),
  hideContent: async () => (await readPrefs()).hideContent,
  show(title, options, onClick) {
    try {
      const n = keepNote(new Notification(title, options));
      n.onclick = () => {
        window.focus();
        onClick();
        n.close();
      };
    } catch {
      // Chrome on Android has no `new Notification`: the service worker shows it, and opens `data.path` on a click.
      void navigator.serviceWorker
        ?.getRegistration('/')
        .then((reg) => reg?.showNotification(title, options))
        .catch(() => undefined);
    }
  },
};

let env: NotifyEnv = browserNotifyEnv;

export function notifyEnv(): NotifyEnv {
  return env;
}

/** Replaces the browser layer (tests). */
export function setNotifyEnv(next: NotifyEnv) {
  env = next;
}

/** Shows the reminder as a desktop notification when it should; resolves to whether one went up. */
export async function notifyReminder(
  event: WsReminder,
  open: (url: string) => void,
  now: Date = new Date(),
): Promise<boolean> {
  const n = env;
  if (!n.supported() || n.permission() !== 'granted' || n.watching()) return false;
  const hidden = await n.hideContent().catch(() => false);
  const start = event.allDay ? new Date(`${event.start.slice(0, 10)}T00:00:00`) : new Date(event.start);
  if (Number.isNaN(start.getTime())) return false;
  const when = reminderWhen(start, event.allDay, now);
  const body = hidden ? when : [when, event.location].filter(Boolean).join(' · ');
  try {
    n.show(
      hidden ? tr.notice.kind : `${tr.notice.kind} · ${event.summary || tr.notice.untitled}`,
      {
        body,
        tag: `reminder:${event.key}`,
        icon: '/icon-calendar-192.png',
        badge: '/badge-calendar-96.png',
        data: { path: event.url },
      },
      () => open(event.url),
    );
    return true;
  } catch {
    return false;
  }
}
