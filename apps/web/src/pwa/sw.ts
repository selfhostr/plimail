// The service worker: the application shell for a start without a network, Web Push, and a clean update. It never caches
// `/api`, `/ws` or a mail body (see `strategyFor`), except the pictures of saved pages (`inlineImageKey`). Offline, a body document the page saved in IndexedDB
// answers a failed render request (`offlineRenderKey`). Built to `/sw.js` by `vite.config.ts`.
import {
  appIsInForeground,
  badgeFor,
  cardFor,
  firstTime,
  INLINE_CACHE,
  inlineImageKey,
  kindOf,
  OFFLINE_DB,
  offlineRenderHeaders,
  offlineRenderKey,
  PREFS_CACHE,
  PREFS_KEY,
  type PushData,
  parsePrefs,
  parsePush,
  SHELL_CACHE,
  shellPage,
  strategyFor,
} from './swCore.ts';

// The DOM lib types `self` as a window; this is the worker side of it, with only what is used here.
type Client = { url: string; visibilityState?: string; focused?: boolean; focus(): Promise<unknown> };
type WindowClient = Client & { postMessage(message: unknown, transfer?: Transferable[]): void };
type Notif = { close(): void; data?: { path?: string; messageId?: string } };
type Ev = { waitUntil(p: Promise<unknown>): void };
type Scope = {
  location: { origin: string };
  registration: {
    showNotification(title: string, options: object): Promise<void>;
    getNotifications(filter?: { tag?: string }): Promise<Notif[]>;
  };
  clients: {
    claim(): Promise<void>;
    matchAll(options: object): Promise<WindowClient[]>;
    openWindow(url: string): Promise<unknown>;
  };
  skipWaiting(): Promise<void>;
  navigator: { language?: string; setAppBadge?(n: number): Promise<void>; clearAppBadge?(): Promise<void> };
  addEventListener(type: string, listener: (event: never) => void): void;
};
const sw = self as unknown as Scope;
declare const __BUILD_ID__: string;

/** Never fails: a missing or broken preference is the default. */
async function readPrefs() {
  try {
    const hit = await (await caches.open(PREFS_CACHE)).match(PREFS_KEY);
    return parsePrefs(hit ? await hit.text() : null);
  } catch {
    return parsePrefs(null);
  }
}

sw.addEventListener('install', (() => {
  // No skipWaiting here: a new version waits until the page offers its banner and the user accepts.
}) as () => void);

sw.addEventListener('activate', ((event: Ev) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith('plimail-shell-') && name !== SHELL_CACHE) await caches.delete(name);
      }
      await sw.clients.claim();
    })(),
  );
}) as (e: never) => void);

/** The pushes handed over by the pages of a browser where Web Push does not work (app/desktopPush.ts). */
const handed = new Set<string>();

sw.addEventListener('message', ((
  event: {
    data?: { type?: string; id?: unknown; payload?: unknown };
    source?: { postMessage(m: unknown): void };
    ports?: readonly { postMessage(m: unknown): void }[];
  } & Ev,
) => {
  const { type, id, payload } = event.data ?? {};
  if (type === 'PUSH' && typeof id === 'string' && payload && typeof payload === 'object') {
    event.ports?.[0]?.postMessage(true);
    if (firstTime(handed, id)) event.waitUntil(show(payload as PushData));
  }
  if (event.data?.type === 'SKIP_WAITING') void sw.skipWaiting();
  // Unique per build: the worker file differs on every release, which is what makes a browser fetch the update.
  if (event.data?.type === 'VERSION') event.source?.postMessage({ type: 'VERSION', build: __BUILD_ID__ });
}) as (e: never) => void);

