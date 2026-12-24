// Why this browser's notifications could not be turned on. The browser and the server fail for reasons that ask for
// different things of the user (a setting of Brave, another sign-in, nothing at all), so each has its own words.
import { ApiError, isSwitchedOff, LockedError, NetworkError, SessionExpiredError } from '@plimail/client';
import { pushEnv } from './pushEnv.ts';

export type PushCause =
  /** The user, or the browser on its own (a private window), refused the permission. */
  | 'blocked'
  /** The browser's question was closed without an answer: it can be asked again. */
  | 'dismissed'
  /** The browser cannot reach its push service, or it is turned off. */
  | 'service'
  /** The same in Brave, which ships with it turned off. */
  | 'brave'
  /** No push in this browser, or not in this window. */
  | 'unsupported'
  | 'browser'
  /** The server: no VAPID keys (503), signed out or locked (401, 423), refused (4xx), failing (5xx), unreachable. */
  | 'not_configured'
  | 'session'
  | 'refused'
  | 'server'
  | 'offline'
  /** Turning it off failed. */
  | 'disable';

/** `detail`: the name of the browser's error or the HTTP status, for whoever helps. Never an address or a message. */
export type PushFailure = { cause: PushCause; detail: string | null };

/** Web Push cannot work here for now: the page notifies by itself while it is open. */
export const pushCannotWork = (f: PushFailure): boolean =>
  ['service', 'brave', 'unsupported', 'browser', 'not_configured'].includes(f.cause);

/** The browser refused the subscription (as opposed to the server). */
export class SubscribeError extends Error {
  override name = 'SubscribeError';
  readonly reason: string;
  constructor(cause: unknown) {
    super('the browser did not subscribe', { cause });
    const name = (cause as { name?: unknown } | null)?.name;
    this.reason = typeof name === 'string' && /^\w{1,40}$/.test(name) ? name : 'Error';
  }
}

export async function pushFailureOf(err: unknown): Promise<PushFailure> {
  if (err instanceof SubscribeError) {
    const detail = err.reason;
    if (detail === 'NotAllowedError') return { cause: 'blocked', detail };
    if (detail === 'NotSupportedError' || detail === 'SecurityError') return { cause: 'unsupported', detail };
    // Chrome and its family: « Registration failed - push service error »; Firefox: the same name.
    if (detail === 'AbortError' || detail === 'NetworkError')
      return { cause: (await pushEnv().brave()) ? 'brave' : 'service', detail };
    return { cause: 'browser', detail };
  }
  if (err instanceof NetworkError) return { cause: 'offline', detail: null };
  if (err instanceof ApiError) {
    const detail = `HTTP ${err.status}`;
    if (err instanceof SessionExpiredError || err instanceof LockedError || err.status === 401)
      return { cause: 'session', detail };
    if (isSwitchedOff(err)) return { cause: 'not_configured', detail };
    return { cause: err.status >= 500 ? 'server' : 'refused', detail };
  }
  return { cause: 'browser', detail: err instanceof Error ? err.name : null };
}

// The last failure of each user in this browser: known, it is not said again at every visit, and Réglages shows it.
const FAILURES = 'plimail.push.failures';

function failures(): Record<string, PushFailure> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(FAILURES) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? (raw as Record<string, PushFailure>) : {};
  } catch {
    return {};
  }
}

export const lastPushFailure = (userId: string): PushFailure | null => failures()[userId] ?? null;

export function rememberPushFailure(userId: string, failure: PushFailure | null) {
  const all = failures();
  if (failure) all[userId] = failure;
  else delete all[userId];
  try {
    window.localStorage.setItem(FAILURES, JSON.stringify(all));
  } catch {
    // Private mode: said again next time.
  }
}
