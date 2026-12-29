// The `push` event of `/ws` (specs/ws.md#push): what Web Push would have brought, for a browser where it does not work.
// The service worker shows it as it shows a push (same card, same click, nothing while the user looks at Plimail), once
// for all the tabs. Without a worker (a private window of Firefox), or with one from before this event, the page does.
import type { WsServerEvent } from '@plimail/contract';
import { readPrefs } from '../pwa/prefs.ts';
import { pt } from '../settings/notifications/copy.ts';
import { notifiesItself, onPushChoice, pushChoice } from '../settings/notifications/pushChoice.ts';
import { forgetPushSync, startPush } from '../settings/notifications/pushStore.ts';
import { keepNote } from './pageNotes.ts';

export type WsPush = Extract<WsServerEvent, { type: 'push' }>;
type Worker = Pick<ServiceWorker, 'postMessage'>;
type Registration = {
  active: Worker | null;
  showNotification(title: string, options?: NotificationOptions): Promise<void>;
};

export type DesktopEnv = {
  allowed(): boolean;
  registration(): Promise<Registration | undefined>;
  /** The user is looking at this page. */
  watching(): boolean;
  show(title: string, options: NotificationOptions, onClick: () => void): void;
  /** How long the worker has to say it took the push. */
  answerMs: number;
};

export const browserDesktopEnv: DesktopEnv = {
  allowed: () => typeof Notification !== 'undefined' && Notification.permission === 'granted',
  registration: async () => navigator.serviceWorker?.getRegistration('/'),
  watching: () => document.visibilityState === 'visible' && document.hasFocus(),
  show(title, options, onClick) {
    const n = keepNote(new Notification(title, options));
    n.onclick = () => {
      window.focus();
      onClick();
      n.close();
    };
  },
  answerMs: 3_000,
};

/** The worker answers `true` on the port as soon as it has the push; an older one says nothing. */
function handToWorker(worker: Worker, event: WsPush, answerMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const done = (taken: boolean) => {
      clearTimeout(timer);
      port1.close();
      resolve(taken);
    };
    const timer = setTimeout(() => done(false), answerMs);
    port1.onmessage = (e) => done(e.data === true);
    worker.postMessage({ type: 'PUSH', id: event.id, payload: event.payload }, [port2]);
  });
}

const SEEN = 'plimail.push.seen';
const KEEP = 50;

/** One tab of the browser takes each push. The one being looked at takes it first, and then shows nothing. */
async function claim(id: string, watching: boolean): Promise<boolean> {
  if (!watching) await new Promise((resolve) => setTimeout(resolve, 150));
  const take = () => {
    try {
      const seen = JSON.parse(localStorage.getItem(SEEN) ?? '[]') as string[];
      if (seen.includes(id)) return false;
      localStorage.setItem(SEEN, JSON.stringify([...seen, id].slice(-KEEP)));
    } catch {
      // No storage: the tag of the notification still makes one of two.
    }
    return true;
  };
  return navigator.locks ? navigator.locks.request('plimail-push', async () => take()) : take();
}

/**
 * Tells `own` whether this page shows the notifications itself, now and at each change, and puts right once per page
 * load and sign-in what the user turned on in this browser, without a word (`pushStore.ts`): the server ends a
 * subscription with the session that made it. Returns the end of it.
 */
export function watchPush(userId: string, own: (notify: boolean) => void): () => void {
  const tell = () => own(notifiesItself(userId));
  tell();
  if (pushChoice(userId) !== 'off') void startPush(userId);
  const unlisten = onPushChoice(tell);
  return () => {
    unlisten();
    forgetPushSync(userId);
  };
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The page's own card: the words of the worker's (`swCore.ts` `cardFor`), which no page may import. */
export function pageCard(p: WsPush['payload'], hidden: boolean) {
  const chat = p.kind === 'chat_message';
  const count = typeof p.count === 'number' && p.count > 1 ? p.count : 1;
  const messageId = text(p.messageId);
  const mailId = /^\/\?m=([\w-]+)$/.exec(text(p.url))?.[1];
  const url = text(p.url);
  const path = mailId ? `/mail?m=${mailId}` : /^\/[^/]/.test(url) ? url : chat ? '/chat' : '/mail';
  const body = chat
    ? hidden
      ? p.mention === true
        ? pt.card.mention
        : pt.card.one
      : text(p.body)
    : count > 1
      ? pt.card.many(count)
      : hidden
        ? pt.card.one
        : text(p.body);
  return {
    title: hidden ? 'Plimail' : text(p.title) || 'Plimail',
    options: {
      body,
      icon: chat ? '/icon-chat-192.png' : '/icon-192.png',
      badge: chat ? '/badge-chat-96.png' : '/badge-96.png',
      tag: chat ? text(p.key) : count === 1 && messageId ? `msg:${messageId}` : 'new-mail',
      data: { path, ...(messageId ? { messageId } : {}) },
    },
    path,
  };
}

export async function showPush(
  event: WsPush,
  open: (path: string) => void,
  env: DesktopEnv = browserDesktopEnv,
): Promise<void> {
  if (!env.allowed()) return;
  const reg = await env.registration().catch(() => undefined);
  if (reg?.active && (await handToWorker(reg.active, event, env.answerMs))) return;
  const watching = env.watching();
  if (!(await claim(event.id, watching)) || watching) return;
  const { hideContent } = await readPrefs();
  const card = pageCard(event.payload, hideContent);
  // The worker's notification outlives the tab and works on Android, where a page cannot make one.
  if (reg?.active) await reg.showNotification(card.title, card.options);
  else env.show(card.title, card.options, () => open(card.path));
}
