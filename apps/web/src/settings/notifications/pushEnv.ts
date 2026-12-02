// Everything the browser offers for Web Push, behind one small object so tests can replace it.
// `?url&no-inline`: a service worker cannot be registered from a data: URL, so Vite must emit the file.
import pushSwUrl from './push-sw.js?url&no-inline';

export type PushSub = { endpoint: string; keys: { p256dh: string; auth: string } };

export type PushEnv = {
  supported(): boolean;
  permission(): NotificationPermission;
  requestPermission(): Promise<NotificationPermission>;
  /** The subscription of this browser for this app, or null. */
  current(): Promise<PushSub | null>;
  /** Registers the service worker and subscribes with the server's public key. */
  subscribe(publicKey: string): Promise<PushSub>;
  /** Removes the subscription of this browser. */
  unsubscribe(): Promise<void>;
};

function keyBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64Url
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(base64Url.length / 4) * 4, '=');
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function toSub(sub: PushSubscription): PushSub {
  const json = sub.toJSON();
  return { endpoint: sub.endpoint, keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' } };
}

async function registration() {
  await navigator.serviceWorker.register(pushSwUrl, { type: 'classic' });
  return navigator.serviceWorker.ready;
}

/** The registration of the push worker (by its file, not by scope), if there is one. */
async function existing() {
  const all = await navigator.serviceWorker.getRegistrations();
  return all.find((r) => (r.active ?? r.waiting ?? r.installing)?.scriptURL.includes('/push-sw'));
}

export const browserPushEnv: PushEnv = {
  supported: () =>
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window,
  permission: () => Notification.permission,
  requestPermission: () => Notification.requestPermission(),
  async current() {
    const reg = await existing();
    const sub = await reg?.pushManager.getSubscription();
    return sub ? toSub(sub) : null;
  },
  async subscribe(publicKey) {
    const reg = await registration();
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(publicKey),
    });
    return toSub(sub);
  },
  async unsubscribe() {
    const reg = await existing();
    const sub = await reg?.pushManager.getSubscription();
    await sub?.unsubscribe();
  },
};

let env: PushEnv = browserPushEnv;

export function pushEnv(): PushEnv {
  return env;
}

/** Replaces the browser layer (tests). */
export function setPushEnv(next: PushEnv) {
  env = next;
}
