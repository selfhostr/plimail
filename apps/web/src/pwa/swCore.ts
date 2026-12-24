// The decisions of the service worker, as pure functions so Vitest can test them. `sw.ts` is the thin shell
// around them. The worker caches the application shell and nothing else: an API answer or a mail body is private
// data and must never reach Cache Storage.

export const SHELL_CACHE = 'plimail-shell-v1';
/** Not a shell cache: it holds the notification preferences the page writes for the worker to read. */
export const PREFS_CACHE = 'plimail-prefs';
export const PREFS_KEY = '/__prefs.json';

export type NotifyPrefs = { hideContent: boolean; noBadge?: boolean };
export const defaultPrefs: NotifyPrefs = { hideContent: false };

/** Paths the backend answers itself; they are never cached, whatever the method or the destination. */
const BACKEND_PATH = /^\/(?:api|ws|oauth|auth\/oidc|recovery-email|carddav|\.well-known)(?:\/|$)/;

/** Built files carry a content hash in their name, so a cached copy can never be stale. */
const IMMUTABLE_PATH = /^\/assets\/.+-[\w-]{6,}\.[a-z0-9]+$/i;

const SHELL_FILES = new Set([
  '/manifest.webmanifest',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/badge-96.png',
  '/icon-chat-192.png',
  '/icon-calendar-192.png',
  '/badge-chat-96.png',
  '/badge-calendar-96.png',
  '/favicon.svg',
]);

export type Strategy = 'immutable' | 'shell-page' | 'shell-file' | 'network';

/**
 * The page's offline database (`offline/store.ts`), named here again because the worker must not import page
 * modules: a module both import becomes a shared chunk, and a classic service worker cannot load one.
 * A test checks the two agree.
 */
export const OFFLINE_DB = { name: 'plimail-offline', version: 1, renders: 'renders' } as const;

/**
 * Cache Storage's one private cache: the pictures of the rendered pages saved for offline reading
 * (`offline/inlineImages.ts`), one entry per hash. Named here again for the same reason as `OFFLINE_DB`.
 */
export const INLINE_CACHE = 'plimail-inline-v1';

const INLINE_IMAGE_ROUTE = /^\/api\/mail\/inline\/([\w-]+)$/;

/**
 * The cache key of a request for a mail picture: its path, without the signature (one entry per hash, whatever
 * the signature of the page that asked). The worker answers from the cache when it has the picture and goes to
 * the network otherwise; it never stores one itself (the page does, only for the pages it saved).
 */
export function inlineImageKey(
  request: { method: string },
  url: { origin: string; pathname: string },
  origin: string,
): string | null {
  if (request.method !== 'GET' || url.origin !== origin) return null;
  return INLINE_IMAGE_ROUTE.test(url.pathname) ? `${origin}${url.pathname}` : null;
}

const RENDER_PATH =
  /^\/api\/mail\/messages\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/render$/i;

/**
 * The offline copy a failed render request may fall back to: the key under which the page saved that body's
 * document (`offline/persist.ts`, store `renders`), or null for anything else. The worker still asks the
 * network first and uses the copy only when the network fails; the copy lives in IndexedDB, written by the
 * page, never in Cache Storage.
 */
export function offlineRenderKey(
  request: { method: string },
  url: { origin: string; pathname: string; searchParams: URLSearchParams },
  origin: string,
): string | null {
  if (request.method !== 'GET' || url.origin !== origin) return null;
  const id = RENDER_PATH.exec(url.pathname)?.[1];
  if (!id) return null;
  const theme = url.searchParams.get('theme') === 'light' ? 'light' : 'dark';
  return `${id.toLowerCase()}:${theme}`;
}

/** Headers of an offline body: the stored CSP (the render route's own), never sniffed, never cached. */
export function offlineRenderHeaders(csp: string | undefined): Record<string, string> {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': csp || "sandbox; default-src 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, no-store',
  };
}

export function strategyFor(
  request: { method: string; mode: string },
  url: { origin: string; pathname: string },
  origin: string,
): Strategy {
  if (request.method !== 'GET' || url.origin !== origin) return 'network';
  if (BACKEND_PATH.test(url.pathname)) return 'network';
  if (request.mode === 'navigate') return 'shell-page';
  if (IMMUTABLE_PATH.test(url.pathname)) return 'immutable';
  if (SHELL_FILES.has(url.pathname)) return 'shell-file';
  return 'network';
}

/**
 * The answer to a navigation: the network's page, so that the page never names chunks of a build the server
 * no longer serves (each deploy removes them, and the first lazy chunk then fails). The cached page only
 * stands in when the network fails (offline) or answers an error (the server restarting).
 */
export async function shellPage(fresh: Promise<Response>, cached: Response | undefined): Promise<Response> {
  try {
    const response = await fresh;
    if (response.ok || !cached) return response;
  } catch (err) {
    if (!cached) throw err;
  }
  return cached as Response;
}

