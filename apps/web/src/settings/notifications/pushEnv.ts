// Everything the browser offers for Web Push, behind one small object so tests can replace it.
// The worker is the app's own (`src/pwa/sw.ts`, served at `/sw.js`): it handles the push and also the app shell.

export type PushSub = { endpoint: string; keys: { p256dh: string; auth: string } };

export type PushEnv = {
  /** Web Push: a service worker and a push manager. */
  supported(): boolean;
  /** The browser can show a notification of a page, with or without Web Push. */
  notifications(): boolean;
  /** Brave, which looks like Chrome but ships with Google's push service turned off. */
  brave(): Promise<boolean>;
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

export function sameKey(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.length) return false;
  const x = new Uint8Array(a);
  return x.every((v, i) => v === b[i]);
}

function toSub(sub: PushSubscription): PushSub {
  const json = sub.toJSON();
  return { endpoint: sub.endpoint, keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' } };
}

async function registration() {
  await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
  return navigator.serviceWorker.ready;
}

/** The registration of the app's worker, if there is one. */
async function existing() {
  return navigator.serviceWorker.getRegistration('/');
}

export const browserPushEnv: PushEnv = {
  supported: () =>
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window,
  notifications: () => typeof window !== 'undefined' && 'Notification' in window,
  async brave() {
    const brave = (navigator as { brave?: { isBrave?: () => Promise<boolean> } }).brave;
    return (await brave?.isBrave?.().catch(() => false)) === true;
  },
  permission: () => Notification.permission,
  requestPermission: () => Notification.requestPermission(),
  async current() {
    if (!('serviceWorker' in navigator)) return null;
    const reg = await existing();
    const sub = await reg?.pushManager.getSubscription();
    return sub ? toSub(sub) : null;
  },
  async subscribe(publicKey) {
    const reg = await registration();
    // A subscription made with another key makes `subscribe` throw InvalidStateError: replace it.
    const old = await reg.pushManager.getSubscription();
    if (old && !sameKey(old.options.applicationServerKey, keyBytes(publicKey))) await old.unsubscribe();
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(publicKey),
    });
    return toSub(sub);
  },
  async unsubscribe() {
    if (!('serviceWorker' in navigator)) return;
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
