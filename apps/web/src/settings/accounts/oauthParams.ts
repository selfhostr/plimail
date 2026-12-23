// What the first screen needs of the provider sign-ins, apart from `oauth.tsx` (its buttons and its notice, and
// their words) so that this file is all the shell loads.
import { route } from '@plimail/client';

export type OAuthProvider = 'google' | 'microsoft';

/** The provider sent the browser back with an outcome in the address: the notice that reads it is worth loading. */
export function hasOAuthParams(): boolean {
  if (typeof window === 'undefined') return false;
  const q = new URLSearchParams(window.location.search);
  return q.has('oauth_error') || q.has('oauth_success') || q.has('oauth_result');
}

/** The account a « Reconnecter » link asks to sign in again with a code, once: it leaves the address. */
export function takeSignIn(): string | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const id = url.searchParams.get('signin');
  if (!id) return null;
  url.searchParams.delete('signin');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  return id;
}

/**
 * The address of the start route: a browser navigation, not a fetch. It names the account to sign in again
 * and the page to come back to.
 */
export function oauthStartHref(
  provider: OAuthProvider,
  opts: { accountId?: string; email?: string; from?: 'settings' | 'app' } = {},
): string {
  const q = new URLSearchParams();
  if (opts.accountId) q.set('accountId', opts.accountId);
  // A new account: the address typed, so the provider's page opens on it.
  if (opts.email) q.set('email', opts.email);
  if (opts.from) q.set('from', opts.from);
  const path = route(provider === 'google' ? 'oauth.googleStart' : 'oauth.microsoftStart').path;
  const query = q.toString();
  return query ? `${path}?${query}` : path;
}

/** Leaves for the provider's page. A seam so a test can see where the browser would go. */
export const navigation = {
  go(href: string) {
    window.location.assign(href);
  },
};