/** What the server sends: packages/push/src/payload.ts. */
export type PushData = {
  title?: unknown;
  body?: unknown;
  icon?: unknown;
  badge?: unknown;
  url?: unknown;
  messageId?: unknown;
  /** Unread INBOX mail only. */
  unreadCount?: unknown;
  /** What the icon shows: unread mail plus unread chat; absent when either was unknown. */
  badgeCount?: unknown;
  /** Messages the push is about (#275); older servers only said it in `body` ("3 new messages"). */
  count?: unknown;
  /** `'reminder'` for a calendar reminder (apps/api/src/push/reminderPush.ts); anything else is new mail. */
  kind?: unknown;
  reminderKey?: unknown;
  /** The occurrence's start, ISO (all-day: `YYYY-MM-DD...`). */
  start?: unknown;
  allDay?: unknown;
  location?: unknown;
  /** The notification's tag of a `chat_message`: `chat:<conversationId>`, so a newer message replaces the last. */
  key?: unknown;
  mention?: unknown;
};

export function parsePush(text: string | null): PushData {
  if (!text) return {};
  try {
    const data: unknown = JSON.parse(text);
    return data !== null && typeof data === 'object' ? (data as PushData) : {};
  } catch {
    return {};
  }
}

/** The server builds `/?m=<id>`; the app opens a message at `/mail?m=<id>`. Only same-origin paths are followed. */
export function targetPath(url: unknown): string {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return '/mail';
  const parsed = new URL(url, 'https://app.invalid');
  if (parsed.pathname === '/') {
    const id = parsed.searchParams.get('m');
    return id ? `/mail?m=${encodeURIComponent(id)}` : '/mail';
  }
  return `${parsed.pathname}${parsed.search}`;
}

export type Card = {
  title: string;
  options: {
    body: string;
    icon?: string;
    badge?: string;
    tag?: string;
    vibrate?: number[];
    data: { path: string; messageId?: string };
  };
};

export type Kind = 'mail' | 'chat' | 'calendar';
export const kindOf = (data: PushData): Kind =>
  data.kind === 'chat_message' ? 'chat' : data.kind === 'reminder' ? 'calendar' : 'mail';

/**
 * What tells the kinds apart at a glance: the icon, its one-colour version for Android's status bar, a vibration, and
 * the word at the start of the title (macOS and Safari show the icon of the browser, whatever the page asks).
 */
const LOOKS: Record<Kind, { icon: string; badge: string; vibrate: number[]; word: Record<string, string> }> =
  {
    mail: {
      icon: '/icon-512.png',
      badge: '/badge-96.png',
      vibrate: [200],
      word: { fr: 'Mail', de: 'E-Mail', it: 'Mail', en: 'Mail' },
    },
    chat: {
      icon: '/icon-chat-192.png',
      badge: '/badge-chat-96.png',
      vibrate: [60, 60, 60],
      word: { fr: 'Messagerie', de: 'Chat', it: 'Chat', en: 'Chat' },
    },
    calendar: {
      icon: '/icon-calendar-192.png',
      badge: '/badge-calendar-96.png',
      vibrate: [300, 150, 300],
      word: { fr: 'Agenda', de: 'Kalender', it: 'Agenda', en: 'Calendar' },
    },
  };

/** The word alone when the content is hidden, or when the server had no title but the app's name. */
function look(kind: Kind, title: string | undefined, hidden: boolean, locale = 'fr') {
  const { word, icon, badge, vibrate } = LOOKS[kind];
  const said = word[locale.slice(0, 2).toLowerCase()] ?? word.en ?? kind;
  return {
    title: hidden || !title || title === 'Plimail' ? said : `${said} · ${title}`,
    options: { icon, badge, vibrate },
  };
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/**
 * The notification for a push. The sender and the subject are all it shows; with `hideContent` neither is, only
 * that something arrived. A tag per message means the same message never shows twice.
 */
export function cardFor(data: PushData, prefs: NotifyPrefs, ctx: { now?: Date; locale?: string } = {}): Card {
  if (data.kind === 'chat_message') return chatCard(data, prefs, ctx.locale);
  if (data.kind === 'reminder') return reminderCard(data, prefs, ctx.now ?? new Date(), ctx.locale);
  const messageId = str(data.messageId);
  const body = str(data.body) ?? '';
  const said = /^(\d+) new messages?$/.exec(body);
  const count =
    typeof data.count === 'number' && Number.isInteger(data.count) && data.count > 0
      ? data.count
      : said
        ? Number(said[1])
        : 1;
  const several = count > 1;
  const manyText = `${count} nouveaux messages`;
  const hidden = prefs.hideContent;
  const shown = look('mail', str(data.title), hidden, ctx.locale);
  return {
    title: shown.title,
    options: {
      ...shown.options,
      body: hidden ? (messageId ? 'Nouveau message' : manyText) : several ? manyText : body,
      // One message: never shown twice. Several: the newest batch replaces the last one instead of piling up.
      ...(messageId && !several ? { tag: `msg:${messageId}` } : several ? { tag: 'new-mail' } : {}),
      data: { path: targetPath(data.url), ...(messageId ? { messageId } : {}) },
    },
  };
}

/**
 * A team chat message (push.md#in-a-browser): `title` is the team or the author, `body` the author and the
 * start of the text. The tag is `key` (one per conversation, the newest message replaces the last); a click
 * opens `url`. With `hideContent` neither names nor text show, only that a message arrived.
 */
function chatCard(data: PushData, prefs: NotifyPrefs, locale?: string): Card {
  const key = str(data.key);
  const hidden = prefs.hideContent;
  const shown = look('chat', str(data.title), hidden, locale);
  return {
    title: shown.title,
    options: {
      ...shown.options,
      body: hidden
        ? data.mention === true
          ? 'Vous êtes mentionné'
          : 'Nouveau message'
        : (str(data.body) ?? ''),
      ...(key ? { tag: key } : {}),
      data: { path: chatTarget(data.url) },
    },
  };
}

/** The server sends `/chat?c=<conversationId>`; anything else on the origin is followed, the rest opens the chat. */
function chatTarget(url: unknown): string {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) return '/chat';
  return targetPath(url);
}

