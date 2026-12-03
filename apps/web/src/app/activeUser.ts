// Several users signed in on one browser (specs/api/auth.md#browser-sessions): the page acts for exactly one,
// the user it shows. Every API call says which (`X-Plimail-User`); when another tab has switched the browser
// to someone else, the server answers 409 `user_switched` and the page reloads as the new user instead of
// mixing two users' data. The other tabs also hear of a switch at once through a BroadcastChannel.
import { ApiError } from '@plimail/client';

export const USER_HEADER = 'X-Plimail-User';
const CHANNEL = 'plimail-active-user';

let expected: string | null = null;

/** The user this page shows; null while it shows nobody (sign-in, or a switch in progress). */
export function expectedUser(): string | null {
  return expected;
}

export function setExpectedUser(id: string | null): void {
  expected = id;
}

/** `fetch` with the header of the user the page shows. Reloads the page when another user took over. */
export function withActiveUser(doFetch: typeof fetch, reload: () => void = () => window.location.reload()) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const sent = expected;
    const headers = new Headers(init?.headers);
    if (sent) headers.set(USER_HEADER, sent);
    const res = await doFetch(input, { ...init, headers });
    // Only when the page still shows the user it asked for: a switch started here meanwhile is not a surprise.
    if (res.status === 409 && sent && sent === expected) {
      const body = (await res
        .clone()
        .json()
        .catch(() => null)) as { code?: unknown } | null;
      if (body?.code === 'user_switched') reload();
    }
    return res;
  };
}

/** True for the 409 the server sends to a page that shows another user than the active one. */
export function isUserSwitched(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.code === 'user_switched';
}

function channel(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  } catch {
    return null;
  }
}

/** Tells the other tabs of this browser that the active user is now `userId` (null: nobody). */
export function announceSwitch(userId: string | null): void {
  const ch = channel();
  if (!ch) return;
  ch.postMessage({ userId });
  ch.close();
}

/** Reloads this tab when another tab switches the browser to a user this tab does not show. */
export function listenForSwitch(reload: () => void = () => window.location.reload()): () => void {
  const ch = channel();
  if (!ch) return () => {};
  ch.onmessage = (ev: MessageEvent<{ userId?: unknown }>) => {
    if (expected && ev.data?.userId !== expected) reload();
  };
  return () => ch.close();
}
