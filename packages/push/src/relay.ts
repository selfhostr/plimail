/** The header that carries the instance token; VAPID already uses Authorization. */
export const RELAY_TOKEN_HEADER = 'X-Relay-Token';

/** `0`: the relay puts the iPhone's icon at 0 with this push. A relay from before does not read it: a silent push as ever. */
export const APP_BADGE_HEADER = 'X-App-Badge';

/** The push relay of the native apps, and the token this instance proves itself with to it. */
export type PushRelay = {
  origin: string;
  token: string;
  /** The other names of that relay: those this instance used before (PUSH_RELAY_PREVIOUS_URLS). Absent: none. */
  previousOrigins?: readonly string[];
};

/** The relay's endpoint path, `/push/<token>` (apps/push-relay `POST /register`). */
const RELAY_PATH = /^\/push\/[A-Za-z0-9_-]{16,128}$/;

/** The https origins of PUSH_RELAY_PREVIOUS_URLS (comma separated), without `current`. Never puts a value in its message. */
function previousOrigins(value: string | undefined, current: string): string[] {
  const urls = (value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const origins = urls.map((text) => {
    const url = URL.canParse(text) ? new URL(text) : null;
    if (url?.protocol !== 'https:') throw new Error('PUSH_RELAY_PREVIOUS_URLS must be valid https URLs');
    return url.origin;
  });
  return [...new Set(origins)].filter((origin) => origin !== current);
}

/**
 * PUSH_RELAY_URL and PUSH_RELAY_TOKEN, both or neither. Null when the instance has no relay: browser
 * subscriptions still work, native app endpoints on a relay then answer 401.
 */
export function loadPushRelay(env: Record<string, string | undefined>): PushRelay | null {
  const url = env.PUSH_RELAY_URL?.trim();
  const token = env.PUSH_RELAY_TOKEN?.trim();
  if (!url && !token) {
    if (env.PUSH_RELAY_PREVIOUS_URLS?.trim())
      throw new Error('PUSH_RELAY_PREVIOUS_URLS needs PUSH_RELAY_URL and PUSH_RELAY_TOKEN');
    return null;
  }
  if (!url || !token) throw new Error('PUSH_RELAY_URL and PUSH_RELAY_TOKEN go together');
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') throw new Error('PUSH_RELAY_URL must be https');
  if (token.length < 32) throw new Error('PUSH_RELAY_TOKEN must be at least 32 characters');
  const previous = previousOrigins(env.PUSH_RELAY_PREVIOUS_URLS, parsed.origin);
  return { origin: parsed.origin, token, ...(previous.length > 0 ? { previousOrigins: previous } : {}) };
}

/** Whether `endpoint` is on the relay, under its name or one it had before. */
export function isOnRelay(relay: Omit<PushRelay, 'token'> | null, endpoint: string): boolean {
  if (!relay || !URL.canParse(endpoint)) return false;
  const { origin } = new URL(endpoint);
  return origin === relay.origin || (relay.previousOrigins?.includes(origin) ?? false);
}

/**
 * The endpoint of a native app under the relay's present name: the relay gives a phone the same path under each of
 * its names. Null for anything that is not `/push/<token>` on this relay (a browser's or a stranger's URL).
 */
export function relayEndpoint(relay: Omit<PushRelay, 'token'>, endpoint: string): string | null {
  if (!isOnRelay(relay, endpoint)) return null;
  const url = new URL(endpoint);
  if (!RELAY_PATH.test(url.pathname) || url.search) return null;
  return url.origin === relay.origin ? endpoint : relay.origin + url.pathname;
}

/**
 * The token goes to the relay only, under the names set for it: a browser's push service (Google, Mozilla, Apple)
 * never sees it. A former name still gets it, for a phone that could not be moved yet (`moveToRelay`).
 */
export function relayHeaders(relay: PushRelay | null, endpoint: string): Record<string, string> {
  return relay && isOnRelay(relay, endpoint) ? { [RELAY_TOKEN_HEADER]: relay.token } : {};
}