/** "in 15 minutes (9:15 AM)", "tomorrow, 9:00", "started 5 minutes ago": from the start, in the browser's language and zone. */
export function reminderWhen(data: PushData, now: Date, locale?: string): string | undefined {
  const startMs =
    typeof data.start === 'string'
      ? Date.parse(data.allDay === true ? `${data.start.slice(0, 10)}T00:00:00` : data.start)
      : Number.NaN;
  if (!Number.isFinite(startMs)) return undefined;
  const start = new Date(startMs);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const clock = (d: Date) =>
    new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(d);
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayStart(start) - dayStart(now)) / 86_400_000);
  if (data.allDay === true) {
    return days >= -1 && days <= 1
      ? rtf.format(days, 'day')
      : new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }).format(start);
  }
  const minutes = Math.round((startMs - now.getTime()) / 60_000);
  if (minutes >= -1 && minutes <= 1) return rtf.format(0, 'second');
  if (minutes < 0) return rtf.format(minutes, 'minute');
  if (minutes < 60) return `${rtf.format(minutes, 'minute')} (${clock(start)})`;
  return days === 0 ? clock(start) : `${rtf.format(days, 'day')}, ${clock(start)}`;
}

function reminderCard(data: PushData, prefs: NotifyPrefs, now: Date, locale?: string): Card {
  const key = str(data.reminderKey);
  const hidden = prefs.hideContent;
  const when = reminderWhen(data, now, locale) ?? str(data.body) ?? '';
  const where = str(data.location);
  const shown = look('calendar', str(data.title), hidden, locale);
  return {
    title: shown.title,
    options: {
      ...shown.options,
      body: hidden ? when : [when, where].filter(Boolean).join(' - '),
      ...(key ? { tag: `reminder:${key}` } : {}),
      data: { path: targetPath(data.url) },
    },
  };
}

/** Remembers the last ids it was given: true the first time, so the tabs that all hand over one push show it once. */
export function firstTime(seen: Set<string>, id: string, keep = 100): boolean {
  if (seen.has(id)) return false;
  seen.add(id);
  if (seen.size > keep) seen.delete(seen.values().next().value as string);
  return true;
}

/** Chrome lets a push go unshown only when the user is looking at the app; then the page already shows the mail. */
export function appIsInForeground(
  clients: readonly { visibilityState?: string; focused?: boolean }[],
): boolean {
  return clients.some((c) => c.visibilityState === 'visible' && c.focused !== false);
}

/** The number for the icon: `badgeCount` (mail and chat), else `unreadCount` (mail) of an older server, else null. */
export function unreadCountOf(data: PushData): number | null {
  const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  if (isCount(data.badgeCount)) return data.badgeCount;
  return isCount(data.unreadCount) ? data.unreadCount : null;
}

/**
 * What a push does to the icon: `'clear'` when the user turned the badge off (nothing shows, whatever the push
 * says), a number to set (absolute, never added to what the open app shows), or null to leave it alone.
 */
export function badgeFor(data: PushData, prefs: NotifyPrefs): 'clear' | number | null {
  if (prefs.noBadge) return 'clear';
  return unreadCountOf(data);
}

export function parsePrefs(text: string | null): NotifyPrefs {
  if (!text) return defaultPrefs;
  try {
    const data = JSON.parse(text) as { hideContent?: unknown; noBadge?: unknown };
    return { hideContent: data.hideContent === true, ...(data.noBadge === true ? { noBadge: true } : {}) };
  } catch {
    return defaultPrefs;
  }
}