/** The body document the page saved for offline reading, if any. */
async function savedRender(key: string): Promise<Response | null> {
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(OFFLINE_DB.name, OFFLINE_DB.version);
      // The page creates the stores; a worker that opens first finds none and answers nothing.
      req.onupgradeneeded = () => req.transaction?.abort();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      if (!db.objectStoreNames.contains(OFFLINE_DB.renders)) return null;
      const hit = await new Promise<{ html?: string; csp?: string } | undefined>((resolve, reject) => {
        const req = db.transaction(OFFLINE_DB.renders, 'readonly').objectStore(OFFLINE_DB.renders).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (!hit?.html) return null;
      return new Response(hit.html, { headers: offlineRenderHeaders(hit.csp) });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

type FetchEv = {
  request: Request;
  respondWith(r: Promise<Response>): void;
  waitUntil(p: Promise<unknown>): void;
};

sw.addEventListener('fetch', ((event: FetchEv) => {
  const { request } = event;
  const url = new URL(request.url);
  const renderKey = offlineRenderKey(request, url, sw.location.origin);
  if (renderKey) {
    event.respondWith(
      fetch(request).catch(async (err) => (await savedRender(renderKey)) ?? Promise.reject(err)),
    );
    return;
  }
  const imageKey = inlineImageKey(request, url, sw.location.origin);
  if (imageKey) {
    // A picture of a page saved for offline reading comes from Cache Storage; any other goes to the network.
    event.respondWith(
      (async () => {
        try {
          const hit = await (await caches.open(INLINE_CACHE)).match(imageKey);
          if (hit) return hit;
        } catch {
          // no cache: the network answers
        }
        return fetch(request);
      })(),
    );
    return;
  }
  const strategy = strategyFor(request, url, sw.location.origin);
  if (strategy === 'network') return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // The page is keyed by one entry: every client-side route is the same HTML.
      const key = strategy === 'shell-page' ? '/' : request;
      // `ignoreVary`: a server that varies on the origin would have a file kept by a plain request (i18n/keep.ts) refused to
      // the module that imports it. One address is one file here, whoever asks.
      const cached = await cache.match(key, { ignoreVary: true });
      if (strategy === 'immutable' && cached) return cached;
      // `no-cache`: the page is revalidated with the server, never answered from the browser's HTTP cache.
      const fresh = (strategy === 'shell-page' ? fetch('/', { cache: 'no-cache' }) : fetch(request)).then(
        (response) => {
          if (response.ok && response.type === 'basic') void cache.put(key, response.clone());
          return response;
        },
      );
      if (strategy === 'shell-page') return shellPage(fresh, cached);
      if (cached) {
        // A shell file starts from the cached copy now; the next start has the fresh one.
        event.waitUntil(fresh.catch(() => undefined));
        return cached;
      }
      return fresh;
    })(),
  );
}) as (e: never) => void);

/** Asks an open page to play the sound of the kind; true when it does. No answer in time (a frozen tab) is a no. */
async function pageSounds(windows: WindowClient[], kind: string): Promise<boolean> {
  const page = windows.find((w) => w.visibilityState === 'visible') ?? windows[0];
  if (!page) return false;
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => resolve(e.data === true);
    setTimeout(() => resolve(false), 400);
    page.postMessage({ type: 'SOUND', kind }, [port2]);
  });
}

/** Shows what a push brought, whichever way it came. Never rejects. */
function show(data: PushData): Promise<void> {
  return (async () => {
    const prefs = await readPrefs();
    const badge = badgeFor(data, prefs);
    if (badge === 'clear') await sw.navigator.clearAppBadge?.();
    else if (badge !== null && sw.navigator.setAppBadge) {
      await (badge > 0 ? sw.navigator.setAppBadge(badge) : sw.navigator.clearAppBadge?.());
    }
    const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // A new mail has its own sound in the page already (sounds/useSound.ts), chosen in the settings.
    const kind = kindOf(data);
    const silent = kind !== 'mail' && (await pageSounds(windows, kind));
    if (appIsInForeground(windows)) return;
    const card = cardFor(data, prefs, { now: new Date(), locale: sw.navigator.language });
    await sw.registration.showNotification(card.title, { ...card.options, ...(silent && { silent }) });
  })().catch((err) => console.error('push: not shown', err));
}

sw.addEventListener('push', ((event: { data: { text(): string } | null } & Ev) => {
  event.waitUntil(show(parsePush(event.data ? event.data.text() : null)));
}) as (e: never) => void);

sw.addEventListener('notificationclick', ((event: { notification: Notif } & Ev) => {
  event.notification.close();
  const path = event.notification.data?.path ?? '/mail';
  const target = new URL(path, sw.location.origin).href;
  event.waitUntil(
    sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (windows) => {
      const open = windows.find((w) => new URL(w.url).origin === sw.location.origin);
      if (!open) return sw.clients.openWindow(target);
      await open.focus();
      // The page moves with its router, so what is on screen (a draft, a selection) is not reloaded away.
      open.postMessage({ type: 'OPEN', path });
      return undefined;
    }),
  );
}) as (e: never) => void);
