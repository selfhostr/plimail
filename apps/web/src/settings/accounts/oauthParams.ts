// What the first screen needs of the provider sign-ins, apart from `oauth.tsx` (its buttons and its notice, and
// their words) so that this file is all the shell loads.
import { route } from '@plimail/client';
import { expectedUser } from '../../app/activeUser.ts';

export type OAuthProvider = 'google' | 'microsoft';

/** The provider sent the browser back with an outcome in the address: the notice that reads it is worth loading. */
export function hasOAuthParams(): boolean {
  if (typeof window === 'undefined') return false;
  const q = new URLSearchParams(window.location.search);
  return q.has('oauth_error') || q.has('oauth_success') || q.has('oauth_result');
}

/**
 * The address of the start route: a browser navigation, not a fetch. It names the user the page shows (the
 * server refuses when the browser switched to another one), the account to sign in again, and the page to
 * come back to.
 */
export function oauthStartHref(
  provider: OAuthProvider,
  opts: { accountId?: string; from?: 'settings' | 'app' } = {},
): string {
  const q = new URLSearchParams();
  if (opts.accountId) q.set('accountId', opts.accountId);
  const user = expectedUser();
  if (user) q.set('user', user);
  if (opts.from) q.set('from', opts.from);
  const path = route(provider === 'google' ? 'oauth.googleStart' : 'oauth.microsoftStart').path;
  const query = q.toString();
  return query ? `${path}?${query}` : path;
}
