// What a 401 or a 423 from any call means for the app, and where sign-in sends the user afterwards.
import { LockedError, SessionExpiredError } from '@plimail/client';
import type { RouteContract } from '@plimail/contract';
import { forgetUnlockedKeys } from '../../pgp/session.ts';

export type AuthEvent = 'expired' | 'locked';

const listeners = new Set<(event: AuthEvent) => void>();

/** `AuthWatcher` listens here and moves the app to the sign-in page or the lock screen. */
export function onAuthEvent(listener: (event: AuthEvent) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Sign-in routes answer 401 for a wrong password, code or passkey: that is the form's error, not an expired
 * session. Everything under `/api/auth/` is left to its caller (`auth.me` is read by the Gate).
 */
export function isSignInRoute(route: Pick<RouteContract, 'id' | 'path'>): boolean {
  return route.path.startsWith('/api/auth/') || route.id.startsWith('passkeys.login');
}

/**
 * What `auth.me` threw says that the session has ended: the server's own words, nothing else. Only this may erase
 * what the browser keeps; any other failure is one.
 */
export function sessionIsOver(err: unknown): boolean {
  return err instanceof SessionExpiredError && err.message === 'Not authenticated';
}

/** Called with the error of every API call: a dead or locked session reaches the listeners. */
export function reportCallError(route: Pick<RouteContract, 'id' | 'path'>, err: unknown): void {
  let event: AuthEvent | null = null;
  if (err instanceof LockedError) event = 'locked';
  else if (err instanceof SessionExpiredError && !isSignInRoute(route)) event = 'expired';
  if (event) {
    // An unlocked OpenPGP key does not outlive the session or the lock screen.
    forgetUnlockedKeys();
    for (const listener of [...listeners]) listener(event);
  }
}

/** The pages a signed-out visitor can open. */
export const AUTH_PATHS = ['/login', '/register', '/forgot', '/reset'] as const;

export function isAuthPath(pathname: string): boolean {
  return (AUTH_PATHS as readonly string[]).includes(pathname.replace(/\/+$/, '') || '/');
}

export const HOME = '/mail';

/**
 * The page to open after sign-in: a path of this app taken from `?redirect=`, never another origin
 * (`//host`, `/\host`, `https:`) and never a sign-in page. Anything else gives the mail.
 */
export function safeRedirect(target: unknown): string {
  if (typeof target !== 'string' || !target.startsWith('/') || target.startsWith('//')) return HOME;
  // A backslash or a control character can turn the path into another host once the URL is parsed.
  if ([...target].some((ch) => ch === '\\' || ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) {
    return HOME;
  }
  const base = 'http://plimail.invalid';
  let url: URL;
  try {
    url = new URL(target, base);
  } catch {
    return HOME;
  }
  if (url.origin !== base || isAuthPath(url.pathname)) return HOME;
  // Checked again: the parser turns `/.//host/` into `//host/`, which a browser reads as another site.
  const path = url.pathname + url.search + url.hash;
  return path.startsWith('//') ? HOME : path;
}

/** The same page for somebody else than the one who was on it: its section only, with no search, no id and no address. */
export function sectionOf(path: string): string {
  return `/${/^\/([\w-]*)/.exec(path)?.[1] ?? ''}`;
}

export const NOTICES = [
  'expired',
  'expiredDraft',
  'expiredLost',
  'lockedOut',
  'lockedOutDraft',
  'pinForgotten',
  'reset',
  'restored',
  'signedOut',
  'sso',
] as const;
export type Notice = (typeof NOTICES)[number];
export type LoginSearch = { redirect?: string; notice?: Notice };

/**
 * `/login?redirect=&notice=`. `oidc_error` (where a stale single sign-on link lands) only selects the fixed
 * `sso` notice: its text is never shown.
 */
export function validateLoginSearch(search: Record<string, unknown>): LoginSearch {
  const out: LoginSearch = {};
  if (typeof search.redirect === 'string' && search.redirect !== '') out.redirect = search.redirect;
  if ((NOTICES as readonly unknown[]).includes(search.notice)) out.notice = search.notice as Notice;
  else if (search.oidc_error !== undefined) out.notice = 'sso';
  return out;
}

/** A one-time token carried in the history entry (`location.state`), never in the address bar. */
export function stateToken(state: unknown, key: 'resetToken' | 'invite'): string | undefined {
  const value = (state as Record<string, unknown> | null | undefined)?.[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}
